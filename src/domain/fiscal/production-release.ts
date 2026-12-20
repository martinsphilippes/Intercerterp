import { detId, isConflict, listAll } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { unscoped } from "@/lib/db/scoped-store";
import { nowIso, today } from "@/lib/dates";
import type { Ctx } from "@/lib/core/ctx";
import { requireAction } from "@/lib/core/ctx";
import { assert, BusinessError, PermissionError } from "@/lib/core/errors";
import { audit } from "@/lib/core/audit";
import { notify } from "@/lib/core/notify";
import { onlyDigits } from "@/lib/core/text";
import { UF_CODE } from "./sefaz/uf";

/**
 * Etapa 9, item 2.3 — regra por UF e liberação da produção no SEFAZ direto.
 *
 * Padrão fechado: sem liberação, a produção continua recusada. A liberação é POR FILIAL e POR MODELO (NF-e e NFC-e
 * separadas), feita pelo administrador da plataforma numa tela — sem mexer em código a cada cliente.
 *
 * O sistema confere as condições sozinho (ninguém digita "passou"):
 *  - a filial usa o SEFAZ direto e o modelo está habilitado;
 *  - "Testar conexão" responde 107 para o modelo (o teste roda na hora da liberação, com o certificado da filial);
 *  - na PRIMEIRA filial de cada UF (olhando todas as empresas), uma nota daquele modelo autorizada em homologação por
 *    aquela filial, pelo SEFAZ direto (nota de simulação não vale). Da segunda filial da UF em diante, basta o teste.
 *  - NFC-e: nome do contador que deu o OK e a data (única coisa digitada).
 *
 * Santa Catarina: NFC-e recusada enquanto não houver programa homologado no estado (lista `NFCE_BLOCKED_UF`).
 *
 * Fica registrado: quem liberou, quando, a UF, o CNPJ e as notas que serviram de prova (número, chave e protocolo —
 * nunca o XML). A primeira nota de produção de cada UF avisa o administrador da plataforma com o resultado.
 *
 * A tabela `fiscal_production_releases` é do contrato da plataforma: a empresa só lê a própria; só este módulo grava
 * (sem escopo, depois da conferência de administrador da plataforma) e ela fica fora do backup da empresa — restaurar
 * uma cópia antiga nunca devolve uma liberação revogada.
 */

export const RELEASE_MODELS = ["nfe", "nfce"] as const;
export type ReleaseModel = (typeof RELEASE_MODELS)[number];
export const RELEASE_MODEL_LABEL: Record<ReleaseModel, string> = { nfe: "NF-e", nfce: "NFC-e" };
const MODEL_CODE: Record<ReleaseModel, string> = { nfe: "55", nfce: "65" };

/** UFs em que a NFC-e pelo SEFAZ direto é recusada (homologação e produção), com o motivo mostrado ao usuário. */
export const NFCE_BLOCKED_UF: Record<string, string> = {
  SC: "Santa Catarina: a NFC-e está recusada neste sistema. O estado exige programa de caixa homologado na SEFAZ de Santa Catarina, e este sistema ainda não tem essa homologação. A NF-e (modelo 55) não é afetada.",
};

export const RELEASE_ACTION = "fiscal.production_release";

export const releaseId = (companyId: string, branchId: string, model: string) => detId("fiscalrelease", companyId, branchId, model);

/** UF do emitente, pela mesma regra do emissor (filial; senão o endereço da filial sobre o da empresa). */
export function emitterUf(company: Doc | null, branch: Doc | null): string {
  const a = { ...(company?.address ?? {}), ...(branch?.address ?? {}) } as Record<string, any>;
  return String(branch?.uf ?? a.uf ?? "").trim().toUpperCase();
}

/** CNPJ com que a filial emite: o dela; sem CNPJ próprio, o da empresa (mesma regra da emissão). */
export function emitterCnpj(company: Doc | null, branch: Doc | null): string {
  return onlyDigits(branch?.cnpj ?? "") || onlyDigits(company?.cnpj ?? "");
}

/**
 * Filial emitente pelo CNPJ quando a configuração fiscal é da empresa: a única filial ativa que emite com aquele CNPJ
 * (o dela ou, sem CNPJ próprio, o da empresa). Duas ou mais: não dá para saber — devolve null e a produção recusa.
 */
export async function resolveEmitterBranch(store: Store, companyId: string, cnpj: string): Promise<string | null> {
  if (!cnpj) return null;
  const [company, branches] = await Promise.all([store.get("companies", companyId), listAll(store, "branches", { filters: [["eq", "companyId", companyId]] })]);
  const hits = branches.filter((b) => b.companyId === companyId && (b.status ?? "active") === "active" && emitterCnpj(company, b) === cnpj);
  return hits.length === 1 ? hits[0].id : null;
}

