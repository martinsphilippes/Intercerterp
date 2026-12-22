import { detId, isConflict } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { nowIso } from "@/lib/dates";
import { getFileStorage } from "@/lib/core/files";
import { onlyDigits } from "@/lib/core/text";
import type { FiscalModel, FiscalProvider, ProviderResult } from "../providers";
import { isValidAccessKey, randomCNF } from "./access-key";
import { CSTAT_DUPLICATE, CSTAT_NOT_FOUND, mapCStat } from "./cstat";
import { endpointFor, type SefazEnvironment, type SefazService } from "./endpoints";
import { resolveFiscalSecret } from "./secrets";
import { CertificateError, loadPfx, signXml, type SigningCredentials } from "./sign";
import { callService, cutElement, httpsTransport, parseXml, SoapTransportError, type SoapTransport } from "./soap";
import { nfeDateTime, UF_CODE } from "./uf";
import { NFCE_BLOCKED_UF } from "../production-release";
import { buildQrCode, digestValueOf, insertSupl, nfceQr } from "./qrcode";
import { buildDisableXml, buildEventXml, envEvento, EVENT_CANCEL, EVENT_CCE, procEvento, procInut } from "./xml-events";
import { buildNfeXml, NFE_NS, NfeXmlError, nfeText, type Emitter, type ResponsibleTech } from "./xml-nfe";

/**
 * Provedor "sefaz": NF-e (55) direto nos web services da SEFAZ da UF do emitente, sem provedor pago.
 * Recebe o MESMO payload da Focus (toProviderPayload) e devolve o mesmo contrato — service.ts não muda.
 *
 * Fase 1: NF-e — autorização (síncrona, com recibo quando a UF responder assim), consulta e status do serviço.
 * Fase 2: eventos da NF-e (cancelamento 110111 e carta de correção 110110) e inutilização de numeração; o DANFE é o
 * documento auxiliar do próprio ERP (dados do documento + chave + protocolo).
 * Fase 3: NFC-e (65) — QR Code (v2 com CSC do cofre ou v3, conforme a tabela da UF), infNFeSupl, autorização síncrona,
 * cancelamento, inutilização e contingência off-line (tpEmis 9): quando é CERTO que a SEFAZ não recebeu o pedido
 * (conexão não estabelecida, ou 108/109 serviço paralisado), a NFC-e é emitida off-line com nova chave e transmitida
 * depois, automaticamente, pela consulta do serviço fiscal (resultado "processando" + contingência, como na Focus).
 *
 * Fase 4: NFS-e — delegada ao provedor NFS-e Padrão Nacional (Sefin Nacional, DPS), com o mesmo A1 e cofre.
 *
 * Eventos e inutilização seguem a mesma regra de idempotência: o pedido assinado e o envio ficam gravados no estado
 * ANTES da transmissão; depois de um tempo esgotado, consulta-se a SEFAZ (eventos) ou reenvia-se o MESMO pedido
 * (inutilização — a SEFAZ responde 563 quando a faixa já foi inutilizada) — nunca dois eventos para o mesmo pedido.
 *
 * Idempotência: o XML assinado, a chave e o ambiente de cada referência ficam em `fiscal_sefaz_state` ANTES do envio.
 * Reenvio usa o mesmo XML (mesma chave): se a primeira tentativa chegou, a SEFAZ responde duplicidade (204/539) e o
 * provedor consulta pela chave — nunca há duas notas. Consultas usam o ambiente e a UF gravados no estado, não a
 * configuração atual da filial (trocar de ambiente ou de caminho não perde a nota).
 */

/**
 * Chave geral da produção: continua desligada. A produção só passa com a liberação POR FILIAL e POR MODELO feita pelo
 * administrador da plataforma (etapa 9, item 2.3 — `fiscal/production-release`). Sem liberação, a produção é recusada.
 */
export const SEFAZ_PRODUCTION_RELEASED = false;

/** NFS-e: o caminho SEFAZ direto emite pelo padrão nacional (Sefin Nacional), com o mesmo A1 e cofre — ver nfse-nacional. */
async function nfseNacional(store: Store, cfg: Doc, deps: SefazDeps): Promise<FiscalProvider> {
  const { NfseNacionalProvider } = await import("../nfse-nacional/provider");
  return new NfseNacionalProvider(store, cfg, { credentials: deps.credentials, now: deps.now });
}

export interface SefazDeps {
  transport?: SoapTransport;
  /** credenciais já abertas (testes); em uso real vêm do certificado da configuração + cofre/variável */
  credentials?: SigningCredentials;
  now?: () => Date;
}

type State = Doc & {
  ref: string;
  model: FiscalModel;
  environment: SefazEnvironment;
  uf: string;
  accessKey: string;
  status: string;
  data: Record<string, any>;
};

const stateId = (ref: string) => detId("sefazstate", ref);
const pathFor = (ref: string) => `sefaz:${ref}`;

export function respTecFromEnv(): ResponsibleTech | null {
  const cnpj = onlyDigits(process.env.INTERCERT_RESPTEC_CNPJ ?? "");
  if (cnpj.length !== 14) return null;
  return { cnpj, contact: process.env.INTERCERT_RESPTEC_CONTATO ?? "Intercert", email: process.env.INTERCERT_RESPTEC_EMAIL ?? "", phone: process.env.INTERCERT_RESPTEC_FONE ?? "" };
}

export class SefazProvider implements FiscalProvider {
  readonly id = "sefaz";
  readonly simulated = false;
  private readonly transport: SoapTransport;
  private cred: SigningCredentials | null;

  constructor(
    private readonly store: Store,
    private readonly cfg: Doc,
    private readonly deps: SefazDeps = {},
  ) {
    this.transport = deps.transport ?? httpsTransport;
    this.cred = deps.credentials ?? null;
  }

  get environment(): SefazEnvironment {
    return this.cfg.environment === "producao" ? "producao" : "homologacao";
  }

  // ───────────────────────────── credenciais e emitente

