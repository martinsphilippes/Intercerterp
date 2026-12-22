import { detId, isConflict, listAll } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { nowIso } from "@/lib/dates";
import { getFileStorage } from "@/lib/core/files";
import { onlyDigits } from "@/lib/core/text";
import type { FiscalModel, FiscalProvider, ProviderResult } from "../providers";
import { CertificateError, signXml, type SigningCredentials } from "../sefaz/sign";
import { nfeDateTime } from "../sefaz/uf";
import { buildCancelXml, buildDpsXml, dpsId, DpsError, EVENT_CANCEL_NFSE, gunzipB64, gzipB64, NFSE_NS, nfseSummary, type DpsInput } from "./dps";
import { apiMessages, baseUrl, effectiveUrl, httpsRestTransport, RestTransportError, type NfseEnvironment, type RestTransport } from "./rest";

/**
 * Provedor "nfse_nacional": NFS-e Padrão Nacional direto na Sefin Nacional (emissor público da Receita), sem provedor
 * pago. Também atende o modelo NFS-e do provedor "sefaz" (delegação), para a filial que emite NF-e e NFS-e sem custo.
 *
 * Fluxo (API síncrona): a DPS é montada a partir do documento fiscal do ERP (o mesmo que gera o payload da Focus),
 * assinada no `infDPS` com o A1 da empresa, compactada (GZip + Base64) e enviada em `POST /nfse`; a resposta 201 traz
 * a chave de 50 dígitos e o XML da NFS-e. Cancelamento: evento e101101 em `POST /nfse/{chave}/eventos`.
 *
 * Idempotência: a DPS assinada e o seu Id (município + CNPJ + série + número) ficam gravados ANTES do envio. Qualquer
 * nova tentativa consulta `GET /dps/{id}` primeiro: se a NFS-e já foi gerada, recupera a chave e o XML — nunca duas
 * notas para a mesma DPS (a própria Sefin recusa o mesmo Id com E0014). Cancelamento idem: consulta o evento antes de
 * reenviar o pedido.
 *
 * Nada de senha, chave privada ou XML em mensagens, eventos ou log; o XML fica só no estado (e depois no arquivo).
 */

/** Produção liberada só depois da homologação real (fase 5). */
export const NFSE_NACIONAL_PRODUCTION_RELEASED = false;

export interface NfseNacionalDeps {
  transport?: RestTransport;
  credentials?: SigningCredentials;
  now?: () => Date;
}

type State = Doc & { ref: string; environment: NfseEnvironment; dpsId: string; accessKey: string | null; status: string; data: Record<string, any> };

const TABLE = "fiscal_nfsen_state";
const stateId = (ref: string) => detId("nfsenstate", ref);
export const NFSEN_PATH_PREFIX = "nfsen:";
const TIMEOUT = 30000;

export class NfseNacionalProvider implements FiscalProvider {
  readonly id = "nfse_nacional";
  readonly simulated = false;
  private readonly transport: RestTransport;
  private cred: SigningCredentials | null;
  private convenios = new Map<string, boolean | null>();

  constructor(
    private readonly store: Store,
    private readonly cfg: Doc,
    private readonly deps: NfseNacionalDeps = {},
  ) {
    this.transport = deps.transport ?? httpsRestTransport;
    this.cred = deps.credentials ?? null;
  }

  get environment(): NfseEnvironment {
    return this.cfg.environment === "producao" ? "producao" : "homologacao";
  }