function guard(ctx: Ctx) {
  if (!ctx.user.isAdmin) throw new PermissionError("Só o administrador da plataforma libera ou revoga a produção fiscal.");
  requireAction(ctx, RELEASE_ACTION);
}

// ───────────────────────────── recusa na emissão (usada pelo emissor SEFAZ direto)

/**
 * Motivo para recusar a emissão, ou null quando pode seguir. A NFC-e em UF não atendida é recusada nos dois ambientes;
 * a produção só passa com liberação em vigor daquela filial, daquele modelo e daquela UF.
 */
export async function emissionRefusal(
  store: Store,
  i: { companyId: string; branchId: string | null; model: ReleaseModel; uf: string; cnpj?: string | null; environment: "homologacao" | "producao"; productionOpen?: boolean; via?: string },
): Promise<{ code: string; message: string } | null> {
  if (i.model === "nfce" && NFCE_BLOCKED_UF[i.uf]) return { code: "UF_NAO_ATENDIDA", message: NFCE_BLOCKED_UF[i.uf] };
  if (i.environment !== "producao" || i.productionOpen) return null;
  const label = RELEASE_MODEL_LABEL[i.model];
  // caminho usado na emissão (o padrão é o SEFAZ direto; a Focus NFe passa o próprio nome — etapa 10, item c)
  const via = i.via ?? "SEFAZ direto";
  const closed = `${via} em produção ainda não liberado para esta filial (${label}). A liberação é por filial e por modelo, feita pelo administrador da plataforma depois da homologação real. Use o ambiente de homologação nesta filial.`;
  if (!i.branchId) return { code: "HOMOLOGACAO", message: `${via} em produção: não foi possível identificar a filial emitente pelo CNPJ, e a liberação é por filial (${label}), depois da homologação real. Confira o CNPJ das filiais.` };
  const rel = await store.get("fiscal_production_releases", releaseId(i.companyId, i.branchId, i.model));
  if (!rel || rel.status !== "released" || rel.companyId !== i.companyId) return { code: "HOMOLOGACAO", message: closed };
  if (rel.uf !== i.uf) return { code: "HOMOLOGACAO", message: `A produção desta filial (${label}) foi liberada para a UF ${rel.uf}, mas a filial agora está em ${i.uf || "UF não preenchida"}. Peça nova liberação ao administrador da plataforma (vale a regra da homologação real por UF).` };
  // a liberação é do estabelecimento (CNPJ) que provou a homologação: trocar o CNPJ da filial pede nova liberação
  if (rel.cnpj && i.cnpj && rel.cnpj !== onlyDigits(i.cnpj)) return { code: "HOMOLOGACAO", message: `A produção desta filial (${label}) foi liberada para o CNPJ ${rel.cnpj}, mas a filial agora emite com outro CNPJ. Peça nova liberação ao administrador da plataforma (vale a regra da homologação real).` };
  return null;
}

/**
 * Etapa 10, item c — trava de produção na Focus NFe. A mesma regra do SEFAZ direto: NF-e e NFC-e em produção pela Focus
 * só com a liberação daquela filial, daquele modelo, daquela UF e daquele CNPJ. A homologação da Focus não muda (nada
 * é recusado lá). Cancelamento, carta de correção e consulta de nota já emitida não passam por aqui. NFS-e fica fora
 * (a liberação é só da NF-e e da NFC-e). Padrão fechado: qualquer dúvida recusa.
 */
export const FOCUS_VIA = "Focus NFe";
export async function focusProductionRefusal(
  store: Store,
  i: { companyId: string; branchId: string | null; model: string; environment: string | null | undefined; cnpj?: string | null },
): Promise<{ code: string; message: string } | null> {
  if (i.environment !== "producao" || !(RELEASE_MODELS as readonly string[]).includes(i.model)) return null;
  const model = i.model as ReleaseModel;
  try {
    const company = await store.get("companies", i.companyId);
    let branchId = i.branchId;
    let branch = branchId ? await store.get("branches", branchId) : null;
    const cnpj = onlyDigits(i.cnpj ?? "") || emitterCnpj(company, branch);
    if (!branch || branch.companyId !== i.companyId) {
      branchId = await resolveEmitterBranch(store, i.companyId, cnpj);
      branch = branchId ? await store.get("branches", branchId) : null;
    }
    return await emissionRefusal(store, { companyId: i.companyId, branchId: branch ? branch.id : null, model, uf: emitterUf(company, branch), cnpj, environment: "producao", via: FOCUS_VIA });
  } catch {
    return { code: "HOMOLOGACAO", message: `${FOCUS_VIA} em produção: não foi possível conferir a liberação desta filial (depois da homologação real, por filial e modelo). Tente de novo.` };
  }
}

/** Liberação em vigor da filial e do modelo (ou null). */
export async function activeRelease(store: Store, companyId: string, branchId: string | null, model: ReleaseModel): Promise<Doc | null> {
  if (!branchId) return null;
  const rel = await store.get("fiscal_production_releases", releaseId(companyId, branchId, model));
  return rel && rel.status === "released" && rel.companyId === companyId ? rel : null;
}