  /** Abre o certificado A1 da configuração com a senha do cofre (ou da variável indicada no envio do certificado). */
  async credentials(): Promise<SigningCredentials> {
    if (this.cred) return this.cred;
    const cert = this.cfg.certificate;
    if (!cert?.fileId) throw new CertificateError("Certificado A1 não carregado (Fiscal → Configurações → Certificado).");
    const meta = await this.store.get("files", cert.fileId);
    if (!meta || meta.companyId !== this.cfg.companyId) throw new CertificateError("Arquivo do certificado A1 não encontrado nesta empresa.");
    const password =
      (await resolveFiscalSecret(this.store, this.cfg.companyId, this.cfg.branchId ?? null, "cert_password")) ?? (cert.passwordRef && /^[A-Z][A-Z0-9_]{1,80}$/.test(cert.passwordRef) ? process.env[cert.passwordRef] : undefined);
    if (!password) throw new CertificateError("Senha do certificado A1 não configurada: grave-a cifrada em Fiscal → Configurações → Certificado.");
    const data = await getFileStorage().get(meta.bucket, meta.storageId);
    const cred = loadPfx(data, password);
    if (cred.validTo.getTime() < Date.now()) throw new CertificateError(`Certificado A1 vencido em ${cred.validTo.toISOString().slice(0, 10)}.`);
    this.cred = cred;
    return cred;
  }

  /** Emitente: filial da configuração; configuração da empresa → filial com o CNPJ do payload, senão a empresa. */
  async emitter(cnpjEmitente: string): Promise<{ emitter: Emitter; branchId: string | null }> {
    const company = await this.store.getOrThrow("companies", this.cfg.companyId);
    let branch: Doc | null = this.cfg.branchId ? await this.store.get("branches", this.cfg.branchId) : null;
    if (!branch) {
      const { listAll } = await import("@/lib/db");
      const matches = (await listAll(this.store, "branches", { filters: [["eq", "companyId", this.cfg.companyId]] })).filter((b) => onlyDigits(b.cnpj) === cnpjEmitente);
      if (matches.length === 1) branch = matches[0];
    }
    const a = { ...(company.address ?? {}), ...(branch?.address ?? {}) };
    return {
      branchId: branch?.id ?? null,
      emitter: {
        cnpj: cnpjEmitente,
        name: company.name,
        tradeName: company.tradeName ?? null,
        ie: branch?.ie ?? company.ie ?? "",
        im: branch?.im ?? company.im ?? null,
        cnae: company.cnae ?? null,
        crt: String(company.crt ?? (["simples", "mei"].includes(company.regime) ? (company.regime === "mei" ? "4" : "1") : "3")),
        address: {
          street: a.street,
          number: a.number,
          complement: a.complement,
          district: a.district,
          cityCode: branch?.cityCode ?? a.cityCode,
          cityName: branch?.cityName ?? a.cityName,
          uf: branch?.uf ?? a.uf ?? "",
          zip: a.zip,
          phone: company.phone ?? branch?.phone,
        },
      },
    };
  }

  // ───────────────────────────── estado por referência

  private async load(ref: string): Promise<State | null> {
    const d = await this.store.get("fiscal_sefaz_state", stateId(ref));
    if (!d || d.companyId !== this.cfg.companyId) return null;
    return compactState(this.store, d as State);
  }

  private async save(ref: string, patch: Record<string, any>): Promise<State> {
    const id = stateId(ref);
    const before = await this.store.get("fiscal_sefaz_state", id);
    if (before) return (await this.store.update("fiscal_sefaz_state", id, { ...patch, data: { ...(before.data ?? {}), ...(patch.data ?? {}) } })) as State;
    try {
      return (await this.store.create("fiscal_sefaz_state", { companyId: this.cfg.companyId, branchId: this.cfg.branchId ?? null, ref, ...patch }, id)) as unknown as State;
    } catch (e) {
      if (!isConflict(e)) throw e;
      return (await this.store.update("fiscal_sefaz_state", id, patch)) as State;
    }
  }

  private async call(st: { environment: SefazEnvironment; uf: string; model: FiscalModel; tpEmis?: number }, service: SefazService, body: string) {
    const ep = endpointFor(st.model === "nfce" ? "65" : "55", st.uf, st.environment, service, { svc: st.tpEmis === 6 || st.tpEmis === 7 });
    const cred = await this.credentials();
    return callService(this.transport, ep, body, { keyPem: cred.keyPem, certPem: cred.certPem });
  }

  private result(st: State, extra: Partial<ProviderResult> = {}): ProviderResult {
    const d = st.data ?? {};
    // NFC-e off-line ainda não efetivada: válida para o consumidor, "processando" até a SEFAZ autorizar
    const pendingOffline = Number(d.tpEmis) === 9 && !["authorized", "denied", "cancelled", "rejected"].includes(st.status);
    if (pendingOffline)
      extra = {
        status: "processing",
        contingency: true,
        message: `Emitida em contingência off-line em ${String(d.contingency?.at ?? "").slice(0, 16).replace("T", " ")}: transmissão automática à SEFAZ (prazo: 24 h).${d.xMotivo ? ` Última resposta: ${d.cStat ? `${d.cStat} — ` : ""}${d.xMotivo}` : ""}`,
        ...extra,
      };
    return {
      status: (d.result ?? "processing") as ProviderResult["status"],
      statusCode: d.cStat ?? undefined,
      message: d.xMotivo ? `${d.cStat ? `${d.cStat} — ` : ""}${d.xMotivo}` : undefined,
      accessKey: st.accessKey,
      number: d.number,
      series: d.series != null ? String(d.series) : undefined,
      protocol: d.protocol ?? undefined,
      xmlPath: d.procXml ? pathFor(st.ref) : undefined,
      qrCodeUrl: d.qrCode ?? undefined,
      raw: { cStat: d.cStat, xMotivo: d.xMotivo, authorizer: d.authorizer, environment: st.environment, nRec: d.nRec ?? undefined },
      ...extra,
    };
  }

  /** Aplica um protNFe (autorização, denegação ou rejeição do documento). */
  private async applyProt(st: State, protXml: string, prot: any, fromConsult = false): Promise<State> {
    const inf = prot?.infProt ?? {};
    const cStat = String(inf.cStat ?? "");
    if (CSTAT_DUPLICATE.has(cStat) && !fromConsult) return this.consult(st);
    const result = mapCStat(cStat);
    const data: Record<string, any> = { cStat, xMotivo: inf.xMotivo ?? null, result, protocol: inf.nProt ?? null, receivedAt: inf.dhRecbto ?? null };
    const nfe = st.data?.signedXml as string | null;
    // nfeProc montado uma vez (com o XML assinado ainda guardado); uma segunda resposta nunca o sobrescreve
    if ((result === "authorized" || result === "denied") && nfe) {
      // o nfeProc já contém o XML assinado: não guarda duas cópias
      data.signedXml = null;
      data.procXml = `<?xml version="1.0" encoding="UTF-8"?><nfeProc xmlns="${NFE_NS}" versao="4.00">${nfe}${protXml.replace(/^<(?:[\w-]+:)?protNFe/, "<protNFe").replace(/<\/(?:[\w-]+:)?protNFe>$/, "</protNFe>")}</nfeProc>`;
    }
    return this.save(st.ref, { status: result, data });
  }

