import { listAll } from "@/lib/db";
import { detId, isConflict } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { BusinessError, assert } from "@/lib/core/errors";
import { requireAction, requireBranch, systemCtx, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { getSetting, setSetting } from "@/lib/core/settings";
import { readFile, saveFile } from "@/lib/core/files";
import { onlyDigits } from "@/lib/core/text";
import { toCents } from "@/lib/money";
import { nfeKeyIsValid } from "../nfe-xml";
import { CertificateError, signXml, type SigningCredentials } from "./sefaz/sign";
import { callService, cutElement, httpsTransport, parseXml, SoapTransportError, type SoapTransport } from "./sefaz/soap";
import { nfeDateTime, UF_CODE } from "./sefaz/uf";
import { envEvento, procEvento } from "./sefaz/xml-events";
import { NfeXmlError } from "./sefaz/xml-nfe";
import type { SefazEnvironment } from "./sefaz/endpoints";
import {
  buildDistDfeXml, buildManifestEventXml, callDistDfe, CSTAT_DIST_FOUND, CSTAT_DIST_MISUSE, CSTAT_DIST_NONE, MANIFEST_KIND_BY_EVENT, maxNsu, nationalEventEndpoint, nsu15,
  type DistDoc, type DistResult, type ManifestEventKind,
} from "./sefaz/dist-dfe";

/**
 * Notas recebidas (03.03) e manifestação do destinatário (03.04) DIRETO na SEFAZ — decisão do titular (etapa 8,
 * item 3, opção b): certificado A1 do cofre fiscal da loja, sem provedor. Aditivo, atrás do recurso `consultaDfe`.
 *
 * Regras:
 * - Consulta pelo serviço nacional NFeDistribuicaoDFe. O último NSU fica guardado por CNPJ e ambiente e NUNCA anda
 *   para trás (nem volta ao zero): a gravação sempre fica com o maior.
 * - Limite da SEFAZ: sem documento novo, nova consulta só depois de 1 hora. "Consumo indevido" (656): o ERP para por
 *   1 hora e explica na tela. Dentro da espera, o ERP nem chama a SEFAZ.
 * - Busca automática diária: opcional, começa desligada (`daily`).
 * - Manifestação assinada com o certificado do cofre; só é gravada depois que a SEFAZ registra o evento (135/136).
 *   Evento repetido (573, ou já gravado aqui) conta como já feito.
 * - O XML completo só chega depois da manifestação: "Dar ciência e baixar o XML" e depois "Abrir recebimento".
 * - Nunca em log nem na auditoria: senha, chave privada e XML. O XML completo fica só no armazenamento de arquivos da
 *   empresa (como o XML importado no recebimento).
 */

export const DFE_SETTINGS_KEY = "fiscal.dfe";
export const DFE_CONFIGURE_ACTION = "fiscal.dfe_configure";
export const DFE_WAIT_MS = 60 * 60 * 1000;
/**
 * Prazos da regra geral, contados da autorização da nota: ciência em 10 dias e manifestação final em 90 dias
 * (NT 2020.001 v1.60, Ajuste SINIEF 14/26, em produção desde 01/06/2026; antes eram 180 dias). Fora do prazo a
 * SEFAZ recusa o evento (596) e a tela mostra a resposta dela.
 */
export const DFE_ACK_DAYS = 10;
export const DFE_FINAL_DAYS = 90;
const MAX_BATCHES = 10;
/** Trava de consulta em andamento: cobre o pior caso (10 lotes × 30 s de espera cada) com folga. */
const BUSY_MS = 6 * 60 * 1000;
/** Manifestação conclusiva que a SEFAZ diz existir, mas que não foi feita por este sistema (ex.: pelo contador). */
export const MANIFEST_EXTERNAL = "externa";
const CSTAT_ACK_AFTER_FINAL = "655";

export interface DfeSettings {
  /** "auto": direto na SEFAZ quando há certificado no cofre (padrão); "focus": usar a Focus NFe mesmo com certificado */
  path: "auto" | "focus";
  /** ambiente da consulta; null = o mesmo da configuração fiscal da filial */
  environment: SefazEnvironment | null;
  /** busca automática diária (começa desligada) */
  daily: boolean;
}

export interface DfeDeps {
  transport?: SoapTransport;
  credentials?: SigningCredentials;
  now?: () => Date;
}

export async function dfeSettings(store: Store, companyId: string, branchId: string | null): Promise<DfeSettings> {
  const raw = await getSetting<Partial<DfeSettings>>(store, companyId, branchId, DFE_SETTINGS_KEY, {});
  return { path: raw?.path === "focus" ? "focus" : "auto", environment: raw?.environment === "producao" || raw?.environment === "homologacao" ? raw.environment : null, daily: raw?.daily === true };
}

export async function saveDfeSettings(ctx: Ctx, input: Partial<DfeSettings>) {
  requireAction(ctx, DFE_CONFIGURE_ACTION);
  const branchId = requireBranch(ctx);
  const before = await dfeSettings(ctx.store, ctx.companyId, branchId);
  const next: DfeSettings = {
    path: input.path === undefined ? before.path : input.path === "focus" ? "focus" : "auto",
    environment: input.environment === undefined ? before.environment : input.environment === "producao" || input.environment === "homologacao" ? input.environment : null,
    daily: input.daily === undefined ? before.daily : input.daily === true,
  };
  await setSetting(ctx.store, ctx.companyId, branchId, DFE_SETTINGS_KEY, next, ctx.user.id);
  const envLabel = next.environment === "producao" ? "produção" : next.environment === "homologacao" ? "homologação" : "o da configuração fiscal";
  await audit(ctx, {
    module: "purchases", action: "dfe.settings", entityType: "dfe_settings", entityId: branchId, branchId, before, after: next,
    summary: `Notas recebidas: caminho ${next.path === "focus" ? "Focus NFe" : "direto na SEFAZ (padrão)"}, ambiente ${envLabel}, busca automática diária ${next.daily ? "ligada" : "desligada"}`,
  });
  return next;
}

export type DfeDirect = { ok: true; cfg: Doc; cnpj: string; uf: string; environment: SefazEnvironment } | { ok: false; message: string; hasCertificate: boolean };

/** Dados para falar direto com a SEFAZ: configuração fiscal com certificado (filial, senão empresa), CNPJ, UF e ambiente. */
export async function dfeDirect(store: Store, companyId: string, branchId: string): Promise<DfeDirect> {
  const [branchCfg, companyCfg] = await Promise.all([
    store.get("fiscal_configs", detId("fiscalcfg", `${companyId}|${branchId}`)),
    store.get("fiscal_configs", detId("fiscalcfg", `${companyId}|*`)),
  ]);
  const cfg = [branchCfg, companyCfg].find((c) => c && c.companyId === companyId && c.certificate?.fileId) ?? null;
  if (!cfg) return { ok: false, hasCertificate: false, message: "Certificado A1 não carregado no cofre fiscal (Fiscal › Configurações › Certificado digital)." };
  const branch = await store.get("branches", branchId);
  const company = await store.getOrThrow("companies", companyId);
  const cnpj = onlyDigits(branch?.cnpj ?? company.cnpj ?? "");
  if (cnpj.length !== 14) return { ok: false, hasCertificate: true, message: "CNPJ da filial não cadastrado." };
  const uf = String(branch?.uf ?? { ...(company.address ?? {}), ...(branch?.address ?? {}) }.uf ?? "").toUpperCase();
  if (!UF_CODE[uf]) return { ok: false, hasCertificate: true, message: "UF da filial não preenchida (Fiscal › Configurações › Dados fiscais)." };
  const s = await dfeSettings(store, companyId, branchId);
  const base = branchCfg ?? companyCfg;
  const environment: SefazEnvironment = s.environment ?? (base?.environment === "producao" ? "producao" : "homologacao");
  return { ok: true, cfg, cnpj, uf, environment };
}

async function credentialsFor(store: Store, d: Extract<DfeDirect, { ok: true }>, deps: DfeDeps): Promise<SigningCredentials> {
  let cred = deps.credentials ?? null;
  if (!cred) {
    const { SefazProvider } = await import("./sefaz/provider");
    try {
      cred = await new SefazProvider(store, d.cfg).credentials();
    } catch (e) {
      if (e instanceof CertificateError) throw new BusinessError(e.message, "not_configured");
      throw e;
    }
  }
  if (cred.cnpj && cred.cnpj.slice(0, 8) !== d.cnpj.slice(0, 8)) throw new BusinessError("O certificado A1 do cofre é de outro CNPJ: a SEFAZ só entrega as notas ao certificado da própria empresa.", "not_configured");
  return cred;
}

// ───────────────────────────── NSU e espera

const stateId = (companyId: string, cnpj: string, environment: string) => detId("dfensu", companyId, cnpj, environment);

export interface DfeNsuState {
  ultNSU: string;
  maxNSU: string;
  lastQueryAt: string | null;
  nextAllowedAt: string | null;
  /** "sem_novos" (regra de 1 hora) ou "consumo_indevido" (bloqueio da SEFAZ) */
  waitReason: string | null;
  lastMessage: string | null;
  environment: SefazEnvironment;
}

export async function dfeNsuState(store: Store, companyId: string, cnpj: string, environment: SefazEnvironment): Promise<Doc | null> {
  const d = await store.get("dfe_nsu_state", stateId(companyId, cnpj, environment));
  return d && d.companyId === companyId ? d : null;
}

/** Grava o estado; o NSU guardado nunca diminui (nem com resposta estranha da SEFAZ, nem com gravação concorrente). */
async function saveState(store: Store, companyId: string, branchId: string, cnpj: string, environment: SefazEnvironment, patch: Record<string, any>): Promise<Doc> {
  const id = stateId(companyId, cnpj, environment);
  for (let i = 0; i < 2; i++) {
    const cur = await store.get("dfe_nsu_state", id);
    const next = { ...patch };
    if ("ultNSU" in next) next.ultNSU = maxNsu(cur?.ultNSU, next.ultNSU);
    if ("maxNSU" in next) next.maxNSU = maxNsu(cur?.maxNSU, next.maxNSU);
    if (cur) return store.update("dfe_nsu_state", id, next);
    try {
      return await store.create("dfe_nsu_state", { companyId, branchId, cnpj, environment, ultNSU: nsu15(0), maxNSU: nsu15(0), ...next }, id);
    } catch (e) {
      if (!isConflict(e)) throw e;
    }
  }
  return store.getOrThrow("dfe_nsu_state", id);
}

/**
 * O NSU é do CNPJ, mas cada nota fica na filial que consultou. Se duas filiais usam o mesmo CNPJ (ou nenhuma tem CNPJ
 * próprio), a primeira que consultou é a dona: a outra não consulta, para não "roubar" as notas. Dona inativa ou
 * apagada perde a vez.
 */
async function otherOwnerBranch(store: Store, companyId: string, branchId: string, st: Doc): Promise<Doc | null> {
  if (!st.branchId || st.branchId === branchId) return null;
  const owner = await store.get("branches", st.branchId);
  return owner && owner.companyId === companyId && owner.status !== "inactive" ? owner : null;
}

const hhmm = (iso: string) => new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

/** Texto da espera (tela e erro): quando a próxima consulta fica liberada e por quê. */
export function dfeWaitMessage(st: Record<string, any>): string {
  const when = st.nextAllowedAt ? hhmm(st.nextAllowedAt) : "—";
  if (st.waitReason === "consumo_indevido")
    return `A SEFAZ bloqueou a consulta por “consumo indevido” (consultas demais para este CNPJ). O ERP parou por 1 hora; a próxima consulta fica liberada em ${when} (horário de Brasília). Se outro sistema também consulta as notas deste CNPJ (contador, outro ERP), os dois dividem o mesmo limite.`;
  return `Não há nota nova na SEFAZ. Pela regra da SEFAZ, a próxima consulta só fica liberada em ${when} (horário de Brasília), 1 hora depois da última.`;
}

/** Para a tela: caminho em uso, NSU, última consulta e quando a próxima fica liberada. */
export async function dfeStatus(ctx: Ctx, now = new Date()) {
  const branchId = requireBranch(ctx);
  const settings = await dfeSettings(ctx.store, ctx.companyId, branchId);
  const direct = await dfeDirect(ctx.store, ctx.companyId, branchId);
  const st = direct.ok ? await dfeNsuState(ctx.store, ctx.companyId, direct.cnpj, direct.environment) : null;
  const waiting = Boolean(st?.nextAllowedAt && new Date(st.nextAllowedAt).getTime() > now.getTime());
  const owner = st ? await otherOwnerBranch(ctx.store, ctx.companyId, branchId, st) : null;
  return {
    settings,
    /** outra filial com o mesmo CNPJ já consulta estas notas: a consulta fica com ela */
    otherBranch: owner ? { id: owner.id as string, name: String(owner.name ?? "") } : null,
    direct: direct.ok ? { ok: true as const, environment: direct.environment, cnpj: direct.cnpj } : { ok: false as const, message: direct.message, hasCertificate: direct.hasCertificate },
    state: st ? { ultNSU: String(st.ultNSU ?? ""), lastQueryAt: (st.lastQueryAt ?? null) as string | null, nextAllowedAt: (st.nextAllowedAt ?? null) as string | null, waitReason: (st.waitReason ?? null) as string | null, lastMessage: (st.lastMessage ?? null) as string | null } : null,
    waiting,
    waitMessage: waiting ? dfeWaitMessage(st!) : null,
  };
}

// ───────────────────────────── documentos recebidos

const dfeId = (companyId: string, key: string) => detId("dfe", companyId, key);
const txt = (v: any): string => (v == null ? "" : String(typeof v === "object" ? (v["#text"] ?? "") : v).trim());
const iso = (v: any): string | null => {
  const t = txt(v);
  if (!t) return null;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const SIT: Record<string, string> = { "1": "autorizada", "2": "denegada", "3": "cancelada" };
const CANCEL_EVENTS = new Set(["110111", "110112"]);
const FINAL_KINDS = new Set(["confirmacao", "desconhecimento", "nao_realizada"]);

async function upsertDoc(ctx: Ctx, branchId: string, key: string, data: Record<string, any>, counters: { novas: number; atualizadas: number }): Promise<Doc> {
  const id = dfeId(ctx.companyId, key);
  const cur = await ctx.store.get("dfe_documents", id);
  if (cur) {
    counters.atualizadas++;
    return ctx.store.update("dfe_documents", id, data);
  }
  try {
    const d = await ctx.store.create("dfe_documents", { companyId: ctx.companyId, branchId, accessKey: key, manifest: null, ...data }, id);
    counters.novas++;
    return d;
  } catch (e) {
    if (!isConflict(e)) throw e;
    counters.atualizadas++;
    return ctx.store.update("dfe_documents", id, data);
  }
}

/** Guarda o XML completo (procNFe) no armazenamento de arquivos da empresa e liga à nota recebida. */
async function storeXml(ctx: Ctx, branchId: string, key: string, xml: string, now: Date): Promise<string> {
  const id = dfeId(ctx.companyId, key);
  const cur = await ctx.store.get("dfe_documents", id);
  if (cur?.xmlFileId) return cur.xmlFileId;
  const body = xml.startsWith("<?xml") ? xml : `<?xml version="1.0" encoding="UTF-8"?>${xml}`;
  const f = await saveFile(ctx, { bucket: "documents", name: `NFe${key}.xml`, mime: "application/xml", data: Buffer.from(body, "utf8"), entityType: "dfe_document", entityId: id, kind: "nfe_xml", branchId });
  await ctx.store.update("dfe_documents", id, { xmlFileId: f.id, xmlAt: now.toISOString() });
  return f.id;
}

async function applyDoc(ctx: Ctx, branchId: string, environment: SefazEnvironment, doc: DistDoc, now: Date, counters: { novas: number; atualizadas: number; xmls: number }) {
  if (!doc.xml) return;
  const base = { source: "sefaz", environment, nsu: doc.nsu, fetchedAt: now.toISOString() };
  if (doc.kind === "resNFe") {
    const r = parseXml(doc.xml)?.resNFe ?? {};
    const key = onlyDigits(txt(r.chNFe));
    if (!nfeKeyIsValid(key)) return;
    await upsertDoc(ctx, branchId, key, {
      ...base,
      emitterDoc: onlyDigits(txt(r.CNPJ) || txt(r.CPF)).slice(0, 14) || null,
      emitterName: txt(r.xNome).slice(0, 150) || null,
      issuedAt: iso(r.dhEmi),
      authorizedAt: iso(r.dhRecbto),
      total: txt(r.vNF) ? toCents(txt(r.vNF)) : null,
      situation: SIT[txt(r.cSitNFe)] ?? null,
    }, counters);
    return;
  }
  if (doc.kind === "procNFe") {
    const p = parseXml(doc.xml)?.nfeProc ?? {};
    const inf = p.NFe?.infNFe ?? {};
    const prot = p.protNFe?.infProt ?? {};
    const key = onlyDigits(txt(prot.chNFe) || String(inf["@Id"] ?? "").replace(/^NFe/, ""));
    if (!nfeKeyIsValid(key)) return;
    const cStat = txt(prot.cStat);
    await upsertDoc(ctx, branchId, key, {
      ...base,
      emitterDoc: onlyDigits(txt(inf.emit?.CNPJ) || txt(inf.emit?.CPF)).slice(0, 14) || null,
      emitterName: txt(inf.emit?.xNome).slice(0, 150) || null,
      issuedAt: iso(inf.ide?.dhEmi),
      authorizedAt: iso(prot.dhRecbto),
      total: txt(inf.total?.ICMSTot?.vNF) ? toCents(txt(inf.total.ICMSTot.vNF)) : null,
      ...(["100", "150"].includes(cStat) ? { situation: "autorizada" } : ["110", "301", "302", "303"].includes(cStat) ? { situation: "denegada" } : {}),
    }, counters);
    const had = (await ctx.store.get("dfe_documents", dfeId(ctx.companyId, key)))?.xmlFileId;
    await storeXml(ctx, branchId, key, doc.xml, now);
    if (!had) counters.xmls++;
    return;
  }
  if (doc.kind === "resEvento" || doc.kind === "procEventoNFe") {
    const root = parseXml(doc.xml) ?? {};
    const ev = doc.kind === "resEvento" ? (root.resEvento ?? {}) : (root.procEventoNFe?.evento?.infEvento ?? {});
    const key = onlyDigits(txt(ev.chNFe));
    const type = txt(ev.tpEvento);
    if (!nfeKeyIsValid(key)) return;
    if (CANCEL_EVENTS.has(type)) {
      await upsertDoc(ctx, branchId, key, { ...base, situation: "cancelada" }, counters);
      return;
    }
    // manifestação registrada por outro sistema (ou por este, voltando na distribuição): reflete sem rebaixar
    const kind = MANIFEST_KIND_BY_EVENT[type];
    if (kind) {
      const cur = await ctx.store.get("dfe_documents", dfeId(ctx.companyId, key));
      if (!cur) return;
      const keep = cur.manifest === kind || (kind === "ciencia" && cur.manifest);
      if (!keep) await ctx.store.update("dfe_documents", cur.id, { manifest: kind, manifestAt: iso(ev.dhEvento) ?? now.toISOString(), manifestError: null });
    }
  }
}

/**
 * Consulta as notas novas direto na SEFAZ a partir do último NSU guardado. Dentro da espera de 1 hora nem chama a
 * SEFAZ. `system`: chamada da busca automática diária (sem usuário; a permissão é de quem ligou a busca).
 */
export async function syncDfeSefaz(ctx: Ctx, deps: DfeDeps = {}, opts: { system?: boolean } = {}): Promise<{ novas: number; atualizadas: number; xmls: number; message?: string }> {
  if (!opts.system) requireAction(ctx, "fiscal.dfe");
  const branchId = requireBranch(ctx);
  const d = await dfeDirect(ctx.store, ctx.companyId, branchId);
  if (!d.ok) throw new BusinessError(d.message, "not_configured");
  const now = deps.now?.() ?? new Date();
  let st = await dfeNsuState(ctx.store, ctx.companyId, d.cnpj, d.environment);
  const owner = st ? await otherOwnerBranch(ctx.store, ctx.companyId, branchId, st) : null;
  if (owner) throw new BusinessError(`As notas recebidas deste CNPJ já são consultadas pela filial “${owner.name}”. Entre nessa filial para consultar, manifestar e abrir o recebimento.`, "dfe_other_branch");
  if (st?.nextAllowedAt && new Date(st.nextAllowedAt).getTime() > now.getTime()) throw new BusinessError(dfeWaitMessage(st), "dfe_wait");
  if (st?.queryingUntil && new Date(st.queryingUntil).getTime() > now.getTime()) throw new BusinessError("Já existe uma consulta de notas recebidas em andamento para este CNPJ. Aguarde um minuto.", "dfe_busy");
  const cred = await credentialsFor(ctx.store, d, deps);
  const save = (patch: Record<string, any>) => saveState(ctx.store, ctx.companyId, branchId, d.cnpj, d.environment, patch);
  // a filial dona passa a ser esta quando ainda não há dona (ou a dona antiga foi desativada)
  const lock = new Date(now.getTime() + BUSY_MS).toISOString();
  st = await save({ queryingUntil: lock, ...(st && st.branchId !== branchId ? { branchId } : {}) });
  // duas consultas ao mesmo tempo: fica a que gravou a trava por último; a outra desiste sem chamar a SEFAZ
  const mine = await dfeNsuState(ctx.store, ctx.companyId, d.cnpj, d.environment);
  if (!mine?.queryingUntil || new Date(mine.queryingUntil).getTime() !== new Date(lock).getTime()) throw new BusinessError("Já existe uma consulta de notas recebidas em andamento para este CNPJ. Aguarde um minuto.", "dfe_busy");
  const counters = { novas: 0, atualizadas: 0, xmls: 0 };
  const waitUntil = new Date(now.getTime() + DFE_WAIT_MS).toISOString();
  let ult = nsu15(st.ultNSU);
  let more = false;
  try {
    for (let i = 0; i < MAX_BATCHES; i++) {
      let r: DistResult;
      try {
        r = await callDistDfe(deps.transport ?? httpsTransport, d.environment, buildDistDfeXml({ environment: d.environment, ufCode: UF_CODE[d.uf], cnpj: d.cnpj, query: { ultNSU: ult } }), { keyPem: cred.keyPem, certPem: cred.certPem });
      } catch (e) {
        if (e instanceof SoapTransportError) throw new BusinessError(`${e.message} Nada foi alterado; tente de novo mais tarde.`, "provider_error");
        if (e instanceof NfeXmlError) throw new BusinessError(e.message, "not_configured");
        throw e;
      }
      if (r.cStat === CSTAT_DIST_MISUSE) {
        st = await save({ lastQueryAt: now.toISOString(), nextAllowedAt: waitUntil, waitReason: "consumo_indevido", lastCStat: r.cStat, lastMessage: r.xMotivo });
        await audit(ctx, { module: "purchases", action: "dfe.blocked", entityType: "dfe_documents", entityId: branchId, branchId, summary: "Consulta de notas recebidas bloqueada pela SEFAZ por consumo indevido: o ERP parou por 1 hora", after: { cStat: r.cStat, nextAllowedAt: waitUntil } });
        throw new BusinessError(dfeWaitMessage(st), "dfe_blocked");
      }
      if (r.cStat === CSTAT_DIST_NONE) {
        st = await save({ ultNSU: maxNsu(ult, r.ultNSU), maxNSU: r.maxNSU, lastQueryAt: now.toISOString(), nextAllowedAt: waitUntil, waitReason: "sem_novos", lastCStat: r.cStat, lastMessage: r.xMotivo });
        break;
      }
      if (r.cStat !== CSTAT_DIST_FOUND) {
        await save({ lastQueryAt: now.toISOString(), lastCStat: r.cStat, lastMessage: r.xMotivo });
        throw new BusinessError(`A SEFAZ não aceitou a consulta: ${r.cStat} — ${r.xMotivo || "sem mensagem"}.`, "provider_rejected");
      }
      for (const doc of r.docs) await applyDoc(ctx, branchId, d.environment, doc, now, counters);
      const next = maxNsu(ult, r.ultNSU);
      const done = next >= nsu15(r.maxNSU) || next === ult;
      ult = next;
      // só grava o NSU depois de guardar os documentos do lote: se algo falhar no meio, o lote é pedido de novo
      st = await save({ ultNSU: ult, maxNSU: r.maxNSU, lastQueryAt: now.toISOString(), lastCStat: r.cStat, lastMessage: r.xMotivo, ...(done ? { nextAllowedAt: waitUntil, waitReason: "sem_novos" } : { nextAllowedAt: null, waitReason: null }) });
      more = !done;
      if (done) break;
    }
  } finally {
    // só solta a trava que é desta consulta
    const cur = await dfeNsuState(ctx.store, ctx.companyId, d.cnpj, d.environment);
    if (!cur?.queryingUntil || new Date(cur.queryingUntil).getTime() === new Date(lock).getTime()) await save({ queryingUntil: null });
  }
  await audit(ctx, {
    module: "purchases", action: "dfe.query", entityType: "dfe_documents", entityId: branchId, branchId,
    summary: `Consulta de notas recebidas direto na SEFAZ (${d.environment === "producao" ? "produção" : "homologação"})${opts.system ? ", busca automática diária" : ""}: ${counters.novas} nova(s), ${counters.atualizadas} atualizada(s)`,
    after: { novas: counters.novas, atualizadas: counters.atualizadas, ultNSU: ult },
  });
  return { ...counters, message: more ? "Ainda há notas na fila da SEFAZ: clique em “Consultar agora” de novo para continuar." : undefined };
}

// ───────────────────────────── manifestação

const EVENT_REGISTERED = new Set(["135", "136"]);
const EVENT_DUPLICATE = "573";
const MANIFEST_LABEL: Record<ManifestEventKind, string> = { ciencia: "Ciência da operação", confirmacao: "Confirmação da operação", desconhecimento: "Desconhecimento da operação", nao_realizada: "Operação não realizada" };

/**
 * Manifestação direto na SEFAZ (Ambiente Nacional), assinada com o certificado do cofre. Só grava depois do registro
 * (135/136). Evento repetido conta como já feito: o mesmo evento já gravado aqui não é reenviado, e a duplicidade
 * respondida pela SEFAZ (573) também vira "feito". Falha de conexão: nada é gravado e o reenvio é seguro.
 */
export async function manifestDfeSefaz(ctx: Ctx, id: string, kind: ManifestEventKind, justification: string | null | undefined, deps: DfeDeps = {}): Promise<Doc & { already?: boolean }> {
  requireAction(ctx, "fiscal.dfe_manifest");
  const branchId = requireBranch(ctx);
  const doc = await ctx.store.get("dfe_documents", id);
  assert(doc && doc.companyId === ctx.companyId && doc.branchId === branchId, "Nota recebida não encontrada nesta filial.");
  const just = (justification ?? "").trim();
  if (kind === "nao_realizada") assert(just.length >= 15 && just.length <= 255, "Para 'operação não realizada', escreva a justificativa (15 a 255 caracteres).");
  if (doc!.manifest === kind) return { ...doc!, already: true };
  if ((FINAL_KINDS.has(doc!.manifest) || doc!.manifest === MANIFEST_EXTERNAL) && kind === "ciencia") throw new BusinessError("A nota já tem manifestação conclusiva; a ciência não pode ser registrada depois dela.");
  const d = await dfeDirect(ctx.store, ctx.companyId, branchId);
  if (!d.ok) throw new BusinessError(d.message, "not_configured");
  const environment: SefazEnvironment = doc!.environment === "producao" || doc!.environment === "homologacao" ? doc!.environment : d.environment;
  const cred = await credentialsFor(ctx.store, d, deps);
  const now = deps.now?.() ?? new Date();
  let signed: string;
  try {
    const { xml, id: evId } = buildManifestEventXml({ accessKey: doc!.accessKey, environment, cnpj: d.cnpj, dhEvento: nfeDateTime(now, d.uf), kind, justification: just });
    signed = signXml(xml, "infEvento", evId, cred);
  } catch (e) {
    if (e instanceof NfeXmlError) throw new BusinessError(e.message);
    throw e;
  }
  let inner: string;
  let parsed: any;
  try {
    ({ inner, parsed } = await callService(deps.transport ?? httpsTransport, nationalEventEndpoint(environment), envEvento(signed, String(now.getTime()).slice(-15)), { keyPem: cred.keyPem, certPem: cred.certPem }));
  } catch (e) {
    if (e instanceof SoapTransportError) throw new BusinessError(`${e.message} Nada foi registrado aqui; pode tentar de novo (evento repetido não vale duas vezes).`, "provider_error");
    throw e;
  }
  const lot = parsed?.retEnvEvento ?? {};
  const ret = Array.isArray(lot.retEvento) ? lot.retEvento[0] : lot.retEvento;
  const inf = ret?.infEvento ?? {};
  const cStat = String(lot.cStat ?? "") === "128" && ret ? String(inf.cStat ?? "") : String(lot.cStat ?? "");
  const xMotivo = String((String(lot.cStat ?? "") === "128" && ret ? inf.xMotivo : lot.xMotivo) ?? "").slice(0, 300);
  const before = { manifest: doc!.manifest ?? null };
  if (kind === "ciencia" && cStat === CSTAT_ACK_AFTER_FINAL) {
    // a SEFAZ já tem a manifestação conclusiva desta nota, feita fora daqui (ex.: pelo contador): a ciência não cabe
    // mais, mas o XML completo já está liberado. Marca "feita fora do sistema" sem inventar qual foi.
    const cur = await ctx.store.getOrThrow("dfe_documents", doc!.id);
    if (!cur.manifest) await ctx.store.update("dfe_documents", doc!.id, { manifest: MANIFEST_EXTERNAL, manifestAt: now.toISOString(), manifestError: null, source: cur.source ?? "sefaz", environment });
    await audit(ctx, { module: "purchases", action: "dfe.manifest", entityType: "dfe_document", entityId: doc!.id, branchId, before, after: { manifest: MANIFEST_EXTERNAL, cStat }, summary: `A SEFAZ informou que a nota já tem manifestação conclusiva feita fora do sistema: a ciência não foi registrada (emitente ${doc!.emitterName ?? "—"})` });
    return { ...(await ctx.store.getOrThrow("dfe_documents", doc!.id)), already: true };
  }
  if (!EVENT_REGISTERED.has(cStat) && cStat !== EVENT_DUPLICATE) {
    const msg = `${cStat || "sem código"} — ${xMotivo || "sem mensagem"}`.slice(0, 300);
    await ctx.store.update("dfe_documents", doc!.id, { manifestError: msg });
    await audit(ctx, { module: "purchases", action: "dfe.manifest_rejected", entityType: "dfe_document", entityId: doc!.id, summary: `Manifestação "${MANIFEST_LABEL[kind]}" recusada pela SEFAZ: ${msg}`, branchId });
    throw new BusinessError(`A SEFAZ não registrou a manifestação: ${msg}`, "provider_rejected");
  }
  const duplicate = cStat === EVENT_DUPLICATE;
  const protocol = duplicate ? null : String(inf.nProt ?? "").slice(0, 60) || null;
  let manifestFileId: string | null = null;
  if (!duplicate) {
    // prova do evento (procEventoNFe): chave, CNPJ, protocolo e assinatura — sem dado de pessoa
    const f = await saveFile(ctx, { bucket: "documents", name: `manifestacao-${doc!.accessKey}-${kind}.xml`, mime: "application/xml", data: Buffer.from(procEvento(signed, cutElement(inner, "retEvento") ?? ""), "utf8"), entityType: "dfe_document", entityId: doc!.id, kind: "dfe_manifest", branchId });
    manifestFileId = f.id;
  }
  // a ciência nunca rebaixa uma manifestação conclusiva que chegou entretanto
  const fresh = await ctx.store.getOrThrow("dfe_documents", doc!.id);
  // nem o evento repetido (573) troca uma manifestação conclusiva diferente que já está gravada aqui: o 573 só diz que
  // aquele evento existe, não que ele é o último
  const keepFinal = (kind === "ciencia" && (FINAL_KINDS.has(fresh.manifest) || fresh.manifest === MANIFEST_EXTERNAL)) || (duplicate && FINAL_KINDS.has(fresh.manifest) && fresh.manifest !== kind);
  await ctx.store.update("dfe_documents", doc!.id, {
    ...(keepFinal ? {} : { manifest: kind, manifestAt: now.toISOString(), manifestBy: ctx.user.id, manifestProtocol: protocol, manifestJustification: kind === "nao_realizada" ? just : null, ...(manifestFileId ? { manifestFileId } : {}) }),
    manifestError: null,
    source: fresh.source ?? "sefaz",
    environment,
  });
  await audit(ctx, {
    module: "purchases", action: "dfe.manifest", entityType: "dfe_document", entityId: doc!.id, branchId, before, after: { manifest: keepFinal ? fresh.manifest : kind, cStat, duplicate },
    summary: duplicate ? `Manifestação já estava registrada na SEFAZ (evento repetido, conta como feito): ${MANIFEST_LABEL[kind]} (emitente ${doc!.emitterName ?? "—"})` : `Manifestação registrada direto na SEFAZ: ${MANIFEST_LABEL[kind]} (emitente ${doc!.emitterName ?? "—"})`,
  });
  return { ...(await ctx.store.getOrThrow("dfe_documents", doc!.id)), already: duplicate };
}

// ───────────────────────────── XML completo

/** Baixa o XML completo pela chave (só fica disponível depois da manifestação). Devolve true quando guardou. */
export async function downloadDfeXml(ctx: Ctx, id: string, deps: DfeDeps = {}): Promise<{ ok: true; fileId: string } | { ok: false; message: string }> {
  requireAction(ctx, "fiscal.dfe");
  const branchId = requireBranch(ctx);
  const doc = await ctx.store.get("dfe_documents", id);
  assert(doc && doc.companyId === ctx.companyId && doc.branchId === branchId, "Nota recebida não encontrada nesta filial.");
  if (doc!.xmlFileId) return { ok: true, fileId: doc!.xmlFileId };
  if (!doc!.manifest) return { ok: false, message: "O XML completo só fica disponível depois da manifestação: use “Dar ciência e baixar o XML”." };
  const d = await dfeDirect(ctx.store, ctx.companyId, branchId);
  if (!d.ok) throw new BusinessError(d.message, "not_configured");
  const environment: SefazEnvironment = doc!.environment === "producao" || doc!.environment === "homologacao" ? doc!.environment : d.environment;
  const now = deps.now?.() ?? new Date();
  const st = await dfeNsuState(ctx.store, ctx.companyId, d.cnpj, environment);
  if (st?.waitReason === "consumo_indevido" && st.nextAllowedAt && new Date(st.nextAllowedAt).getTime() > now.getTime()) return { ok: false, message: dfeWaitMessage(st) };
  const cred = await credentialsFor(ctx.store, d, deps);
  let r: DistResult;
  try {
    r = await callDistDfe(deps.transport ?? httpsTransport, environment, buildDistDfeXml({ environment, ufCode: UF_CODE[d.uf], cnpj: d.cnpj, query: { chNFe: doc!.accessKey } }), { keyPem: cred.keyPem, certPem: cred.certPem });
  } catch (e) {
    if (e instanceof SoapTransportError) return { ok: false, message: `${e.message} Tente “Baixar o XML” de novo em alguns minutos.` };
    throw e;
  }
  if (r.cStat === CSTAT_DIST_MISUSE) {
    const saved = await saveState(ctx.store, ctx.companyId, branchId, d.cnpj, environment, { nextAllowedAt: new Date(now.getTime() + DFE_WAIT_MS).toISOString(), waitReason: "consumo_indevido", lastCStat: r.cStat, lastMessage: r.xMotivo });
    await audit(ctx, { module: "purchases", action: "dfe.blocked", entityType: "dfe_documents", entityId: branchId, branchId, summary: "Download de XML bloqueado pela SEFAZ por consumo indevido: o ERP parou por 1 hora", after: { cStat: r.cStat } });
    return { ok: false, message: dfeWaitMessage(saved) };
  }
  const full = r.docs.find((x) => x.kind === "procNFe" && x.xml);
  if (r.cStat !== CSTAT_DIST_FOUND || !full) {
    const why = r.cStat === CSTAT_DIST_FOUND || r.cStat === CSTAT_DIST_NONE ? "A SEFAZ ainda não liberou o XML completo desta nota" : `A SEFAZ respondeu ${r.cStat} — ${r.xMotivo || "sem mensagem"}`;
    return { ok: false, message: `${why}. Tente “Baixar o XML” de novo em alguns minutos (a liberação depois da ciência não é imediata).` };
  }
  const fileId = await storeXml(ctx, branchId, doc!.accessKey, full.xml, now);
  await audit(ctx, { module: "purchases", action: "dfe.xml_download", entityType: "dfe_document", entityId: doc!.id, branchId, summary: `XML completo da nota recebida baixado da SEFAZ (emitente ${doc!.emitterName ?? "—"})` });
  return { ok: true, fileId };
}

/** XML completo já guardado (para abrir o recebimento). */
export async function readDfeXml(ctx: Ctx, doc: Doc): Promise<string | null> {
  if (!doc.xmlFileId) return null;
  return (await readFile(ctx, doc.xmlFileId)).data.toString("utf8");
}

/**
 * "Dar ciência e baixar o XML": registra a ciência (evento fiscal) se a nota ainda não tem manifestação e tenta
 * baixar o XML completo. A ciência fica registrada mesmo que o XML ainda não esteja liberado.
 */
export async function acknowledgeAndDownload(ctx: Ctx, id: string, deps: DfeDeps = {}): Promise<{ acknowledged: boolean; xml: boolean; message: string }> {
  requireAction(ctx, "fiscal.dfe_manifest");
  requireAction(ctx, "fiscal.dfe");
  let doc = await ctx.store.get("dfe_documents", id);
  assert(doc && doc.companyId === ctx.companyId && doc.branchId === requireBranch(ctx), "Nota recebida não encontrada nesta filial.");
  let acknowledged = false;
  if (!doc!.manifest) {
    doc = await manifestDfeSefaz(ctx, id, "ciencia", null, deps);
    acknowledged = doc.manifest === "ciencia";
  }
  const x = await downloadDfeXml(ctx, id, deps);
  const head = acknowledged ? "Ciência da operação registrada na SEFAZ. " : doc!.manifest === MANIFEST_EXTERNAL ? "A nota já tinha manifestação conclusiva feita fora do sistema (a ciência não foi registrada). " : "";
  if (x.ok) return { acknowledged, xml: true, message: `${head}XML completo baixado: já pode “Abrir recebimento”. Lembre da manifestação final dentro do prazo.` };
  return { acknowledged, xml: false, message: `${head}${x.message}` };
}

// ───────────────────────────── prazos

const addDays = (isoDate: string, days: number) => new Date(new Date(isoDate).getTime() + days * 86400_000).toISOString();

/** Notas com ciência e sem manifestação final, com o prazo (90 dias da autorização — regra geral). */
export function pendingFinalManifest(rows: Doc[], now = new Date()): Array<{ doc: Doc; deadline: string | null; daysLeft: number | null }> {
  return rows
    .filter((r) => r.manifest === "ciencia" && r.situation !== "cancelada" && r.situation !== "denegada")
    .map((doc) => {
      const from = doc.authorizedAt ?? doc.issuedAt ?? null;
      const deadline = from ? addDays(from, DFE_FINAL_DAYS) : null;
      return { doc, deadline, daysLeft: deadline ? Math.floor((new Date(deadline).getTime() - now.getTime()) / 86400_000) : null };
    })
    .sort((a, b) => (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999));
}

/** Prazo da ciência (10 dias da autorização — regra geral) para a nota ainda sem manifestação. */
export function ackDeadline(doc: Doc): string | null {
  const from = doc.authorizedAt ?? doc.issuedAt ?? null;
  return from ? addDays(from, DFE_ACK_DAYS) : null;
}

// ───────────────────────────── busca automática diária (opcional, começa desligada)

/** Rotina diária: só para a filial que ligou a busca automática, com o recurso ligado e o caminho direto disponível. */
export async function runDfeDaily(store: Store, companyId: string, deps: DfeDeps = {}) {
  if ((await getSetting<boolean>(store, companyId, null, "feature.consultaDfe", false)) !== true) return { skipped: "recurso desligado" };
  const branches = await listAll(store, "branches", { filters: [["eq", "companyId", companyId]] });
  const out: Record<string, unknown> = {};
  const seen = new Set<string>();
  for (const b of branches) {
    if (b.status === "inactive") continue;
    const s = await dfeSettings(store, companyId, b.id);
    if (!s.daily || s.path === "focus") continue;
    const d = await dfeDirect(store, companyId, b.id);
    if (!d.ok) {
      out[b.id] = { skipped: d.message };
      continue;
    }
    // filiais com o mesmo CNPJ e ambiente dividem o mesmo NSU: consulta uma vez só
    const k = `${d.cnpj}|${d.environment}`;
    if (seen.has(k)) continue;
    try {
      out[b.id] = await syncDfeSefaz(systemCtx(store, companyId, b.id), deps, { system: true });
      seen.add(k);
    } catch (e: any) {
      const code = e instanceof BusinessError ? e.code ?? "erro" : "erro";
      // a filial que não é a dona do CNPJ só cede a vez: a dona, mais adiante na lista, ainda consulta
      if (code !== "dfe_other_branch") seen.add(k);
      out[b.id] = { skipped: code };
    }
  }
  return out;
}