// ───────────────────────────── condições

export interface ConnectionDetail {
  provider: string;
  environment: string;
  uf: string;
  /** cStat do serviço de status por modelo (null = não consultado) */
  nfe: string | null;
  nfce: string | null;
  /** NFC-e: QR Code pronto para emitir (versão 3, ou versão 2 com CSC e ID configurados) */
  nfceQrOk?: boolean | null;
}

export interface ReleaseCondition {
  key: "provider" | "model" | "uf" | "connection" | "proof" | "accountant" | "focus_key_homologacao" | "focus_key_producao";
  ok: boolean;
  /** null = só dá para saber na hora (teste de conexão) */
  pending?: boolean;
  text: string;
}

// ───────────────────────────── etapa 11: chaves da Focus (homologação e produção)

export type FocusKeyEnv = "homologacao" | "producao";
const KEY_LABEL: Record<FocusKeyEnv, string> = { homologacao: "homologação", producao: "produção" };

/** Resultado do teste de uma chave da Focus: nunca guarda a chave, só o resultado. */
export interface FocusKeyTest {
  environment: FocusKeyEnv;
  ok: boolean;
  message: string;
  httpStatus: number | null;
  at: string;
}
export type FocusKeyTests = Record<FocusKeyEnv, FocusKeyTest>;

/** Problema da chave que se vê sem chamar a Focus (variável não configurada, nome não permitido ou não definida). */
export async function focusKeyStaticProblem(cfg: Doc | null, env: FocusKeyEnv): Promise<string | null> {
  const { focusTokenRefFor } = await import("./providers");
  const { fiscalTokenRefProblem } = await import("../integrations");
  const label = KEY_LABEL[env];
  if (cfg?.tokenRef === "") return `Falta a chave de ${label} da Focus NFe: o vínculo de credencial foi removido (Central de integrações).`;
  const ref = focusTokenRefFor(cfg, env);
  if (!ref) return `Falta a chave de ${label} da Focus NFe (Fiscal › Configurações fiscais › Conexão e ambiente).`;
  const p = fiscalTokenRefProblem(ref);
  if (p) return `Chave de ${label} da Focus NFe com nome de variável não permitido: ${p}`;
  if (!process.env[ref]) return `Falta a chave de ${label} da Focus NFe: a variável ${ref} não está definida no servidor.`;
  return null;
}

/**
 * Testa as duas chaves da Focus da filial: só a conferência da chave (consulta de uma referência que não existe),
 * nenhuma nota é emitida. A chave de produção é testada no endereço de produção da Focus; a de homologação, no de
 * homologação. A chave nunca aparece no resultado.
 */
export async function testFocusKeys(cfg: Doc | null, cnpj: string): Promise<FocusKeyTests> {
  const { FocusNfeProvider, focusTokenRefFor } = await import("./providers");
  const out = {} as FocusKeyTests;
  for (const env of ["homologacao", "producao"] as const) {
    const label = KEY_LABEL[env];
    const at = nowIso();
    const problem = await focusKeyStaticProblem(cfg, env);
    if (problem) {
      out[env] = { environment: env, ok: false, message: problem, httpStatus: null, at };
      continue;
    }
    const provider = new FocusNfeProvider(String(process.env[focusTokenRefFor(cfg, env)!]), env, process.env.FOCUSNFE_BASE_URL || undefined);
    // endereço trocado por variável do servidor apontando para o outro ambiente: o teste não diria nada desta chave
    if (provider.environment !== env) {
      out[env] = { environment: env, ok: false, message: `Chave de ${label} da Focus NFe não testada: o endereço da Focus configurado no servidor é de ${KEY_LABEL[provider.environment]}.`, httpStatus: null, at };
      continue;
    }
    try {
      const r = (await provider.test(cnpj)) as { ok: boolean; message: string; httpStatus?: number };
      out[env] = { environment: env, ok: r.ok, message: (r.ok ? `Chave de ${label} aceita pela Focus NFe.` : `Chave de ${label} recusada pela Focus NFe: ${r.message}`).slice(0, 400), httpStatus: r.httpStatus ?? null, at };
    } catch (e: any) {
      out[env] = { environment: env, ok: false, message: `Chave de ${label} da Focus NFe não conferida (falha de conexão): ${String(e?.message ?? e)}`.slice(0, 400), httpStatus: null, at };
    }
  }
  return out;
}

export interface ProofNote {
  id: string;
  number: number | null;
  series: string | null;
  accessKey: string;
  protocol: string;
  authorizedAt: string;
}