  private consultRaw(st: State) {
    const tpAmb = st.environment === "producao" ? "1" : "2";
    return this.call(st, "NfeConsultaProtocolo", `<consSitNFe xmlns="${NFE_NS}" versao="4.00"><tpAmb>${tpAmb}</tpAmb><xServ>CONSULTAR</xServ><chNFe>${st.accessKey}</chNFe></consSitNFe>`);
  }

  /** NFeConsultaProtocolo4 pela chave gravada. */
  private async consult(st: State): Promise<State> {
    const { inner, parsed } = await this.consultRaw(st);
    const r = parsed?.retConsSitNFe ?? {};
    const cStat = String(r.cStat ?? "");
    if (r.protNFe) {
      const protXml = cutElement(inner, "protNFe") ?? "";
      const after = await this.applyProt(st, protXml, r.protNFe, true);
      // cancelada depois de autorizada (101/151/155 na consulta): o protocolo de autorização fica, o estado vira cancelado
      if (["101", "151", "155"].includes(cStat)) {
        const ev = eventsIn(inner).find((e) => e.type === EVENT_CANCEL && CSTAT_EVENT_REGISTERED.has(e.cStat));
        const cancel = ev ? { ...(st.data?.cancel ?? {}), protocol: ev.protocol, procXml: ev.xml, done: true } : { ...(st.data?.cancel ?? {}), done: true };
        return this.save(st.ref, { status: "cancelled", data: { cStat, xMotivo: r.xMotivo ?? null, result: "cancelled", cancel } });
      }
      return after;
    }
    if (CSTAT_NOT_FOUND.has(cStat)) return this.save(st.ref, { status: "not_found", data: { cStat, xMotivo: r.xMotivo ?? null, result: "not_found" } });
    const result = mapCStat(cStat);
    return this.save(st.ref, { status: result === "processing" ? st.status : result, data: { cStat, xMotivo: r.xMotivo ?? null, ...(result === "processing" || result === "error" ? {} : { result }) } });
  }

  /** NFeRetAutorizacao4 pelo recibo (UF que respondeu de forma assíncrona). */
  private async receipt(st: State): Promise<State> {
    const tpAmb = st.environment === "producao" ? "1" : "2";
    const { inner, parsed } = await this.call(st, "NfeRetAutorizacao", `<consReciNFe xmlns="${NFE_NS}" versao="4.00"><tpAmb>${tpAmb}</tpAmb><nRec>${st.data.nRec}</nRec></consReciNFe>`);
    const r = parsed?.retConsReciNFe ?? {};
    const cStat = String(r.cStat ?? "");
    if (r.protNFe) return this.applyProt(st, cutElement(inner, "protNFe") ?? "", Array.isArray(r.protNFe) ? r.protNFe[0] : r.protNFe);
    if (cStat === "105") return this.save(st.ref, { data: { cStat, xMotivo: r.xMotivo ?? null } });
    return this.save(st.ref, { status: mapCStat(cStat), data: { cStat, xMotivo: r.xMotivo ?? null, result: mapCStat(cStat) } });
  }

  /**
   * Regra por UF e liberação da produção (etapa 9, item 2.3): NFC-e em UF não atendida é recusada; produção só com a
   * liberação daquela filial e daquele modelo. Padrão fechado: qualquer dúvida recusa.
   */
  private async refusal(model: "nfe" | "nfce", cnpj: string, environment: SefazEnvironment): Promise<ProviderResult | null> {
    try {
      const digits = onlyDigits(cnpj);
      const { emitter, branchId } = await this.emitter(digits);
      const { emissionRefusal, resolveEmitterBranch } = await import("../production-release");
      const r = await emissionRefusal(this.store, {
        companyId: this.cfg.companyId,
        branchId: branchId ?? (await resolveEmitterBranch(this.store, this.cfg.companyId, digits)),
        model,
        uf: String(emitter.address.uf ?? "").toUpperCase(),
        cnpj: digits,
        environment,
        productionOpen: SEFAZ_PRODUCTION_RELEASED,
      });
      return r ? { status: "error", statusCode: r.code, message: r.message } : null;
    } catch {
      if (environment !== "producao") return null;
      return { status: "error", statusCode: "HOMOLOGACAO", message: "SEFAZ direto em produção: não foi possível conferir a liberação desta filial (depois da homologação real, por filial e modelo). Tente de novo." };
    }
  }

  // ───────────────────────────── contrato FiscalProvider

  async send(model: FiscalModel, ref: string, payload: Record<string, any>): Promise<ProviderResult> {
    if (model === "nfse") return (await nfseNacional(this.store, this.cfg, this.deps)).send(model, ref, payload);
    let st: State | null = null;
    try {
      st = await this.load(ref);
      if (st && ["authorized", "denied", "cancelled"].includes(st.status)) return this.result(st);
      // NFC-e off-line ainda não transmitida: efetiva o MESMO XML (mesma chave impressa no DANFCE). A nota já está com
      // o consumidor e a transmissão é obrigação (24 h): não depende de a liberação continuar em vigor.
      if (st && st.status === "contingency") return this.result(await this.effectuate(st));
      // regra por UF e liberação da produção: vale para o ambiente da configuração E para o ambiente em que a nota
      // foi preparada (o reenvio usa o XML e o ambiente gravados no estado, não a configuração atual)
      const m = model === "nfce" ? "nfce" : "nfe";
      const cnpjEmit = String(payload.cnpj_emitente ?? "");
      const refused = (await this.refusal(m, cnpjEmit, this.environment)) ?? (st && st.environment !== this.environment ? await this.refusal(m, cnpjEmit, st.environment) : null);
      if (refused) return refused;
      // já transmitida antes (tempo esgotado, erro, processamento): consulta antes de qualquer reenvio
      if (st && st.data?.sentAt && st.status !== "rejected") {
        st = st.data.nRec && st.status === "processing" ? await this.receipt(st) : await this.consult(st);
        if (["authorized", "denied", "cancelled"].includes(st.status)) return this.result(st);
        if (st.status === "processing") return this.result(st, { status: "processing" });
      }
      // XML novo só na primeira vez ou depois de rejeição (o documento foi corrigido); senão reenvia o mesmo.
      // NFC-e off-line rejeitada é corrigida mantendo a chave (tpEmis 9, mesmo cNF): a chave já está no DANFCE.
      if (!st || st.status === "rejected" || !st.data?.signedXml) {
        const offline = st && Number(st.data?.tpEmis) === 9 ? { cNF: st.data.cNF as string, contingency: st.data.contingency } : null;
        st = await this.prepare(ref, payload, model, offline);
      }
      try {
        st = await this.transmit(st);
      } catch (e) {
        if (model === "nfce" && Number(st.data?.tpEmis) !== 9 && e instanceof SoapTransportError && e.notDelivered) return this.result(await this.goOffline(st, payload, e.message));
        throw e;
      }
      if (model === "nfce" && Number(st.data?.tpEmis) !== 9 && CSTAT_NOT_PROCESSED.has(String(st.data?.cStat ?? ""))) return this.result(await this.goOffline(st, payload, `${st.data.cStat} — ${st.data.xMotivo ?? "serviço paralisado"}`));
      return this.result(st);
    } catch (e) {
      // NFC-e off-line: a falha de transmissão não invalida o documento já entregue ao consumidor
      const cur = st ? await this.load(ref).catch(() => null) : null;
      if (cur && Number(cur.data?.tpEmis) === 9 && !["authorized", "denied", "cancelled", "rejected"].includes(cur.status)) return this.result(cur);
      return this.failure(e);
    }
  }

