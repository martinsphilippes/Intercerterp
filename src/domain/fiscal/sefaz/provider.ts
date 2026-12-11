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
import { callService, cutElement, httpsTransport, SoapTransportError, type SoapTransport } from "./soap";
import { UF_CODE } from "./uf";
import { buildNfeXml, NFE_NS, NfeXmlError, type Emitter, type ResponsibleTech } from "./xml-nfe";

/**
 * Provedor "sefaz": NF-e (55) direto nos web services da SEFAZ da UF do emitente, sem provedor pago.
 * Recebe o MESMO payload da Focus (toProviderPayload) e devolve o mesmo contrato — service.ts não muda.
 *
 * Fase 1 (esta): NF-e — autorização (síncrona, com recibo quando a UF responder assim), consulta e status do serviço.
 * Fases seguintes: eventos (cancelamento, CC-e), inutilização e DANFE (2); NFC-e (3). Até lá esses métodos respondem
 * "não disponível" sem tocar a SEFAZ.
 *
 * Idempotência: o XML assinado, a chave e o ambiente de cada referência ficam em `fiscal_sefaz_state` ANTES do envio.
 * Reenvio usa o mesmo XML (mesma chave): se a primeira tentativa chegou, a SEFAZ responde duplicidade (204/539) e o
 * provedor consulta pela chave — nunca há duas notas. Consultas usam o ambiente e a UF gravados no estado, não a
 * configuração atual da filial (trocar de ambiente ou de caminho não perde a nota).
 */

/** Produção liberada só depois da homologação real (fase 5). Até lá, o provedor recusa o ambiente de produção. */
export const SEFAZ_PRODUCTION_RELEASED = false;