/**
 * Notas que servem de prova: daquele modelo, autorizadas em homologação por aquela filial, pelo SEFAZ direto. O
 * ambiente e a chave são conferidos no estado gravado pelo emissor (`fiscal_sefaz_state`), não só no documento: nota
 * que foi transmitida em produção, de simulação ou gravada por fora não serve.
 * Etapa 10: a prova vale por filial e modelo, qualquer que seja o provedor do teste — nota autorizada em homologação
 * pela Focus NFe também serve (a Focus não grava estado próprio aqui: valem o ambiente gravado no envio de verdade
 * — `sentEnvironment`, desde a etapa 10; nota mais antiga não serve —, a chave e o protocolo).
 */
export async function proofNotes(store: Store, companyId: string, company: Doc | null, branch: Doc, model: ReleaseModel, uf: string): Promise<ProofNote[]> {
  const docs = await listAll(store, "fiscal_documents", {
    filters: [["eq", "companyId", companyId], ["eq", "branchId", branch.id], ["eq", "model", model], ["eq", "environment", "homologacao"], ["eq", "status", ["authorized", "cancelled"]]],
  });
  const cnpj = emitterCnpj(company, branch);
  const candidates = docs
    .filter((d) => d.companyId === companyId && (d.provider === "sefaz" || d.provider === "focusnfe") && d.isSimulated !== true && d.protocol && d.authorizedAt && d.ref)
    .filter((d) => {
      const key = onlyDigits(d.accessKey ?? "");
      // chave: UF (2) + ano e mês (4) + CNPJ (14) + modelo (2) …
      return Boolean(cnpj) && key.length === 44 && key.slice(0, 2) === UF_CODE[uf] && key.slice(6, 20) === cnpj && key.slice(20, 22) === MODEL_CODE[model];
    })
    .sort((a, b) => String(b.authorizedAt).localeCompare(String(a.authorizedAt)));
  const out: ProofNote[] = [];
  for (const d of candidates) {
    if (out.length >= 3) break;
    if (d.provider === "focusnfe") {
      // só nota com o ambiente do envio gravado (desde a etapa 10) e enviado de fato em homologação
      if (d.sentEnvironment !== "homologacao") continue;
      out.push({ id: d.id, number: d.number ?? null, series: d.series ?? null, accessKey: onlyDigits(d.accessKey), protocol: String(d.protocol), authorizedAt: String(d.authorizedAt) });
      continue;
    }
    const st = await store.get("fiscal_sefaz_state", detId("sefazstate", d.ref));
    if (!st || st.companyId !== companyId || st.environment !== "homologacao" || !["authorized", "cancelled"].includes(st.status) || onlyDigits(st.accessKey ?? "") !== onlyDigits(d.accessKey)) continue;
    out.push({ id: d.id, number: d.number ?? null, series: d.series ?? null, accessKey: onlyDigits(d.accessKey), protocol: String(d.protocol), authorizedAt: String(d.authorizedAt) });
  }
  return out;
}

/** Outra liberação em vigor da mesma UF e modelo, em qualquer empresa (a mais antiga): prova que a UF já foi homologada. */
async function ufProven(store: Store, uf: string, model: ReleaseModel, exceptId: string): Promise<Doc | null> {
  const all = await listAll(unscoped(store), "fiscal_production_releases", { filters: [["eq", "uf", uf], ["eq", "model", model], ["eq", "status", "released"]] });
  return all.filter((r) => r.id !== exceptId).sort((a, b) => String(a.releasedAt).localeCompare(String(b.releasedAt)))[0] ?? null;
}

export interface ReleaseCheck {
  ok: boolean;
  uf: string;
  cnpj: string;
  firstOfUf: boolean;
  ufProofReleaseId: string | null;
  proofs: ProofNote[];
  conditions: ReleaseCondition[];
}

/**
 * Confere as condições da filial e do modelo. Sem `test`, a condição da conexão fica "a conferir na hora" (a tela usa
 * assim); a liberação sempre passa o resultado do teste feito naquele instante.
 */