  /**
   * Contingência off-line da NFC-e: só quando é certo que a SEFAZ não recebeu o pedido normal. Nova chave (tpEmis 9),
   * mesmo número; o XML normal nunca chegou, então não há duas notas com o mesmo número na SEFAZ.
   */
  private async goOffline(st: State, payload: Record<string, any>, reason: string): Promise<State> {
    const contingency = { at: this.now().toISOString(), reason: nfeText(`SEFAZ indisponivel para autorizacao da NFC-e: ${reason}`, 256) };
    const replaced = st.accessKey;
    await this.prepare(st.ref, payload, "nfce", { cNF: null, contingency });
    return this.save(st.ref, { status: "contingency", data: { result: "processing", replacedOnlineKey: replaced, offlineReason: reason.slice(0, 300), lastTryAt: nowIso() } });
  }

  /**
   * Contingência pedida na tela (a mercadoria vai sair): emite direto com tpEmis 9 e QR Code assinado. Só para nota sem
   * nenhum estado — com qualquer envio anterior, segue o caminho normal, que consulta antes de reenviar.
   */
  async issueOffline(ref: string, payload: Record<string, any>, reason: string): Promise<ProviderResult> {
    try {
      if (await this.load(ref)) return await this.send("nfce", ref, payload);
      const refused = await this.refusal("nfce", String(payload.cnpj_emitente ?? ""), this.environment);
      if (refused) return refused;
      const at = String(payload.data_emissao ?? this.now().toISOString());
      await this.prepare(ref, payload, "nfce", { cNF: null, contingency: { at, reason: nfeText(`Problema tecnico na emissao da NFC-e: ${reason}`, 256) } });
      return this.result(await this.save(ref, { status: "contingency", data: { result: "processing", offlineReason: reason.slice(0, 300) } }));
    } catch (e) {
      return this.failure(e);
    }
  }

  /** Transmite a NFC-e off-line (o mesmo XML); a cadência é a da consulta periódica do serviço fiscal. */
  private async effectuate(st: State): Promise<State> {
    await this.save(st.ref, { data: { lastTryAt: nowIso() } });
    try {
      return await this.transmit(st);
    } catch (e) {
      if (!(e instanceof SoapTransportError)) throw e;
      // sem resposta: se o pedido pode ter chegado, a próxima tentativa consulta pela chave antes de reenviar
      return this.save(st.ref, { status: e.notDelivered ? "contingency" : "sent", data: { xMotivo: e.message, result: "processing" } });
    }
  }

  private async prepare(ref: string, payload: Record<string, any>, model: FiscalModel = "nfe", offline: { cNF: string | null; contingency: { at: string; reason: string } } | null = null): Promise<State> {
    const cnpj = onlyDigits(String(payload.cnpj_emitente ?? ""));
    const { emitter } = await this.emitter(cnpj);
    const cred = await this.credentials();
    if (cred.cnpj && cred.cnpj.slice(0, 8) !== cnpj.slice(0, 8)) throw new CertificateError(`O certificado A1 (CNPJ ${cred.cnpj}) não pertence ao emitente (${cnpj}).`);
    const number = Number(payload.numero);
    const tpEmis = offline ? 9 : 1;
    const cNF = offline?.cNF ?? randomCNF(number);
    const built = buildNfeXml(payload, { model: model === "nfce" ? "nfce" : "nfe", environment: this.environment, emitter, cNF, tpEmis, contingency: offline?.contingency ?? null, respTec: respTecFromEnv() });
    let signedXml = signXml(built.xml, "infNFe", built.id, cred);
    const uf = emitter.address.uf;
    let qrCode: string | null = null;
    if (model === "nfce") {
      // QR Code versão 3 nos dois ambientes; versão 2 só em produção e só com a opção da filial (etapa 9, item 2.4)
      const urls = nfceQr(uf, this.environment, { v2: this.cfg.nfceQrV2 === true });
      const csc = urls.version === "200" ? await this.csc() : null;
      const destDoc = onlyDigits(String(payload.cnpj_destinatario ?? payload.cpf_destinatario ?? ""));
      qrCode = buildQrCode({
        accessKey: built.accessKey,
        environment: this.environment,
        version: urls.version,
        url: urls.qrUrl,
        tpEmis,
        dhEmi: built.dhEmi,
        vNF: String(payload.valor_total ?? 0),
        digestValue: digestValueOf(signedXml),
        csc,
        cscId: this.cfg.cscId ?? null,
        destType: payload.cnpj_destinatario ? "1" : payload.cpf_destinatario ? "2" : "",
        destDoc,
        keyPem: cred.keyPem,
      });
      signedXml = insertSupl(signedXml, qrCode, urls.urlChave);
    }
    const mod = model === "nfce" ? "65" : "55";
    return this.save(ref, {
      model: model === "nfce" ? "nfce" : "nfe",
      environment: this.environment,
      uf,
      accessKey: built.accessKey,
      status: offline ? "contingency" : "prepared",
      data: { signedXml, number, series: Number(payload.serie ?? 1), tpEmis, cNF, contingency: offline?.contingency ?? null, qrCode, dhEmi: built.dhEmi, authorizer: endpointFor(mod, uf, this.environment, "NfeAutorizacao").authorizer, cStat: null, xMotivo: null, result: "processing", sentAt: null, procXml: null, nRec: null },
    });
  }