  /** Mesmo certificado A1 e cofre do caminho SEFAZ direto. */
  private async credentials(): Promise<SigningCredentials> {
    if (this.cred) return this.cred;
    const { SefazProvider } = await import("../sefaz/provider");
    this.cred = await new SefazProvider(this.store, this.cfg).credentials();
    return this.cred;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  // ───────────────────────────── estado

  private async load(ref: string): Promise<State | null> {
    const d = await this.store.get(TABLE, stateId(ref));
    if (!d || d.companyId !== this.cfg.companyId) return null;
    return compactState(this.store, d as State);
  }

  private async save(ref: string, patch: Record<string, any>): Promise<State> {
    const id = stateId(ref);
    const before = await this.store.get(TABLE, id);
    if (before) return (await this.store.update(TABLE, id, { ...patch, data: { ...(before.data ?? {}), ...(patch.data ?? {}) } })) as State;
    try {
      return (await this.store.create(TABLE, { companyId: this.cfg.companyId, branchId: this.cfg.branchId ?? null, ref, ...patch }, id)) as unknown as State;
    } catch (e) {
      if (!isConflict(e)) throw e;
      return (await this.store.update(TABLE, id, patch)) as State;
    }
  }

  private async call(env: NfseEnvironment, method: "GET" | "POST", path: string, body?: unknown, api: "sefin" | "parametrizacao" = "sefin") {
    const cred = await this.credentials();
    const res = await this.transport.request(method, effectiveUrl(baseUrl(api, env) + path), body, { keyPem: cred.keyPem, certPem: cred.certPem }, TIMEOUT);
    if (res.status === 403) throw new RestTransportError("O Sistema Nacional NFS-e recusou o certificado (HTTP 403): confira se o A1 é ICP-Brasil, está válido e pertence ao CNPJ do prestador.");
    if (res.status >= 500) throw new RestTransportError(`Sistema Nacional NFS-e indisponível (HTTP ${res.status}).`);
    return res;
  }

  private result(st: State, extra: Partial<ProviderResult> = {}): ProviderResult {
    const d = st.data ?? {};
    return {
      status: (d.result ?? "processing") as ProviderResult["status"],
      statusCode: d.code ?? undefined,
      message: d.message ?? undefined,
      accessKey: st.accessKey ?? undefined,
      number: d.number ?? undefined,
      series: d.series != null ? String(d.series) : undefined,
      xmlPath: d.nfseXml || d.xmlFileId ? NFSEN_PATH_PREFIX + st.ref : undefined,
      raw: { environment: st.environment, dpsId: st.dpsId, code: d.code ?? undefined },
      ...extra,
    };
  }

  // ───────────────────────────── emissão

  async send(model: FiscalModel, ref: string, _payload: Record<string, any>): Promise<ProviderResult> {
    if (model !== "nfse") return { status: "error", statusCode: "MODELO", message: "NF-e e NFC-e não são emitidas pelo provedor NFS-e Padrão Nacional: use SEFAZ direto, Focus NFe ou Simulação." };
    let st: State | null = null;
    try {
      st = await this.load(ref);
      if (st && ["authorized", "cancelled"].includes(st.status)) return this.result(st);
      if (!st && this.environment === "producao" && !NFSE_NACIONAL_PRODUCTION_RELEASED)
        return { status: "error", statusCode: "HOMOLOGACAO", message: "NFS-e nacional direta em produção só depois da homologação real aprovada. Use o ambiente de homologação (produção restrita) nesta filial." };
      // já enviada (tempo esgotado, erro, falha na resposta): consulta pela DPS antes de qualquer reenvio
      if (st?.data?.sentAt && st.status !== "rejected") {
        st = await this.reconcile(st);
        if (st.status === "authorized") return this.result(st);
        // gerada, mas o XML ainda não veio na consulta: nunca reenviar
        if (st.status === "sent") return this.result(st, { status: "processing" });
      }
      // DPS nova na primeira vez ou depois de rejeição (o documento foi corrigido); senão reenvia a MESMA DPS assinada
      if (!st || st.status === "rejected" || !st.data?.signedDps) st = await this.prepare(ref);
      return this.result(await this.transmit(st));
    } catch (e) {
      return this.failure(e);
    }
  }

  /** Monta a DPS a partir do documento fiscal do ERP, assina e grava (antes de qualquer envio). */
  private async prepare(ref: string): Promise<State> {
    const doc = (await listAll(this.store, "fiscal_documents", { filters: [["eq", "ref", ref], ["eq", "companyId", this.cfg.companyId]] }, 1))[0];
    if (!doc || doc.model !== "nfse") throw new DpsError("Documento de NFS-e não encontrado para a referência.");
    const s = doc.service ?? {};
    if ((s.standard ?? this.cfg.nfseStandard) === "municipal")
      throw new DpsError("NFS-e do padrão municipal não é emitida sem provedor: se o município aderiu ao padrão nacional, ajuste o padrão da NFS-e para 'nacional' nas configurações fiscais e corrija a nota; senão, use a Focus NFe.");
    const company = await this.store.getOrThrow("companies", doc.companyId);
    const branch = doc.branchId ? await this.store.get("branches", doc.branchId) : null;
    const address = { ...(company.address ?? {}), ...(branch?.address ?? {}) };
    const cityCode = onlyDigits(branch?.cityCode ?? address.cityCode ?? "");
    const uf = branch?.uf ?? address.uf ?? "SP";
    const cnpj = onlyDigits(branch?.cnpj ?? company.cnpj);
    const opSimpNac: 1 | 2 | 3 = company.regime === "mei" ? 2 : company.regime === "simples" ? 3 : 1;
    const tribISSQN = ([1, 2, 3, 4].includes(Number(s.issExigibility)) ? Number(s.issExigibility) : 1) as 1 | 2 | 3 | 4;
    const placeCityCode = onlyDigits(s.serviceCityCode ?? cityCode);
    const env = this.environment;
    // alíquota: regras E0600/E0617–E0640 dependem da situação do convênio do município de incidência
    let issRateBps: number | null = null;
    if (opSimpNac !== 2 && tribISSQN === 1) {
      const active = await this.convenioActive(env, placeCityCode);
      if (opSimpNac === 1) issRateBps = active === false ? s.issRateBps : null;
      else issRateBps = s.issWithheld ? s.issRateBps : null;
    }
    const w = s.withhold ?? {};
    const fedTaxes = (s.pis ?? 0) + (s.cofins ?? 0) + (s.inss ?? 0) + (s.ir ?? 0) + (s.csll ?? 0);
    const gross = Math.max(0, (s.amount ?? 0) - (s.unconditionalDiscount ?? 0));
    const issued = new Date(this.now().getTime() - 60000); // dhEmi nunca posterior ao processamento na Sefin (E0008)
    const series = String(doc.rpsSeries ?? this.cfg.nfseSeries ?? "1");
    const number = Number(doc.rpsNumber);
    const r = doc.recipient ?? {};
    const input: DpsInput = {
      environment: env,
      issuedAt: nfeDateTime(issued, uf),
      competence: String(s.competence ?? doc.competenceDate ?? "").slice(0, 10),
      series,
      number,
      cityCode,
      provider: { doc: cnpj, im: branch?.im ?? company.im ?? null, opSimpNac, regApTribSN: opSimpNac === 3 ? 1 : null, regEspTrib: 0 },
      taker: onlyDigits(r.doc).length >= 11 ? { doc: r.doc, name: r.name, im: r.im, email: r.email, phone: r.phone, address: r.address ?? null } : null,
      service: { placeCityCode, nationalCode: s.nationalCode || onlyDigits(s.serviceListItem ?? "").padEnd(6, "0"), municipalCode: s.municipalCode, description: s.description, nbs: s.ibsCbs ? s.nbs : null },
      ...(s.ibsCbs ? { ibsCbs: { cst: s.ibsCbs.cst, cClassTrib: s.ibsCbs.cClassTrib ?? "", indOp: s.indOp ?? "", finalConsumer: onlyDigits(r.doc).length === 11 } } : {}),
      values: {
        amount: s.amount ?? 0,
        unconditionalDiscount: s.unconditionalDiscount ?? 0,
        deductions: s.deductions ?? 0,
        tribISSQN,
        issWithheld: Boolean(s.issWithheld),
        issRateBps,
        federal: { inss: w.inss ? s.inss : 0, ir: w.ir ? s.ir : 0, csll: w.csll ? s.csll : 0 },
        approxTaxes: opSimpNac === 2 ? null : { federal: Math.min(fedTaxes, gross), state: 0, municipal: Math.min(s.iss ?? 0, gross) },
      },
    };
    const { xml, id } = buildDpsXml(input);
    const cred = await this.credentials();
    if (cred.cnpj && cred.cnpj !== cnpj && cred.cnpj.slice(0, 8) !== cnpj.slice(0, 8)) throw new CertificateError(`O certificado A1 pertence ao CNPJ ${cred.cnpj}, diferente do prestador ${cnpj}.`);
    const signed = signXml(xml, "infDPS", id, cred, NFSE_NS);
    return this.save(ref, {
      model: "nfse",
      environment: env,
      dpsId: id,
      accessKey: null,
      status: "prepared",
      data: { signedDps: signed, series, dpsNumber: number, uf, prestDoc: cnpj, result: "processing", code: null, message: null, sentAt: null, preparedAt: nowIso() },
    });
  }

  /** Envia a DPS gravada. `sentAt` é gravado antes do envio: a próxima tentativa sempre consulta primeiro. */
  private async transmit(st: State): Promise<State> {
    st = await this.save(st.ref, { status: "sent", data: { sentAt: nowIso(), attempts: Number(st.data?.attempts ?? 0) + 1 } });
    let res;
    try {
      res = await this.call(st.environment, "POST", "/nfse", { dpsXmlGZipB64: gzipB64(st.data.signedDps) });
    } catch (e) {
      // não chegou (conexão nem estabelecida): a DPS pode ser reenviada sem consulta
      if (e instanceof RestTransportError && e.notDelivered) await this.save(st.ref, { status: "prepared", data: { sentAt: null } });
      throw e;
    }
    if (res.status === 201 || res.status === 200) return this.applyNfse(st, res.json?.nfseXmlGZipB64, res.json?.chaveAcesso, res.json?.alertas);
    const msgs = apiMessages(res.json);
    // E0014: DPS com o mesmo Id já gerou NFS-e (envio anterior chegou) → recupera pela consulta
    if (msgs.some((m) => m.code === "E0014")) return this.reconcile(st, true);
    if (res.status === 400 || res.status === 422) {
      const code = msgs[0]?.code || String(res.status);
      return this.save(st.ref, { status: "rejected", data: { result: "rejected", code, message: msgs.length ? msgs.map((m) => `${m.code} — ${m.text}`).join(" | ").slice(0, 900) : `Rejeitada (HTTP ${res.status}).` } });
    }
    return this.save(st.ref, { status: "error", data: { result: "error", code: String(res.status), message: `Resposta inesperada do Sistema Nacional NFS-e (HTTP ${res.status}).` } });
  }

  /** Grava a NFS-e gerada (XML descompactado), número e chave. */
  private async applyNfse(st: State, xmlB64: string | undefined, key: string | undefined, alerts?: unknown): Promise<State> {
    const xml = xmlB64 ? gunzipB64(xmlB64) : null;
    const sum = xml ? nfseSummary(xml) : { number: null, cStat: null, dhProc: null, accessKey: null };
    const accessKey = (key && /^\d{50}$/.test(key) ? key : sum.accessKey) ?? null;
    if (!accessKey) throw new RestTransportError("Resposta da NFS-e sem chave de acesso.");
    const alertText = apiMessages({ erros: alerts })
      .map((a) => `${a.code} — ${a.text}`)
      .join(" | ");
    return this.save(st.ref, {
      status: "authorized",
      accessKey,
      data: {
        result: "authorized",
        code: sum.cStat ?? "100",
        message: `NFS-e gerada pelo Sistema Nacional${sum.number ? ` nº ${sum.number}` : ""}.${alertText ? ` Alertas: ${alertText}`.slice(0, 600) : ""}`,
        number: sum.number,
        nfseXml: xml ? `<?xml version="1.0" encoding="UTF-8"?>${xml.replace(/^<\?xml[^>]*\?>/, "")}` : null,
        dhProc: sum.dhProc,
        authorizedAt: nowIso(),
      },
    });
  }

  /** Consulta pela DPS: gerada → baixa a NFS-e pela chave; 404 → não gerada (pode reenviar a mesma DPS). */
  private async reconcile(st: State, mustExist = false): Promise<State> {
    const res = await this.call(st.environment, "GET", `/dps/${st.dpsId}`);
    if (res.status === 200 && res.json?.chaveAcesso) {
      const key = String(res.json.chaveAcesso);
      const n = await this.call(st.environment, "GET", `/nfse/${key}`);
      if (n.status === 200) return this.applyNfse(st, n.json?.nfseXmlGZipB64, key);
      return this.save(st.ref, { status: "sent", accessKey: key, data: { result: "processing", code: String(n.status), message: "NFS-e gerada; XML ainda indisponível na consulta — nova consulta automática." } });
    }
    if (res.status === 404) {
      if (mustExist) return this.save(st.ref, { status: "sent", data: { result: "processing", code: "E0014", message: "DPS já recebida pelo Sistema Nacional; NFS-e ainda não localizada na consulta — nova consulta automática." } });
      return this.save(st.ref, { status: "not_found", data: { result: "error", code: "404", message: "DPS não consta no Sistema Nacional NFS-e (não gerada)." } });
    }
    const msgs = apiMessages(res.json);
    throw new RestTransportError(`Consulta da DPS falhou (HTTP ${res.status})${msgs.length ? `: ${msgs[0].code} — ${msgs[0].text}` : ""}.`);
  }

  async query(model: FiscalModel, ref: string): Promise<ProviderResult> {
    if (model !== "nfse") return { status: "error", statusCode: "MODELO", message: "Referência não é NFS-e." };
    try {
      let st = await this.load(ref);
      if (!st) return { status: "error", statusCode: "404", httpStatus: 404, message: "Referência nunca transmitida ao Sistema Nacional NFS-e." };
      if (["authorized", "cancelled", "rejected"].includes(st.status)) return this.result(st);
      if (!st.data?.sentAt) return { status: "error", statusCode: "404", httpStatus: 404, message: "DPS preparada, mas ainda não transmitida." };
      st = await this.reconcile(st);
      if (st.status === "not_found") return { ...this.result(st), status: "error", statusCode: "404", httpStatus: 404 };
      return this.result(st);
    } catch (e) {
      return this.failure(e);
    }
  }

  // ───────────────────────────── cancelamento (evento e101101)

  async cancel(model: FiscalModel, ref: string, justification: string): Promise<ProviderResult> {
    if (model !== "nfse") return { status: "error", statusCode: "MODELO", message: "Referência não é NFS-e." };
    try {
      let st = await this.load(ref);
      if (!st) return { status: "error", statusCode: "404", httpStatus: 404, message: "Referência nunca transmitida ao Sistema Nacional NFS-e." };
      if (st.status === "cancelled") return this.cancelResult(st);
      if (st.status !== "authorized" || !st.accessKey) return { status: "error", statusCode: "SITUACAO", message: "Só a NFS-e gerada pode ser cancelada." };
      const key = st.accessKey;
      // pedido anterior sem resposta: consulta o evento antes de reenviar
      if (st.data?.cancel?.sentAt) {
        const found = await this.findCancelEvent(st);
        if (found) return this.cancelResult(found);
      }
      if (!st.data?.cancel?.signedXml) {
        const cred = await this.credentials();
        const company = await this.store.getOrThrow("companies", this.cfg.companyId);
        const author = onlyDigits(st.data?.prestDoc ?? company.cnpj);
        const { xml, id } = buildCancelXml({ environment: st.environment, accessKey: key, authorDoc: author, at: nfeDateTime(new Date(this.now().getTime() - 60000), st.data?.uf ?? "SP"), justification });
        st = await this.save(ref, { data: { cancel: { signedXml: signXml(xml, "infPedReg", id, cred, NFSE_NS), sentAt: null, justification: justification.slice(0, 255) } } });
      }
      st = await this.save(ref, { data: { cancel: { ...st.data.cancel, sentAt: nowIso() } } });
      const res = await this.call(st.environment, "POST", `/nfse/${key}/eventos`, { pedidoRegistroEventoXmlGZipB64: gzipB64(st.data.cancel.signedXml) });
      if (res.status === 201 || res.status === 200) return this.cancelResult(await this.registerCancel(st, res.json?.eventoXmlGZipB64));
      const msgs = apiMessages(res.json);
      // evento já registrado (pedido anterior chegou): confirma pela consulta
      const already = await this.findCancelEvent(st);
      if (already) return this.cancelResult(already);
      // pedido recusado: descarta o pedido assinado (a próxima tentativa monta outro, com a nova justificativa)
      await this.save(ref, { data: { cancel: { signedXml: null, sentAt: null, lastError: msgs[0]?.code ?? String(res.status) } } });
      return { ...this.result(st), status: "error", statusCode: msgs[0]?.code ?? String(res.status), message: `Cancelamento recusado pelo Sistema Nacional NFS-e: ${msgs.map((m) => `${m.code} — ${m.text}`).join(" | ") || `HTTP ${res.status}`}`.slice(0, 900) };
    } catch (e) {
      return this.failure(e);
    }
  }

  private async findCancelEvent(st: State): Promise<State | null> {
    const res = await this.call(st.environment, "GET", `/nfse/${st.accessKey}/eventos/${EVENT_CANCEL_NFSE}/1`);
    if (res.status === 200 && res.json?.eventoXmlGZipB64) return this.registerCancel(st, res.json.eventoXmlGZipB64);
    return null;
  }

  private async registerCancel(st: State, eventB64: string | undefined): Promise<State> {
    const xml = eventB64 ? gunzipB64(eventB64) : null;
    return this.save(st.ref, {
      status: "cancelled",
      data: { result: "cancelled", code: EVENT_CANCEL_NFSE, message: "Cancelamento da NFS-e registrado no Sistema Nacional.", cancel: { ...(st.data.cancel ?? {}), eventXml: xml, at: nowIso() } },
    });
  }

  private cancelResult(st: State): ProviderResult {
    return { ...this.result(st), status: "cancelled", message: "Cancelamento da NFS-e registrado no Sistema Nacional (evento 101101)." };
  }

  async correction(): Promise<ProviderResult & { sequence?: number }> {
    return { status: "error", statusCode: "NAO_SE_APLICA", message: "A NFS-e não admite carta de correção: cancele e emita outra nota (ou substitua)." };
  }

  async disable(): Promise<ProviderResult> {
    return { status: "error", statusCode: "NAO_SE_APLICA", message: "Inutilização de numeração não se aplica à NFS-e nacional (a DPS não gerada não precisa ser inutilizada)." };
  }

  /** XML da NFS-e guardado no estado; o service copia para os arquivos do ERP e o estado passa a apontar para lá. */
  async download(path: string): Promise<Buffer> {
    if (!path.startsWith(NFSEN_PATH_PREFIX)) throw new Error("Arquivo fiscal desconhecido para a NFS-e nacional.");
    const d = await this.store.get(TABLE, stateId(path.slice(NFSEN_PATH_PREFIX.length)));
    const st = d && d.companyId === this.cfg.companyId ? (d as State) : null;
    if (st?.data?.nfseXml) return Buffer.from(st.data.nfseXml, "utf8");
    if (st?.data?.xmlFileId) {
      const meta = await this.store.get("files", st.data.xmlFileId);
      if (meta) return getFileStorage().get(meta.bucket, meta.storageId);
    }
    throw new Error("XML da NFS-e ainda não disponível para esta referência.");
  }

  fileUrl(): string {
    return "";
  }

  // ───────────────────────────── convênio municipal e teste

  /** Convênio do município com o Sistema Nacional (ADN — parametrização). null = não foi possível consultar. */
  async convenioActive(env: NfseEnvironment, cityCode: string): Promise<boolean | null> {
    const key = `${env}:${cityCode}`;
    if (this.convenios.has(key)) return this.convenios.get(key)!;
    let active: boolean | null = null;
    try {
      const res = await this.call(env, "GET", `/${cityCode}/convenio`, undefined, "parametrizacao");
      const p = res.json?.parametrosConvenio;
      if (res.status === 200 && p) active = p.aderenteAmbienteNacional === 1 || p.aderenteEmissorNacional === 1;
      else if (res.status === 404) active = false;
    } catch {
      active = null;
    }
    this.convenios.set(key, active);
    return active;
  }

  async test(cnpj?: string): Promise<{ ok: boolean; message: string; httpStatus?: number }> {
    try {
      const company = await this.store.getOrThrow("companies", this.cfg.companyId);
      const branch = this.cfg.branchId ? await this.store.get("branches", this.cfg.branchId) : null;
      const cityCode = onlyDigits(branch?.cityCode ?? company.address?.cityCode ?? "");
      if (cityCode.length !== 7) return { ok: false, message: "Código IBGE do município do prestador não preenchido (Fiscal → Configurações → Emitente)." };
      const cred = await this.credentials();
      const env = this.environment;
      const conv = await this.call(env, "GET", `/${cityCode}/convenio`, undefined, "parametrizacao");
      const p = conv.json?.parametrosConvenio ?? {};
      const adherent = conv.status === 200 && (p.aderenteAmbienteNacional === 1 || p.aderenteEmissorNacional === 1);
      // Sefin: consulta de uma DPS inexistente prova o TLS mútuo com o certificado (404/400 = conexão aceita)
      const probe = await this.call(env, "GET", `/dps/${dpsId(cityCode, onlyDigits(cnpj || branch?.cnpj || company.cnpj), "0", 1)}`);
      const sefinOk = [200, 400, 404].includes(probe.status);
      const days = Math.floor((cred.validTo.getTime() - Date.now()) / 86400000);
      const certNote = days <= 30 ? ` Atenção: o certificado A1 vence em ${days} dia(s).` : "";
      const prodNote = env === "producao" && !NFSE_NACIONAL_PRODUCTION_RELEASED ? " Emissão em produção ainda bloqueada até a homologação real." : "";
      const convNote =
        conv.status === 200
          ? `município ${cityCode} ${adherent ? "conveniado ao Sistema Nacional" : "SEM adesão ao Sistema Nacional"}${p.aderenteEmissorNacional === 1 ? " (usa o emissor nacional)" : ""}`
          : `convênio do município ${cityCode} não localizado (HTTP ${conv.status})`;
      return { ok: adherent && sefinOk, message: `NFS-e Padrão Nacional (${env === "producao" ? "produção" : "produção restrita"}): ${convNote}; Sefin Nacional ${sefinOk ? "respondeu com o certificado" : `HTTP ${probe.status}`}.${certNote}${prodNote}` };
    } catch (e) {
      return { ok: false, message: this.failure(e).message ?? "Falha no teste." };
    }
  }

  private failure(e: unknown): ProviderResult {
    if (e instanceof DpsError) return { status: "rejected", statusCode: "DPS", message: `Dados incompletos para a NFS-e nacional: ${e.message}` };
    if (e instanceof CertificateError) return { status: "error", statusCode: "CERT", message: e.message };
    if (e instanceof RestTransportError) return { status: "error", statusCode: e.timeout ? "TIMEOUT" : "NFSE", message: e.message };
    const msg = e instanceof Error ? e.message : String(e);
    return { status: "error", statusCode: "NFSE", message: `Falha na NFS-e nacional: ${msg.slice(0, 300)}` };
  }
}

/** Depois que o documento fiscal guardou o XML em `files`, o estado deixa de guardar a cópia (como no SEFAZ direto). */
async function compactState(store: Store, st: State): Promise<State> {
  if (!st.data?.nfseXml || !["authorized", "cancelled"].includes(st.status)) return st;
  const doc = (await listAll(store, "fiscal_documents", { filters: [["eq", "ref", st.ref], ["eq", "companyId", st.companyId]] }, 1))[0];
  if (!doc?.xmlFileId || !(await store.get("files", doc.xmlFileId))) return st;
  return (await store.update(TABLE, st.id, { data: { ...st.data, nfseXml: null, xmlFileId: doc.xmlFileId } })) as unknown as State;
}