export async function releaseConditions(ctx: Ctx, branchId: string, model: ReleaseModel, test?: { ok: boolean; message: string; detail?: ConnectionDetail | null } | null, keyTests?: FocusKeyTests | null): Promise<ReleaseCheck> {
  const label = RELEASE_MODEL_LABEL[model];
  const [company, branch] = await Promise.all([ctx.store.get("companies", ctx.companyId), ctx.store.get("branches", branchId)]);
  assert(branch && branch.companyId === ctx.companyId, "Filial não encontrada nesta empresa.");
  const { getFiscalConfig } = await import("./service");
  const cfg = await getFiscalConfig(ctx.store, ctx.companyId, branchId);
  const uf = emitterUf(company, branch);
  const conditions: ReleaseCondition[] = [];

  const isSefaz = cfg?.provider === "sefaz";
  // etapa 10: a mesma liberação vale para a Focus NFe (a trava de produção é a mesma)
  const isFocus = cfg?.provider === "focusnfe";
  conditions.push({
    key: "provider",
    ok: isSefaz || isFocus,
    text: isSefaz ? "A filial usa o SEFAZ direto." : isFocus ? "A filial usa a Focus NFe." : "A filial não usa o SEFAZ direto nem a Focus NFe (Fiscal › Configurações fiscais › Conexão e ambiente). A liberação só existe para esses caminhos.",
  });

  const enabled = model === "nfe" ? cfg?.nfeEnabled !== false && Boolean(cfg) : cfg?.nfceEnabled === true;
  conditions.push({ key: "model", ok: enabled, text: enabled ? `${label} habilitada na filial.` : `${label} não está habilitada na filial (Fiscal › Configurações fiscais).` });

  const blocked = model === "nfce" ? NFCE_BLOCKED_UF[uf] : undefined;
  const ufOk = Boolean(UF_CODE[uf]) && !blocked;
  conditions.push({ key: "uf", ok: ufOk, text: blocked ?? (UF_CODE[uf] ? `UF da filial: ${uf}.` : "UF da filial não preenchida (cadastro da filial).") });

  const cStat = test?.detail ? (model === "nfe" ? test.detail.nfe : test.detail.nfce) : null;
  const sameUf = !test?.detail || test.detail.uf === uf;
  // NFC-e: além do 107, o QR Code precisa estar pronto (versão 2 sem CSC configurado não emite)
  const qrOk = model !== "nfce" || test?.detail?.nfceQrOk !== false;
  const connOk = isFocus
    ? Boolean(test?.ok && test.detail && test.detail.provider === "focusnfe")
    : Boolean(test?.detail && test.detail.provider === "sefaz" && cStat === "107" && sameUf && qrOk);
  conditions.push({
    key: "connection",
    ok: connOk,
    pending: test === undefined,
    // Focus: o teste confere a credencial na Focus (ela não devolve o 107 da SEFAZ)
    text: isFocus
      ? test === undefined
        ? "Teste de conexão: o sistema testa na hora da liberação e exige que a Focus NFe aceite a credencial da filial."
        : connOk
          ? `Teste de conexão: credencial aceita pela Focus NFe (${test!.detail!.environment}).`
          : `Teste de conexão: a Focus NFe não aceitou a credencial: ${String(test?.message ?? "sem resposta").slice(0, 300)}`
      : test === undefined
      ? `Teste de conexão: o sistema testa na hora da liberação e exige a resposta 107 para a ${label}.`
      : connOk
        ? `Teste de conexão: 107 para a ${label} (${test!.detail!.environment}).`
        : `Teste de conexão sem a resposta 107 para a ${label}: ${String(test?.message ?? "sem resposta").slice(0, 300)}`,
  });

  // etapa 11: Focus — as duas chaves (homologação e produção). Sem o teste (tela), mostra o que falta sem chamar a Focus.
  if (isFocus) {
    for (const env of ["homologacao", "producao"] as const) {
      const key = env === "homologacao" ? ("focus_key_homologacao" as const) : ("focus_key_producao" as const);
      if (keyTests === undefined) {
        const problem = await focusKeyStaticProblem(cfg, env);
        conditions.push({ key, ok: !problem, pending: !problem, text: problem ?? `Chave de ${KEY_LABEL[env]} da Focus NFe: o sistema testa na hora da liberação (só a conferência da chave; nenhuma nota é emitida).` });
      } else {
        const t = keyTests?.[env];
        conditions.push({ key, ok: Boolean(t?.ok), text: t?.message ?? `Chave de ${KEY_LABEL[env]} da Focus NFe não testada.` });
      }
    }
  }

  const id = releaseId(ctx.companyId, branchId, model);
  const proven = ufOk ? await ufProven(ctx.store, uf, model, id) : null;
  const firstOfUf = !proven;
  const proofs = ufOk ? await proofNotes(ctx.store, ctx.companyId, company, branch!, model, uf) : [];
  const proofOk = !firstOfUf || proofs.length > 0;
  conditions.push({
    key: "proof",
    ok: proofOk,
    text: !firstOfUf
      ? `A UF ${uf} já tem ${label} liberada em outra filial: basta o teste de conexão.`
      : proofs.length
        ? `Primeira filial da UF ${uf}: ${label} nº ${proofs.map((p) => p.number ?? "?").join(", ")} autorizada em homologação por esta filial.`
        : isFocus
          ? `Primeira filial da UF ${uf || "?"}: falta uma ${label} autorizada em homologação por esta filial, pela Focus NFe ou pelo SEFAZ direto (nota de simulação não vale).`
          : `Primeira filial da UF ${uf || "?"}: falta uma ${label} autorizada em homologação por esta filial, pelo SEFAZ direto (nota de simulação não vale).`,
  });

  return { ok: conditions.every((c) => c.ok), uf, cnpj: emitterCnpj(company, branch), firstOfUf, ufProofReleaseId: proven?.id ?? null, proofs, conditions };
}