  /** CSC da NFC-e: cofre fiscal (filial → empresa); senão a variável indicada na configuração. Nunca registrado. */
  private async csc(): Promise<string | null> {
    const sealed = await resolveFiscalSecret(this.store, this.cfg.companyId, this.cfg.branchId ?? null, "csc");
    if (sealed) return sealed;
    const ref = this.cfg.cscTokenRef;
    return ref && /^[A-Z][A-Z0-9_]{1,80}$/.test(ref) ? (process.env[ref] ?? null) : null;
  }

  private async transmit(st: State): Promise<State> {
    const idLote = String(Date.now()).slice(-15);
    const body = `<enviNFe xmlns="${NFE_NS}" versao="4.00"><idLote>${idLote}</idLote><indSinc>1</indSinc>${st.data.signedXml}</enviNFe>`;
    // grava a tentativa ANTES de enviar: um tempo esgotado depois disso leva à consulta, nunca a outra nota
    st = await this.save(st.ref, { status: "sent", data: { sentAt: nowIso(), attempts: Number(st.data.attempts ?? 0) + 1, idLote } });
    let resp: { inner: string; parsed: any };
    try {
      resp = await this.call(st, "NfeAutorizacao", body);
    } catch (e) {
      if (e instanceof SoapTransportError) {
        await this.save(st.ref, { data: { xMotivo: `${e.message} A nota será consultada pela chave antes de qualquer reenvio.`, cStat: null, result: "error" } });
      }
      throw e;
    }
    const r = resp.parsed?.retEnviNFe ?? {};
    const cStat = String(r.cStat ?? "");
    if (cStat === "104" && r.protNFe) return this.applyProt(st, cutElement(resp.inner, "protNFe") ?? "", r.protNFe);
    if (cStat === "103") {
      const nRec = String(r.infRec?.nRec ?? "");
      return this.save(st.ref, { status: "processing", data: { cStat, xMotivo: r.xMotivo ?? null, nRec, result: "processing" } });
    }
    if (CSTAT_DUPLICATE.has(cStat)) return this.consult(st);
    const result = mapCStat(cStat);
    return this.save(st.ref, { status: result === "error" ? "sent" : result, data: { cStat, xMotivo: r.xMotivo ?? null, result } });
  }

  async query(model: FiscalModel, ref: string): Promise<ProviderResult> {
    if (model === "nfse") return (await nfseNacional(this.store, this.cfg, this.deps)).query(model, ref);
    try {
      let st = await this.load(ref);
      if (!st) return { status: "error", statusCode: "404", httpStatus: 404, message: "Referência nunca transmitida pelo caminho SEFAZ direto." };
      // NFC-e off-line: a consulta periódica do serviço é quem efetiva a transmissão
      if (st.status === "contingency") return this.result(await this.effectuate(st));
      // autorizada/denegada/cancelada: resposta gravada; rejeitada: a SEFAZ não guarda XML rejeitado — nada a consultar,
      // e o próximo envio monta um XML novo com o documento corrigido
      if (["authorized", "denied", "cancelled", "rejected"].includes(st.status)) return this.result(st);
      if (!st.data?.sentAt) return { status: "error", statusCode: "404", httpStatus: 404, message: "Nota preparada, mas ainda não transmitida à SEFAZ." };
      st = st.data.nRec && st.status === "processing" ? await this.receipt(st) : await this.consult(st);
      if (st.status === "not_found") {
        // NFC-e off-line enviada sem resposta e ainda não registrada: volta a ser transmitida (o mesmo XML)
        if (Number(st.data?.tpEmis) === 9) return this.result(await this.save(ref, { status: "contingency" }));
        return { ...this.result(st), status: "error", statusCode: "404", httpStatus: 404, message: `${st.data.cStat} — ${st.data.xMotivo ?? "NF-e não consta na base da SEFAZ"}` };
      }
      return this.result(st);
    } catch (e) {
      const cur = await this.load(ref).catch(() => null);
      if (cur && Number(cur.data?.tpEmis) === 9 && !["authorized", "denied", "cancelled", "rejected"].includes(cur.status)) return this.result(cur);
      return this.failure(e);
    }
  }

  // ───────────────────────────── eventos (fase 2)

  /** NFeRecepcaoEvento4 com um evento assinado; devolve o retorno do evento (ou do lote, quando o lote é recusado). */
  private async sendEvent(st: State, signedEvento: string) {
    const idLote = String(Date.now()).slice(-15);
    const { inner, parsed } = await this.call(st, "RecepcaoEvento", envEvento(signedEvento, idLote));
    const r = parsed?.retEnvEvento ?? {};
    const ret = Array.isArray(r.retEvento) ? r.retEvento[0] : r.retEvento;
    if (String(r.cStat ?? "") !== "128" || !ret) return { cStat: String(r.cStat ?? ""), xMotivo: String(r.xMotivo ?? "Lote de evento recusado"), protocol: null as string | null, procXml: null as string | null };
    const inf = ret.infEvento ?? {};
    const cStat = String(inf.cStat ?? "");
    const registered = CSTAT_EVENT_REGISTERED.has(cStat);
    return { cStat, xMotivo: String(inf.xMotivo ?? ""), protocol: registered ? String(inf.nProt ?? "") || null : null, procXml: registered ? procEvento(signedEvento, cutElement(inner, "retEvento") ?? "") : null };
  }

  /** Eventos registrados na SEFAZ para a chave (consulta de situação). */
  private async sefazEvents(st: State) {
    const { inner } = await this.consultRaw(st);
    return eventsIn(inner);
  }