const PHASE_MSG: Record<string, string> = {
  nfce: "NFC-e pelo caminho SEFAZ direto entra na fase 3. Use Focus NFe ou Simulação para NFC-e nesta filial até lá.",
  nfse: "NFS-e não é emitida pelo provedor SEFAZ direto: use o provedor NFS-e Padrão Nacional (fase 4), Focus NFe ou Simulação.",
  event: "Cancelamento, carta de correção e inutilização pelo caminho SEFAZ direto entram na fase 2.",
};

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
    return d as State;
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
    return {
      status: (d.result ?? "processing") as ProviderResult["status"],
      statusCode: d.cStat ?? undefined,
      message: d.xMotivo ? `${d.cStat ? `${d.cStat} — ` : ""}${d.xMotivo}` : undefined,
      accessKey: st.accessKey,
      number: d.number,
      series: d.series != null ? String(d.series) : undefined,
      protocol: d.protocol ?? undefined,
      xmlPath: d.procXml ? pathFor(st.ref) : undefined,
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

  /** NFeConsultaProtocolo4 pela chave gravada. */
  private async consult(st: State): Promise<State> {
    const tpAmb = st.environment === "producao" ? "1" : "2";
    const { inner, parsed } = await this.call(st, "NfeConsultaProtocolo", `<consSitNFe xmlns="${NFE_NS}" versao="4.00"><tpAmb>${tpAmb}</tpAmb><xServ>CONSULTAR</xServ><chNFe>${st.accessKey}</chNFe></consSitNFe>`);
    const r = parsed?.retConsSitNFe ?? {};
    const cStat = String(r.cStat ?? "");
    if (r.protNFe) {
      const protXml = cutElement(inner, "protNFe") ?? "";
      const after = await this.applyProt(st, protXml, r.protNFe, true);
      // cancelada depois de autorizada (101/151/155 na consulta): o protocolo de autorização fica, o estado vira cancelado
      if (["101", "151", "155"].includes(cStat)) return this.save(st.ref, { status: "cancelled", data: { cStat, xMotivo: r.xMotivo ?? null, result: "cancelled" } });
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

  // ───────────────────────────── contrato FiscalProvider

  async send(model: FiscalModel, ref: string, payload: Record<string, any>): Promise<ProviderResult> {
    if (model !== "nfe") return { status: "error", statusCode: "FASE", message: PHASE_MSG[model] };
    if (this.environment === "producao" && !SEFAZ_PRODUCTION_RELEASED)
      return { status: "error", statusCode: "HOMOLOGACAO", message: "SEFAZ direto em produção só depois da homologação real aprovada. Use o ambiente de homologação nesta filial." };
    try {
      let st = await this.load(ref);
      if (st && ["authorized", "denied", "cancelled"].includes(st.status)) return this.result(st);
      // já transmitida antes (tempo esgotado, erro, processamento): consulta antes de qualquer reenvio
      if (st && st.data?.sentAt && st.status !== "rejected") {
        st = st.data.nRec && st.status === "processing" ? await this.receipt(st) : await this.consult(st);
        if (["authorized", "denied", "cancelled"].includes(st.status)) return this.result(st);
        if (st.status === "processing") return this.result(st, { status: "processing" });
      }
      // XML novo só na primeira vez ou depois de rejeição (o documento foi corrigido); senão reenvia o mesmo
      if (!st || st.status === "rejected" || !st.data?.signedXml) st = await this.prepare(ref, payload);
      return this.result(await this.transmit(st));
    } catch (e) {
      return this.failure(e);
    }
  }

  private async prepare(ref: string, payload: Record<string, any>): Promise<State> {
    const cnpj = onlyDigits(String(payload.cnpj_emitente ?? ""));
    const { emitter } = await this.emitter(cnpj);
    const cred = await this.credentials();
    if (cred.cnpj && cred.cnpj.slice(0, 8) !== cnpj.slice(0, 8)) throw new CertificateError(`O certificado A1 (CNPJ ${cred.cnpj}) não pertence ao emitente (${cnpj}).`);
    const number = Number(payload.numero);
    const built = buildNfeXml(payload, { model: "nfe", environment: this.environment, emitter, cNF: randomCNF(number), respTec: respTecFromEnv() });
    const signedXml = signXml(built.xml, "infNFe", built.id, cred);
    const uf = emitter.address.uf;
    return this.save(ref, {
      model: "nfe",
      environment: this.environment,
      uf,
      accessKey: built.accessKey,
      status: "prepared",
      data: { signedXml, number, series: Number(payload.serie ?? 1), tpEmis: 1, dhEmi: built.dhEmi, authorizer: endpointFor("55", uf, this.environment, "NfeAutorizacao").authorizer, cStat: null, xMotivo: null, result: "processing", sentAt: null, procXml: null },
    });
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
    if (model !== "nfe") return { status: "error", statusCode: "FASE", message: PHASE_MSG[model] };
    try {
      let st = await this.load(ref);
      if (!st) return { status: "error", statusCode: "404", httpStatus: 404, message: "Referência nunca transmitida pelo caminho SEFAZ direto." };
      // autorizada/denegada/cancelada: resposta gravada; rejeitada: a SEFAZ não guarda XML rejeitado — nada a consultar,
      // e o próximo envio monta um XML novo com o documento corrigido
      if (["authorized", "denied", "cancelled", "rejected"].includes(st.status)) return this.result(st);
      if (!st.data?.sentAt) return { status: "error", statusCode: "404", httpStatus: 404, message: "Nota preparada, mas ainda não transmitida à SEFAZ." };
      st = st.data.nRec && st.status === "processing" ? await this.receipt(st) : await this.consult(st);
      if (st.status === "not_found") return { ...this.result(st), status: "error", statusCode: "404", httpStatus: 404, message: `${st.data.cStat} — ${st.data.xMotivo ?? "NF-e não consta na base da SEFAZ"}` };
      return this.result(st);
    } catch (e) {
      return this.failure(e);
    }
  }

  async cancel(): Promise<ProviderResult> {
    return { status: "error", statusCode: "FASE", message: PHASE_MSG.event };
  }

  async correction(): Promise<ProviderResult & { sequence?: number }> {
    return { status: "error", statusCode: "FASE", message: PHASE_MSG.event };
  }

  async disable(): Promise<ProviderResult> {
    return { status: "error", statusCode: "FASE", message: PHASE_MSG.event };
  }

  /** XML autorizado (nfeProc) guardado no estado; o service copia para o armazenamento de arquivos do ERP. */
  async download(path: string): Promise<Buffer> {
    if (!path.startsWith("sefaz:")) throw new Error("Arquivo fiscal desconhecido para o caminho SEFAZ direto.");
    const st = await this.load(path.slice(6));
    if (!st?.data?.procXml) throw new Error("XML autorizado ainda não disponível para esta referência.");
    return Buffer.from(st.data.procXml, "utf8");
  }

  fileUrl(): string {
    return "";
  }

  async test(cnpj?: string): Promise<{ ok: boolean; message: string; httpStatus?: number }> {
    try {
      const { emitter } = await this.emitter(onlyDigits(cnpj ?? ""));
      const uf = emitter.address.uf;
      if (!UF_CODE[uf]) return { ok: false, message: "UF do emitente não preenchida (Fiscal → Configurações → Emitente)." };
      const cred = await this.credentials();
      const tpAmb = this.environment === "producao" ? "1" : "2";
      const { parsed } = await this.call({ environment: this.environment, uf, model: "nfe" }, "NfeStatusServico", `<consStatServ xmlns="${NFE_NS}" versao="4.00"><tpAmb>${tpAmb}</tpAmb><cUF>${UF_CODE[uf]}</cUF><xServ>STATUS</xServ></consStatServ>`);
      const r = parsed?.retConsStatServ ?? {};
      const ok = String(r.cStat) === "107";
      const days = Math.floor((cred.validTo.getTime() - Date.now()) / 86400000);
      const certNote = days <= 30 ? ` Atenção: o certificado A1 vence em ${days} dia(s).` : "";
      const prodNote = this.environment === "producao" && !SEFAZ_PRODUCTION_RELEASED ? " Emissão em produção ainda bloqueada até a homologação real." : "";
      return { ok, message: `SEFAZ ${endpointFor("55", uf, this.environment, "NfeStatusServico").authorizer} (${this.environment}): ${r.cStat} — ${r.xMotivo ?? "sem resposta"}.${certNote}${prodNote}` };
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

/** Conferência rápida usada pelos testes e pela auditoria: chave gravada válida. */
export function stateKeyValid(st: { accessKey?: string }) {
  return Boolean(st.accessKey && isValidAccessKey(st.accessKey));
}