// ───────────────────────────── tela

export interface ReleaseRow {
  branchId: string;
  branchName: string;
  cnpj: string;
  uf: string;
  provider: string | null;
  environment: string | null;
  lastTestAt: string | null;
  lastTestResult: string | null;
  models: Array<{ model: ReleaseModel; label: string; release: Doc | null; check: ReleaseCheck }>;
}

/** Filiais da empresa com a situação de cada modelo (a conexão é conferida só na hora de liberar). */
export async function releaseOverview(ctx: Ctx): Promise<ReleaseRow[]> {
  guard(ctx);
  const { getFiscalConfig } = await import("./service");
  const [company, branches] = await Promise.all([ctx.store.get("companies", ctx.companyId), listAll(ctx.store, "branches", { filters: [["eq", "companyId", ctx.companyId]] })]);
  const rows: ReleaseRow[] = [];
  const releases = await listAll(ctx.store, "fiscal_production_releases", { filters: [["eq", "companyId", ctx.companyId]] });
  const byKey = new Map(releases.filter((r) => r.companyId === ctx.companyId).map((r) => [`${r.branchId}:${r.model}`, r]));
  // filial inativa com liberação em vigor continua na lista: precisa dar para revogar
  const listed = branches.filter((x) => x.companyId === ctx.companyId && ((x.status ?? "active") === "active" || RELEASE_MODELS.some((m) => byKey.get(`${x.id}:${m}`)?.status === "released")));
  for (const b of listed.sort((a, c) => String(a.name).localeCompare(String(c.name)))) {
    const cfg = await getFiscalConfig(ctx.store, ctx.companyId, b.id);
    const models: ReleaseRow["models"] = [];
    for (const model of RELEASE_MODELS) models.push({ model, label: RELEASE_MODEL_LABEL[model], release: byKey.get(`${b.id}:${model}`) ?? null, check: await releaseConditions(ctx, b.id, model) });
    rows.push({ branchId: b.id, branchName: b.name, cnpj: emitterCnpj(company, b), uf: emitterUf(company, b), provider: cfg?.provider ?? null, environment: cfg?.environment ?? null, lastTestAt: cfg?.lastTestAt ?? null, lastTestResult: cfg?.lastTestResult ?? null, models });
  }
  return rows;
}

// ───────────────────────────── liberar e revogar

/** Data AAAA-MM-DD que existe no calendário (31 de fevereiro não passa). */
function validIsoDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

const snapshot = (r: Doc) => ({ status: r.status, uf: r.uf, cnpj: r.cnpj ?? null, releasedAt: r.releasedAt ?? null, releasedByName: r.releasedByName ?? null, revokedAt: r.revokedAt ?? null, revokedByName: r.revokedByName ?? null, revokeReason: r.revokeReason ?? null });