  async cancel(model: FiscalModel, ref: string, justification: string): Promise<ProviderResult> {
    if (model === "nfse") return (await nfseNacional(this.store, this.cfg, this.deps)).cancel(model, ref, justification);
    try {
      let st = await this.load(ref);
      if (!st) return { status: "error", statusCode: "404", httpStatus: 404, message: "Referência nunca transmitida pelo caminho SEFAZ direto." };
      if (st.status === "cancelled") return this.cancelResult(st);
      // pedido anterior sem retorno (tempo esgotado): consulta antes de pedir de novo
      if (st.data?.cancel?.sentAt && !st.data.cancel.done) {
        st = await this.consult(st);
        if (st.status === "cancelled") return this.cancelResult(st);
      }
      if (st.status !== "authorized" || !st.data?.protocol)
        return { status: "error", statusCode: "ESTADO", message: `Somente NF-e autorizada pode ser cancelada (situação gravada: ${st.status}). Consulte a nota antes de cancelar.` };
      const cred = await this.credentials();
      const { xml, id } = buildEventXml({ accessKey: st.accessKey, uf: st.uf, environment: st.environment, cnpj: st.accessKey.slice(6, 20), dhEvento: nfeDateTime(this.now(), st.uf), type: EVENT_CANCEL, sequence: 1, protocol: st.data.protocol, justification });
      const signed = signXml(xml, "infEvento", id, cred);
      st = await this.save(ref, { data: { cancel: { sentAt: nowIso(), done: false, attempts: Number(st.data.cancel?.attempts ?? 0) + 1 } } });
      const ev = await this.sendEvent(st, signed);
      if (ev.procXml) {
        st = await this.save(ref, { status: "cancelled", data: { result: "cancelled", cStat: ev.cStat, xMotivo: ev.xMotivo, cancel: { ...st.data.cancel, done: true, protocol: ev.protocol, procXml: ev.procXml } } });
        return this.cancelResult(st);
      }
      // evento já registrado (duplicidade) ou nota já cancelada na base: a consulta confirma e traz o protocolo
      if (CSTAT_EVENT_ALREADY.has(ev.cStat)) {
        st = await this.consult(st);
        if (st.status === "cancelled") return this.cancelResult(st);
      }
      if (CSTAT_UNAVAILABLE_EVENT.has(ev.cStat)) {
        await this.save(ref, { data: { cancel: { ...st.data.cancel, done: false } } });
        return { status: "error", statusCode: ev.cStat, message: `${ev.cStat} — ${ev.xMotivo}` };
      }
      await this.save(ref, { data: { cancel: { ...st.data.cancel, done: true, cStat: ev.cStat, xMotivo: ev.xMotivo } } });
      return { status: "rejected", statusCode: ev.cStat, message: `${ev.cStat} — ${ev.xMotivo}`, accessKey: st.accessKey, raw: { cStat: ev.cStat, xMotivo: ev.xMotivo } };
    } catch (e) {
      return this.failure(e);
    }
  }

  /** O protocolo do documento continua o da autorização (DANFE); o do cancelamento vai na mensagem e no evento. */
  private cancelResult(st: State): ProviderResult {
    const c = st.data?.cancel ?? {};
    return {
      status: "cancelled",
      statusCode: st.data?.cStat ?? undefined,
      message: `Cancelamento homologado${c.protocol ? ` — protocolo ${c.protocol}` : ""}.`,
      accessKey: st.accessKey,
      raw: { cStat: st.data?.cStat, xMotivo: st.data?.xMotivo, cancelProtocol: c.protocol ?? null, environment: st.environment },
    };
  }

  async correction(ref: string, text: string): Promise<ProviderResult & { sequence?: number }> {
    try {
      let st = await this.load(ref);
      if (!st) return { status: "error", statusCode: "404", httpStatus: 404, message: "Referência nunca transmitida pelo caminho SEFAZ direto." };
      if (st.model !== "nfe") return { status: "error", statusCode: "FASE", message: "Carta de correção aplica-se somente à NF-e." };
      if (st.status !== "authorized") return { status: "error", statusCode: "ESTADO", message: `Somente NF-e autorizada aceita carta de correção (situação gravada: ${st.status}).` };
      const wanted = nfeText(text, 1000);
      let seq = Number(st.data?.cceSeq ?? 0);
      const pending = st.data?.ccePending as { seq: number; text: string } | null | undefined;
      if (pending) {
        // envio anterior sem retorno: a SEFAZ diz se aquela sequência foi registrada
        const found = (await this.sefazEvents(st)).find((e) => e.type === EVENT_CCE && e.seq === pending.seq && CSTAT_EVENT_REGISTERED.has(e.cStat));
        if (found) {
          st = await this.registerCce(st, pending.seq, found.protocol, found.xml);
          if (pending.text === wanted) return this.cceResult(pending.seq, found.protocol, "135");
          seq = pending.seq;
        } else seq = pending.seq - 1;
      }
      for (let attempt = 0; attempt < 2; attempt++) {
        const next = seq + 1;
        if (next > 20) return { status: "rejected", statusCode: "LIMITE", message: "Limite de 20 cartas de correção por NF-e atingido." };
        const cred = await this.credentials();
        const { xml, id } = buildEventXml({ accessKey: st.accessKey, uf: st.uf, environment: st.environment, cnpj: st.accessKey.slice(6, 20), dhEvento: nfeDateTime(this.now(), st.uf), type: EVENT_CCE, sequence: next, correction: wanted });
        const signed = signXml(xml, "infEvento", id, cred);
        st = await this.save(ref, { data: { ccePending: { seq: next, text: wanted, sentAt: nowIso() } } });
        const ev = await this.sendEvent(st, signed);
        if (ev.procXml) {
          await this.registerCce(st, next, ev.protocol, ev.procXml);
          return this.cceResult(next, ev.protocol, ev.cStat, ev.xMotivo);
        }
        if (ev.cStat === "573") {
          // sequência já usada (registrada por outro caminho): alinha pela SEFAZ e tenta a seguinte uma vez
          const evs = (await this.sefazEvents(st)).filter((e) => e.type === EVENT_CCE && CSTAT_EVENT_REGISTERED.has(e.cStat));
          seq = Math.max(next, ...evs.map((e) => e.seq));
          st = await this.save(ref, { data: { cceSeq: seq, ccePending: null } });
          continue;
        }
        if (!CSTAT_UNAVAILABLE_EVENT.has(ev.cStat)) st = await this.save(ref, { data: { ccePending: null } });
        return { status: CSTAT_UNAVAILABLE_EVENT.has(ev.cStat) ? "error" : "rejected", statusCode: ev.cStat, message: `${ev.cStat} — ${ev.xMotivo}`, raw: { cStat: ev.cStat, xMotivo: ev.xMotivo } };
      }
      return { status: "rejected", statusCode: "573", message: "Sequência de carta de correção em conflito com a SEFAZ. Tente novamente." };
    } catch (e) {
      return this.failure(e);
    }
  }

  private async registerCce(st: State, seq: number, protocol: string | null, procXml: string) {
    const list = ((st.data?.cce ?? []) as Array<{ seq: number }>).filter((c) => c.seq !== seq);
    return this.save(st.ref, { data: { cceSeq: Math.max(seq, Number(st.data?.cceSeq ?? 0)), ccePending: null, cce: [...list, { seq, protocol, procXml }].sort((a, b) => a.seq - b.seq) } });
  }

  private cceResult(sequence: number, protocol: string | null, cStat: string, xMotivo?: string): ProviderResult & { sequence: number } {
    return { status: "authorized", sequence, protocol: protocol ?? undefined, statusCode: cStat, message: `CC-e nº ${sequence} registrada${xMotivo ? ` — ${xMotivo}` : ""}.` };
  }

  /** Inutilização de numeração (NFeInutilizacao4). Reenvio usa o MESMO pedido assinado: 563 = faixa já inutilizada. */
  async disable(input: { cnpj: string; series: string; from: number; to: number; justification: string; model: "nfe" | "nfce" }): Promise<ProviderResult> {
    const refused = await this.refusal(input.model, input.cnpj, this.environment);
    if (refused) return refused;
    try {
      const cnpj = onlyDigits(input.cnpj);
      const ref = `inut-${input.model}-${cnpj}-${this.environment}-${Number(input.series)}-${input.from}-${input.to}`;
      let st = await this.load(ref);
      if (st?.status === "unused") return this.disableResult(st);
      if (!st?.data?.signedXml || st.status === "rejected") {
        const { emitter } = await this.emitter(cnpj);
        const uf = emitter.address.uf;
        const cred = await this.credentials();
        if (cred.cnpj && cred.cnpj.slice(0, 8) !== cnpj.slice(0, 8)) throw new CertificateError(`O certificado A1 (CNPJ ${cred.cnpj}) não pertence ao emitente (${cnpj}).`);
        const { xml, id } = buildDisableXml({ uf, environment: this.environment, cnpj, year: nfeDateTime(this.now(), uf).slice(2, 4), model: input.model === "nfce" ? "65" : "55", series: Number(input.series), from: input.from, to: input.to, justification: input.justification });
        st = await this.save(ref, { model: input.model, environment: this.environment, uf, accessKey: null, status: "prepared", data: { signedXml: signXml(xml, "infInut", id, cred), sentAt: null, procXml: null, cStat: null, xMotivo: null, protocol: null } });
      }
      st = await this.save(ref, { status: "sent", data: { sentAt: nowIso(), attempts: Number(st!.data.attempts ?? 0) + 1 } });
      const { inner, parsed } = await this.call(st, "NfeInutilizacao", st.data.signedXml);
      const inf = parsed?.retInutNFe?.infInut ?? {};
      const cStat = String(inf.cStat ?? "");
      if (cStat === "102") {
        st = await this.save(ref, { status: "unused", data: { cStat, xMotivo: inf.xMotivo ?? null, protocol: inf.nProt ?? null, procXml: procInut(st.data.signedXml, cutElement(inner, "retInutNFe") ?? ""), signedXml: null } });
        return this.disableResult(st);
      }
      if (cStat === "563") {
        // mesma faixa já inutilizada (pedido anterior homologado cujo retorno se perdeu)
        st = await this.save(ref, { status: "unused", data: { cStat, xMotivo: `${inf.xMotivo ?? "Faixa já inutilizada"} — protocolo do pedido original na consulta da SEFAZ.`, protocol: null } });
        return this.disableResult(st);
      }
      const result = mapCStat(cStat, "disable");
      st = await this.save(ref, { status: result === "error" ? "sent" : "rejected", data: { cStat, xMotivo: inf.xMotivo ?? null } });
      return { status: result === "error" ? "error" : "rejected", statusCode: cStat, message: `${cStat} — ${inf.xMotivo ?? ""}` };
    } catch (e) {
      return this.failure(e);
    }
  }