export async function releaseProduction(ctx: Ctx, input: { branchId: string; model: string; accountantName?: string | null; accountantOkDate?: string | null; note?: string | null }) {
  guard(ctx);
  assert((RELEASE_MODELS as readonly string[]).includes(input.model), "Modelo inválido: a liberação é da NF-e ou da NFC-e.");
  const model = input.model as ReleaseModel;
  const label = RELEASE_MODEL_LABEL[model];
  const company = await ctx.store.get("companies", ctx.companyId);
  assert(company && !company.isPlatform, "Escolha, no topo da tela, a empresa cliente que vai emitir.");
  const branch = await ctx.store.get("branches", input.branchId);
  assert(branch && branch.companyId === ctx.companyId, "Filial não encontrada nesta empresa.");
  const id = releaseId(ctx.companyId, branch.id, model);
  const before = await ctx.store.get("fiscal_production_releases", id);
  assert(!(before && before.status === "released"), `A produção da ${label} já está liberada para esta filial.`);

  // NFC-e: o nome do contador que deu o OK e a data ficam registrados
  const accountantName = String(input.accountantName ?? "").trim();
  const accountantOkDate = String(input.accountantOkDate ?? "").trim();
  if (model === "nfce") {
    assert(accountantName.length >= 3, "NFC-e: informe o nome do contador que deu o OK.");
    assert(validIsoDate(accountantOkDate), "NFC-e: informe a data do OK do contador.");
    assert(accountantOkDate <= today(), "NFC-e: a data do OK do contador não pode ser futura.");
  }

  // o sistema confere sozinho: teste de conexão feito agora, com o certificado da filial
  const { testFiscalConnection, getFiscalConfig } = await import("./service");
  const test = (await testFiscalConnection(ctx, branch.id)) as { ok: boolean; message: string; detail?: ConnectionDetail | null };
  // etapa 11: Focus — testa também as duas chaves (homologação e produção); só a conferência, nenhuma nota é emitida
  const cfgNow = await getFiscalConfig(ctx.store, ctx.companyId, branch.id);
  const viaProvider = cfgNow?.provider === "focusnfe" ? "focusnfe" : "sefaz";
  const keyTests = viaProvider === "focusnfe" ? await testFocusKeys(cfgNow, emitterCnpj(company, branch)) : null;
  const check = await releaseConditions(ctx, branch.id, model, test, keyTests);
  if (!check.ok) {
    const missing = check.conditions.filter((c) => !c.ok).map((c) => c.text);
    await audit(ctx, { module: "fiscal", action: "production.release_refused", entityType: "fiscal_production_release", entityId: id, summary: `Liberação da produção (${label}) recusada: ${missing.join(" | ")}`.slice(0, 480), result: "failure", branchId: branch.id });
    throw new BusinessError(`Não liberado. ${missing.join(" ")}`, "release_conditions");
  }

  const data: Record<string, any> = {
    companyId: ctx.companyId,
    branchId: branch.id,
    model,
    provider: viaProvider,
    uf: check.uf,
    cnpj: check.cnpj,
    status: "released",
    releasedAt: nowIso(),
    releasedBy: ctx.user.id,
    releasedByName: ctx.user.name,
    firstOfUf: check.firstOfUf,
    ufProofReleaseId: check.ufProofReleaseId,
    testAt: nowIso(),
    testEnvironment: test.detail?.environment ?? null,
    testCStat: viaProvider === "focusnfe" ? null : "107",
    focusKeyTests: keyTests ? [keyTests.homologacao, keyTests.producao] : null,
    testMessage: String(test.message ?? "").slice(0, 500),
    proofs: check.firstOfUf ? check.proofs : [],
    accountantName: model === "nfce" ? accountantName.slice(0, 200) : null,
    accountantOkDate: model === "nfce" ? accountantOkDate : null,
    note: String(input.note ?? "").trim().slice(0, 500) || null,
    revokedAt: null,
    revokedBy: null,
    revokedByName: null,
    revokeReason: null,
  };
  // tabela do contrato da plataforma: a gravação é sem escopo (a conferência de administrador já foi feita acima)
  const platform = unscoped(ctx.store);
  let doc: Doc;
  if (before) doc = await platform.update("fiscal_production_releases", id, { ...data, history: [...((before.history as any[]) ?? []), snapshot(before)].slice(-20) });
  else {
    try {
      doc = await platform.create("fiscal_production_releases", { ...data, createdBy: ctx.user.id, history: [] }, id);
    } catch (e) {
      if (!isConflict(e)) throw e;
      throw new BusinessError(`A produção da ${label} já está liberada para esta filial.`);
    }
  }
  const proofText = check.firstOfUf ? `primeira filial da UF; prova: ${label} nº ${check.proofs.map((p) => p.number ?? "?").join(", ")} em homologação` : "UF já liberada em outra filial; prova: teste de conexão";
  const testText = viaProvider === "focusnfe" ? "credencial aceita pela Focus NFe; chaves de homologação e de produção aceitas" : "teste de conexão 107";
  await audit(ctx, {
    module: "fiscal", action: "production.release", entityType: "fiscal_production_release", entityId: id, branchId: branch.id,
    summary: `Produção liberada ${viaProvider === "focusnfe" ? "na Focus NFe" : "no SEFAZ direto"}: ${label}, filial ${branch.name}, UF ${check.uf} (${proofText}; ${testText}${model === "nfce" ? `; contador ${accountantName}, OK em ${accountantOkDate}` : ""})`.slice(0, 480),
    before: before ? snapshot(before) : null, after: { ...snapshot(doc), firstOfUf: doc.firstOfUf, proofs: doc.proofs, accountantName: doc.accountantName, accountantOkDate: doc.accountantOkDate, focusKeyTests: doc.focusKeyTests ?? null },
  });
  return doc;
}

export async function revokeProductionRelease(ctx: Ctx, input: { branchId: string; model: string; reason: string }) {
  guard(ctx);
  assert((RELEASE_MODELS as readonly string[]).includes(input.model), "Modelo inválido: a liberação é da NF-e ou da NFC-e.");
  const model = input.model as ReleaseModel;
  const reason = String(input.reason ?? "").trim();
  assert(reason.length >= 5, "Informe o motivo da revogação.");
  const id = releaseId(ctx.companyId, input.branchId, model);
  const before = await ctx.store.get("fiscal_production_releases", id);
  assert(before && before.companyId === ctx.companyId && before.status === "released", "Não há liberação em vigor para esta filial e modelo.");
  const doc = await unscoped(ctx.store).update("fiscal_production_releases", id, { status: "revoked", revokedAt: nowIso(), revokedBy: ctx.user.id, revokedByName: ctx.user.name, revokeReason: reason.slice(0, 500) });
  await audit(ctx, {
    module: "fiscal", action: "production.revoke", entityType: "fiscal_production_release", entityId: id, branchId: input.branchId, reason,
    summary: `Liberação da produção revogada: ${RELEASE_MODEL_LABEL[model]}, UF ${before!.uf}. A emissão em produção volta a ser recusada nesta filial.`,
    before: snapshot(before!), after: snapshot(doc),
  });
  return doc;
}

// ───────────────────────────── primeira nota de produção de cada UF

/**
 * Chamado quando chega o resultado de uma nota de produção do SEFAZ direto (e, desde a etapa 10, da Focus NFe). Guarda o primeiro resultado da filial e
 * avisa o administrador da plataforma no primeiro resultado da UF (autorizada, ou o código da rejeição) e, se o
 * primeiro foi rejeição, também na primeira autorização. Nunca leva XML nem dado do destinatário.
 */
export async function noteProductionResult(ctx: Ctx, doc: Doc, r: { status: string; statusCode?: string | null; raw?: unknown }): Promise<void> {
  // ambiente da transmissão de verdade (o emissor devolve); o do documento pode ser o do rascunho
  const environment = (r.raw as { environment?: string } | null | undefined)?.environment ?? doc.environment;
  if (environment !== "producao" || (doc.provider !== "sefaz" && doc.provider !== "focusnfe") || doc.isSimulated === true) return;
  // Focus: só nota enviada de fato em produção depois desta trava (nota antiga consultada não conta como "primeira")
  if (doc.provider === "focusnfe" && doc.sentEnvironment !== "producao") return;
  if (!(RELEASE_MODELS as readonly string[]).includes(doc.model) || !doc.branchId) return;
  if (!["authorized", "rejected", "denied"].includes(r.status)) return;
  const model = doc.model as ReleaseModel;
  const rel = await activeRelease(ctx.store, doc.companyId, doc.branchId, model);
  if (!rel) return;
  const authorized = r.status === "authorized";
  const firstResult = !rel.firstProdAt;
  const firstAuth = authorized && !rel.firstProdAuthorizedAt;
  if (!firstResult && !firstAuth) return;
  // primeira da UF: nenhuma outra liberação da UF e do modelo já registrou resultado (ou autorização)
  const others = (await listAll(unscoped(ctx.store), "fiscal_production_releases", { filters: [["eq", "uf", rel.uf], ["eq", "model", model]] })).filter((x) => x.id !== rel.id);
  const ufFirstResult = firstResult && !others.some((x) => x.firstProdAt);
  const ufFirstAuth = firstAuth && !others.some((x) => x.firstProdAuthorizedAt);
  const code = String(r.statusCode ?? "").slice(0, 20) || null;
  const patch: Record<string, any> = {};
  if (firstResult) Object.assign(patch, { firstProdAt: nowIso(), firstProdDocId: doc.id, firstProdStatus: r.status, firstProdCode: code });
  if (firstAuth) patch.firstProdAuthorizedAt = nowIso();
  await unscoped(ctx.store).update("fiscal_production_releases", rel.id, patch);
  if (!ufFirstResult && !ufFirstAuth) return;
  const label = RELEASE_MODEL_LABEL[model];
  const [company, branch] = await Promise.all([ctx.store.get("companies", doc.companyId), ctx.store.get("branches", doc.branchId)]);
  const who = `${company?.tradeName || company?.name || "empresa"}, filial ${branch?.name ?? "?"}`;
  const result = authorized ? "autorizada" : `${r.status === "denied" ? "denegada" : "rejeitada"}${code ? ` (código ${code})` : ""}`;
  const sent = await notify(ctx.store, {
    companyId: doc.companyId,
    branchId: doc.branchId,
    type: authorized ? "info" : "fiscal_rejected",
    priority: authorized ? "normal" : "high",
    title: `Primeira ${label} de produção em ${rel.uf}: ${result}`,
    body: `${who}. Nota nº ${doc.number ?? "?"}${authorized ? "" : ". Veja o motivo em Fiscal › Documentos, na empresa."}`,
    link: "/administracao/liberacao-fiscal",
    originType: "fiscal_production_release",
    originId: rel.id,
    occurrenceKey: `fiscal.production_first:${rel.uf}:${model}:${authorized ? "authorized" : "result"}`,
    informative: true,
    audience: { action: RELEASE_ACTION },
  }).catch(() => 0);
  await audit(ctx, {
    module: "fiscal", action: "production.first_result", entityType: "fiscal_production_release", entityId: rel.id, branchId: doc.branchId,
    summary: `Primeira ${label} de produção em ${rel.uf}: ${result} (nota nº ${doc.number ?? "?"}). ${sent > 0 ? `Administrador da plataforma avisado (${sent}).` : "Aviso NÃO entregue: nenhum administrador da plataforma recebeu — o resultado fica na tela Liberação da produção fiscal."}`,
    result: sent > 0 ? "success" : "failure",
  });
}