  private disableResult(st: State): ProviderResult {
    return { status: "unused", statusCode: st.data?.cStat ?? undefined, protocol: st.data?.protocol ?? undefined, message: `${st.data?.cStat ?? ""} — ${st.data?.xMotivo ?? "Inutilização homologada"}`, raw: { cStat: st.data?.cStat, environment: st.environment } };
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  /** XML autorizado (nfeProc) guardado no estado; o service copia para o armazenamento de arquivos do ERP. */
  async download(path: string): Promise<Buffer> {
    if (path.startsWith("nfsen:")) return (await nfseNacional(this.store, this.cfg, this.deps)).download(path);
    if (!path.startsWith("sefaz:")) throw new Error("Arquivo fiscal desconhecido para o caminho SEFAZ direto.");
    const d = await this.store.get("fiscal_sefaz_state", stateId(path.slice(6)));
    const st = d && d.companyId === this.cfg.companyId ? (d as State) : null;
    if (st?.data?.procXml) return Buffer.from(st.data.procXml, "utf8");
    if (st?.data?.xmlFileId) {
      const meta = await this.store.get("files", st.data.xmlFileId);
      if (meta) return getFileStorage().get(meta.bucket, meta.storageId);
    }
    throw new Error("XML autorizado ainda não disponível para esta referência.");
  }

  fileUrl(): string {
    return "";
  }

  async test(cnpj?: string): Promise<{ ok: boolean; message: string; httpStatus?: number; detail?: { provider: string; environment: string; uf: string; nfe: string | null; nfce: string | null } | null }> {
    try {
      const { emitter } = await this.emitter(onlyDigits(cnpj ?? ""));
      const uf = emitter.address.uf;
      if (!UF_CODE[uf]) return { ok: false, message: "UF do emitente não preenchida (Fiscal → Configurações → Emitente)." };
      const cred = await this.credentials();
      const tpAmb = this.environment === "producao" ? "1" : "2";
      const { parsed } = await this.call({ environment: this.environment, uf, model: "nfe" }, "NfeStatusServico", `<consStatServ xmlns="${NFE_NS}" versao="4.00"><tpAmb>${tpAmb}</tpAmb><cUF>${UF_CODE[uf]}</cUF><xServ>STATUS</xServ></consStatServ>`);
      const r = parsed?.retConsStatServ ?? {};
      let ok = String(r.cStat) === "107";
      const detail = { provider: "sefaz", environment: this.environment as string, uf, nfe: r.cStat != null ? String(r.cStat) : null, nfce: null as string | null, nfceQrOk: null as boolean | null };
      // NFC-e habilitada: o autorizador da NFC-e pode ser outro (ex.: SP tem endereços próprios)
      let nfceNote = "";
      if (this.cfg.nfceEnabled) {
        const q = (await this.call({ environment: this.environment, uf, model: "nfce" }, "NfeStatusServico", `<consStatServ xmlns="${NFE_NS}" versao="4.00"><tpAmb>${tpAmb}</tpAmb><cUF>${UF_CODE[uf]}</cUF><xServ>STATUS</xServ></consStatServ>`)).parsed?.retConsStatServ ?? {};
        ok = ok && String(q.cStat) === "107";
        detail.nfce = q.cStat != null ? String(q.cStat) : null;
        const v = nfceQr(uf, this.environment, { v2: this.cfg.nfceQrV2 === true }).version;
        const cscOk = v === "300" || Boolean((await this.csc()) && this.cfg.cscId);
        if (!cscOk) ok = false;
        detail.nfceQrOk = cscOk;
        nfceNote = ` NFC-e ${endpointFor("65", uf, this.environment, "NfeStatusServico").authorizer}: ${q.cStat} — ${q.xMotivo ?? "sem resposta"}; QR Code v${v[0]}${v === "200" ? (cscOk ? " com CSC" : " — CSC ou ID do CSC não configurado") : ""}.`;
      }
      const days = Math.floor((cred.validTo.getTime() - Date.now()) / 86400000);
      const certNote = days <= 30 ? ` Atenção: o certificado A1 vence em ${days} dia(s).` : "";
      let prodNote = "";
      if (this.environment === "producao" && !SEFAZ_PRODUCTION_RELEASED) {
        const { activeRelease } = await import("../production-release");
        const { branchId } = await this.emitter(onlyDigits(cnpj ?? ""));
        const models = this.cfg.nfceEnabled ? (["nfe", "nfce"] as const) : (["nfe"] as const);
        const parts: string[] = [];
        for (const m of models) parts.push(`${m === "nfe" ? "NF-e" : "NFC-e"} ${(await activeRelease(this.store, this.cfg.companyId, branchId, m)) ? "liberada" : "ainda não liberada (a liberação é do administrador da plataforma, por filial e modelo)"}`);
        prodNote = ` Emissão em produção: ${parts.join("; ")}.`;
      }
      // UF sem NFC-e pelo SEFAZ direto: só avisa — o resultado do teste (e a NF-e) não muda por isso
      if (this.cfg.nfceEnabled && NFCE_BLOCKED_UF[uf]) nfceNote += ` ${NFCE_BLOCKED_UF[uf]}`;
      return { ok, detail, message: `SEFAZ ${endpointFor("55", uf, this.environment, "NfeStatusServico").authorizer} (${this.environment}): ${r.cStat} — ${r.xMotivo ?? "sem resposta"}.${nfceNote}${certNote}${prodNote}` };
    } catch (e) {
      return { ok: false, message: this.failure(e).message ?? "Falha no teste." };
    }
  }

  /** Erros locais viram resultado do contrato sem vazar senha, chave privada ou XML. */
  private failure(e: unknown): ProviderResult {
    if (e instanceof NfeXmlError) return { status: "rejected", statusCode: "XML", message: `Dados incompletos para a NF-e: ${e.message}` };
    if (e instanceof CertificateError) return { status: "error", statusCode: "CERT", message: e.message };
    if (e instanceof SoapTransportError) return { status: "error", statusCode: e.timeout ? "TIMEOUT" : "SEFAZ", message: e.message };
    const msg = e instanceof Error ? e.message : String(e);
    return { status: "error", statusCode: "SEFAZ", message: `Falha no caminho SEFAZ direto: ${msg.slice(0, 300)}` };
  }
}

const CSTAT_EVENT_REGISTERED = new Set(["135", "136", "155"]);
/** 573 duplicidade de evento; 218/420 NF-e já cancelada na base: confirmar pela consulta */
const CSTAT_EVENT_ALREADY = new Set(["573", "218", "420"]);
const CSTAT_UNAVAILABLE_EVENT = new Set(["108", "109", "999"]);
/** serviço paralisado: o lote não foi processado (contingência off-line da NFC-e é segura) */
const CSTAT_NOT_PROCESSED = new Set(["108", "109"]);

/** Eventos (procEventoNFe) devolvidos pela consulta de situação, com o XML original de cada um. */
export function eventsIn(inner: string): Array<{ type: string; seq: number; cStat: string; protocol: string | null; xml: string }> {
  const out: Array<{ type: string; seq: number; cStat: string; protocol: string | null; xml: string }> = [];
  for (const m of inner.matchAll(/<(?:[\w-]+:)?procEventoNFe[\s>][\s\S]*?<\/(?:[\w-]+:)?procEventoNFe>/g)) {
    const p = parseXml(m[0])?.procEventoNFe ?? {};
    const ev = p.evento?.infEvento ?? {};
    const ret = p.retEvento?.infEvento ?? {};
    out.push({ type: String(ev.tpEvento ?? ""), seq: Number(ev.nSeqEvento ?? 0), cStat: String(ret.cStat ?? ""), protocol: ret.nProt ? String(ret.nProt) : null, xml: `<?xml version="1.0" encoding="UTF-8"?>${m[0].replace(/^<(?:[\w-]+:)?procEventoNFe/, "<procEventoNFe").replace(/<\/(?:[\w-]+:)?procEventoNFe>$/, "</procEventoNFe>")}` });
  }
  return out;
}

/**
 * Elimina a cópia dupla do XML: quando o documento fiscal já guardou o nfeProc em `files` (xmlFileId), o estado do
 * provedor deixa de guardar `procXml` e passa a apontar para o arquivo. Roda sempre que o provedor lê o estado da nota
 * (consulta, cancelamento, CC-e) e pode ser chamada em lote por `compactSefazStates`.
 */
async function compactState(store: Store, st: State): Promise<State> {
  if (!st.data?.procXml || !["authorized", "denied", "cancelled"].includes(st.status)) return st;
  const { listAll } = await import("@/lib/db");
  const doc = (await listAll(store, "fiscal_documents", { filters: [["eq", "ref", st.ref], ["eq", "companyId", st.companyId]] }, 1))[0];
  if (!doc?.xmlFileId || !(await store.get("files", doc.xmlFileId))) return st;
  return (await store.update("fiscal_sefaz_state", st.id, { data: { ...st.data, procXml: null, xmlFileId: doc.xmlFileId } })) as unknown as State;
}

/** Compactação em lote (rotina ou manutenção manual): devolve quantos estados deixaram de guardar a cópia do XML. */
export async function compactSefazStates(store: Store, companyId: string, limit = 500): Promise<number> {
  const { listAll } = await import("@/lib/db");
  const states = await listAll(store, "fiscal_sefaz_state", { filters: [["eq", "companyId", companyId], ["eq", "status", ["authorized", "denied", "cancelled"]]] }, limit);
  let n = 0;
  for (const st of states) if (st.data?.procXml && !(await compactState(store, st as State)).data?.procXml) n++;
  return n;
}

/** Conferência rápida usada pelos testes e pela auditoria: chave gravada válida. */
export function stateKeyValid(st: { accessKey?: string }) {
  return Boolean(st.accessKey && isValidAccessKey(st.accessKey));
}
