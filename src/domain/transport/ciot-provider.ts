import { SoapTransportError, httpsTransport, type SoapTransport, type TlsIdentity } from "@/domain/fiscal/sefaz/soap";
import { onlyDigits } from "@/lib/core/text";
import endpoints from "./data/ciot-endpoints.json";
import { allText, CIOT_OK, firstText, isCiotCode, isCiotWithDv, normalizeCiotPlate, normalizeRntrc } from "./ciot-rules";

/**
 * Provedores do CIOT.
 *
 *  - **ANTT direto**: serviço PEF da ANTT (REST/JSON, POST, TLS 1.2 com autenticação mútua pelo certificado ICP-Brasil
 *    da empresa — o mesmo A1 do cofre fiscal). Endereços em `data/ciot-endpoints.json` (fonte e data no arquivo).
 *    Produção bloqueada até a homologação real (fase 7) e a aprovação prévia exigida pela ANTT.
 *  - **IPEF**: instituição de pagamento eletrônico de frete contratada. Cada IPEF tem a própria API; quando a empresa
 *    escolher uma, o adaptador implementa este mesmo contrato (`CiotProvider`). Nenhuma IPEF está ligada ainda.
 *  - **Simulação**: nada sai do ERP; o CIOT simulado começa com 9999 e nunca vale fora do sistema.
 *
 * Nada de dados bancários, chave Pix ou CPF em log: as mensagens de erro só repetem código e texto da ANTT.
 */

export const CIOT_PRODUCTION_RELEASED = false;
export const CIOT_ENDPOINTS_SOURCE = { source: endpoints._source, date: endpoints._date, note: endpoints._note };

export type CiotEnvironment = "homologacao" | "producao";
export type CiotService =
  | "ConsultarSituacaoTransportador"
  | "ConsultarFrotaTransportador"
  | "DeclaracaoOperacaoTransporte"
  | "CancelamentoOperacaoTransporte"
  | "RetificacaoOperacaoTransporte"
  | "EncerramentoOperacaoTransporte"
  | "ConsultarCIOTGerado";

export function ciotEndpoint(env: CiotEnvironment, service: CiotService): string {
  if (!endpoints.services.includes(service)) throw new Error(`Serviço do CIOT desconhecido: ${service}`);
  return `${env === "producao" ? endpoints.producao : endpoints.homologacao}${service}`;
}

/** Em testes (fora de produção) `ANTT_BASE_URL` troca a origem por um servidor falso. Nunca configurável pela tela. */
export function effectiveCiotUrl(url: string): string {
  const base = process.env.NODE_ENV !== "production" ? process.env.ANTT_BASE_URL : undefined;
  if (!base) return url;
  return base.replace(/\/$/, "") + new URL(url).pathname;
}

export interface CarrierStatus {
  ok: boolean;
  code: string | null;
  message: string;
  name: string | null;
  active: boolean;
  kind: "TAC" | "ETC" | "CTC" | null;
  equiparado: boolean;
  protocol: string | null;
}
export interface FleetStatus {
  ok: boolean;
  code: string | null;
  message: string;
  vehicles: Array<{ plate: string; belongs: boolean }>;
}
export interface CiotDeclareResult {
  /** declared: CIOT recebido; rejected: recusado (pode corrigir e reenviar); unknown: sem resposta conclusiva → consultar */
  status: "declared" | "rejected" | "unknown";
  code: string | null;
  message: string;
  /** CIOT (12 dígitos) e código verificador (4) */
  ciot: string | null;
  verifier: string | null;
  protocol: string | null;
  /** aviso da ANTT ao transportador: deve ser mostrado e impresso */
  notice: string | null;
}
export interface CiotEventResult {
  status: "done" | "rejected" | "unknown";
  code: string | null;
  message: string;
  protocol: string | null;
  at: string | null;
}

export interface CiotProvider {
  readonly id: "antt" | "simulated";
  readonly simulated: boolean;
  carrier(q: { interestedDoc: string; carrierDoc: string; rntrc: string }): Promise<CarrierStatus>;
  fleet(q: { interestedDoc: string; carrierDoc: string; rntrc: string; plates: string[] }): Promise<FleetStatus>;
  declare(body: Record<string, unknown>): Promise<CiotDeclareResult>;
  /** ConsultarCIOTGerado: recupera o CIOT quando a declaração ficou sem resposta */
  consult(operationId: string, year: number): Promise<CiotDeclareResult>;
  cancel(body: Record<string, unknown>): Promise<CiotEventResult>;
  rectify(body: Record<string, unknown>): Promise<CiotEventResult>;
  close(body: Record<string, unknown>): Promise<CiotEventResult>;
}

const bool = (v: unknown) => v === true || v === 1 || String(v).toLowerCase() === "true" || v === "1";
const msg = (j: any) => allText(j?.Mensagem) || "Sem mensagem da ANTT.";

export class AnttCiotProvider implements CiotProvider {
  readonly id = "antt" as const;
  readonly simulated = false;
  constructor(
    readonly environment: CiotEnvironment,
    private readonly identity: () => Promise<TlsIdentity>,
    private readonly transport: SoapTransport = httpsTransport,
    private readonly timeoutMs = 30000,
  ) {
    if (environment === "producao" && !CIOT_PRODUCTION_RELEASED) throw new Error("CIOT em produção ainda não liberado: falta a homologação real e a aprovação da ANTT (docs/validacao.md).");
  }

  /** POST JSON. Lança SoapTransportError (com `notDelivered`) quando não há resposta legível. */
  private async call(service: CiotService, body: unknown): Promise<any> {
    const res = await this.transport.post(effectiveCiotUrl(ciotEndpoint(this.environment, service)), JSON.stringify(body), "application/json; charset=utf-8", await this.identity(), this.timeoutMs);
    if (res.status === 401 || res.status === 403)
      throw new SoapTransportError(`A ANTT recusou o certificado (HTTP ${res.status}): confira se o A1 é ICP-Brasil, está válido, é do CNPJ da empresa e já foi cadastrado na ANTT.`, false, true);
    if (res.status === 404) throw new SoapTransportError(`Serviço ${service} não encontrado na ANTT (HTTP 404): confirme com a ANTT o endereço (host e contexto).`, false, true);
    let json: any;
    try {
      json = JSON.parse(res.text);
    } catch {
      throw new SoapTransportError(`Resposta da ANTT sem JSON legível (HTTP ${res.status}).`, false, false);
    }
    if (!json || typeof json !== "object") throw new SoapTransportError(`Resposta da ANTT vazia (HTTP ${res.status}).`, false, false);
    // erro do servidor ou do gateway (5xx) ou resposta sem código: o pedido pode ter chegado — tratar como "sem resposta"
    if (res.status >= 500 || firstText(json.Codigo) == null) throw new SoapTransportError(`A ANTT não confirmou o pedido (HTTP ${res.status}${firstText(json.Codigo) == null ? ", sem código de retorno" : ""}).`, false, false);
    return json;
  }

  async carrier(q: { interestedDoc: string; carrierDoc: string; rntrc: string }): Promise<CarrierStatus> {
    const j = await this.call("ConsultarSituacaoTransportador", { CpfCnpjInteressado: onlyDigits(q.interestedDoc), CpfCnpjTransportador: onlyDigits(q.carrierDoc), RNTRCTransportador: normalizeRntrc(q.rntrc) });
    const code = firstText(j.Codigo);
    const kind = String(j.TipoTransportador ?? "").toUpperCase();
    return {
      ok: CIOT_OK.includes(code ?? ""),
      code,
      message: msg(j),
      name: firstText(j.NomeRazaoSocialTransportador),
      active: bool(j.RNTRCAtivo),
      kind: kind === "TAC" || kind === "ETC" || kind === "CTC" ? kind : null,
      equiparado: bool(j.EquiparadoTAC),
      protocol: firstText(j.Protocolo),
    };
  }

  async fleet(q: { interestedDoc: string; carrierDoc: string; rntrc: string; plates: string[] }): Promise<FleetStatus> {
    const j = await this.call("ConsultarFrotaTransportador", {
      CpfCnpjInteressado: onlyDigits(q.interestedDoc),
      CpfCnpjTransportador: onlyDigits(q.carrierDoc),
      RNTRCTransportador: normalizeRntrc(q.rntrc),
      Placas: q.plates.map(normalizeCiotPlate),
    });
    const code = firstText(j.Codigo);
    const list: any[] = Array.isArray(j.Frota) ? j.Frota : [];
    return { ok: CIOT_OK.includes(code ?? ""), code, message: msg(j), vehicles: list.map((v) => ({ plate: normalizeCiotPlate(String(v?.PlacaVeiculo ?? "")), belongs: bool(v?.SituacaoVeiculoFrotaTransportador) })) };
  }

  private declared(j: any, fallbackId: string | null): CiotDeclareResult {
    const code = firstText(j.Codigo);
    const raw = onlyDigits(firstText(j.CodigoIdentificacaoOperacao) ?? firstText(j.IdOperacaoTransporte) ?? "");
    const ciot = raw.length === 16 ? raw.slice(0, 12) : raw.length === 12 ? raw : fallbackId;
    const verifier = onlyDigits(firstText(j.CodigoVerificador) ?? "") || (raw.length === 16 ? raw.slice(12) : "");
    if (CIOT_OK.includes(code ?? "") && isCiotCode(ciot) && /^\d{4}$/.test(verifier))
      return { status: "declared", code, message: msg(j), ciot, verifier, protocol: firstText(j.Protocolo), notice: firstText(j.AvisoTransportador) };
    if (CIOT_OK.includes(code ?? "")) return { status: "unknown", code, message: "A ANTT confirmou sem devolver o CIOT completo: consulte a situação.", ciot: null, verifier: null, protocol: firstText(j.Protocolo), notice: firstText(j.AvisoTransportador) };
    return { status: "rejected", code, message: msg(j), ciot: null, verifier: null, protocol: firstText(j.Protocolo), notice: null };
  }

  async declare(body: Record<string, unknown>): Promise<CiotDeclareResult> {
    const id = String(body.IdOperacaoTransporte ?? "");
    try {
      const j = await this.call("DeclaracaoOperacaoTransporte", body);
      const res = this.declared(j, id);
      // 219: código já cadastrado neste ano — a declaração anterior chegou (resposta perdida) → busca pela consulta
      if (res.code === "219") {
        try {
          const c = await this.consult(id, Number(String(body.DataDeclaracao ?? "").slice(0, 4)) || new Date().getFullYear());
          if (c.status === "declared") return c;
        } catch {
          /* cai no "consultar" abaixo */
        }
        return { ...res, status: "unknown", message: `${res.message} — o código já consta na ANTT: use “Consultar na ANTT”.` };
      }
      return res;
    } catch (e) {
      if (e instanceof SoapTransportError && !e.notDelivered) return { status: "unknown", code: null, message: `${e.message} Consulte a situação antes de reenviar.`, ciot: null, verifier: null, protocol: null, notice: null };
      throw e;
    }
  }

  async consult(operationId: string, year: number): Promise<CiotDeclareResult> {
    const j = await this.call("ConsultarCIOTGerado", { CodigoIdentificacaoOperacao: operationId, AnoDeclaracao: year });
    const code = firstText(j.Codigo);
    // 220: operação não encontrada — a declaração não chegou; pode reenviar com o mesmo código
    if (code === "220") return { status: "rejected", code, message: msg(j), ciot: null, verifier: null, protocol: null, notice: null };
    const r = this.declared(j, operationId);
    // qualquer outra recusa da CONSULTA (certificado, validação, serviço) não prova que a operação não existe
    if (r.status === "rejected") return { ...r, status: "unknown", message: `Consulta recusada pela ANTT (${code ?? "?"}): ${r.message}` };
    return r;
  }

  private async event(service: CiotService, body: Record<string, unknown>, atField: string): Promise<CiotEventResult> {
    try {
      const j = await this.call(service, body);
      const code = firstText(j.Codigo);
      const ok = CIOT_OK.includes(code ?? "");
      return { status: ok ? "done" : "rejected", code, message: msg(j), protocol: firstText(j.Protocolo), at: ok ? firstText(j[atField]) : null };
    } catch (e) {
      if (e instanceof SoapTransportError && !e.notDelivered) return { status: "unknown", code: null, message: `${e.message} Tente de novo: a ANTT recusa o pedido repetido se ele já tiver sido registrado.`, protocol: null, at: null };
      throw e;
    }
  }
  cancel(body: Record<string, unknown>) {
    return this.event("CancelamentoOperacaoTransporte", body, "DataCancelamento");
  }
  rectify(body: Record<string, unknown>) {
    return this.event("RetificacaoOperacaoTransporte", body, "DataRetificacao");
  }
  close(body: Record<string, unknown>) {
    return this.event("EncerramentoOperacaoTransporte", body, "DataEncerramento");
  }
}

/** Simulação: nenhuma comunicação com a ANTT; resultados marcados como simulados. */
export class SimulatedCiotProvider implements CiotProvider {
  readonly id = "simulated" as const;
  readonly simulated = true;
  constructor(private readonly now: () => Date = () => new Date()) {}

  private digits(seed: string, n: number) {
    let h = 7;
    for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return String(h).padStart(10, "0").slice(-n);
  }
  async carrier(q: { carrierDoc: string; rntrc: string }): Promise<CarrierStatus> {
    const cpf = onlyDigits(q.carrierDoc).length === 11;
    return { ok: true, code: "111", message: "Consulta realizada (SIMULAÇÃO — sem consulta à ANTT).", name: null, active: true, kind: cpf ? "TAC" : "ETC", equiparado: false, protocol: `SIM${this.digits(q.rntrc, 10)}` };
  }
  async fleet(q: { plates: string[] }): Promise<FleetStatus> {
    return { ok: true, code: "111", message: "Consulta realizada (SIMULAÇÃO).", vehicles: q.plates.map((p) => ({ plate: normalizeCiotPlate(p), belongs: true })) };
  }
  async declare(body: Record<string, unknown>): Promise<CiotDeclareResult> {
    const id = String(body.IdOperacaoTransporte ?? "");
    return { status: "declared", code: "110", message: "Operação declarada (SIMULAÇÃO — sem valor legal).", ciot: id, verifier: this.digits(id, 4), protocol: `SIM${this.digits(id + "p", 10)}`, notice: null };
  }
  async consult(operationId: string): Promise<CiotDeclareResult> {
    return { status: "declared", code: "111", message: "Consulta realizada (SIMULAÇÃO).", ciot: operationId, verifier: this.digits(operationId, 4), protocol: null, notice: null };
  }
  private async done(body: Record<string, unknown>, what: string): Promise<CiotEventResult> {
    const ciot = String(body.CodigoIdentificacaoOperacao ?? "");
    if (!isCiotWithDv(ciot)) return { status: "rejected", code: "205", message: "CIOT inválido (SIMULAÇÃO).", protocol: null, at: null };
    return { status: "done", code: "110", message: `${what} (SIMULAÇÃO — sem valor legal).`, protocol: `SIM${this.digits(ciot + what, 10)}`, at: this.now().toISOString() };
  }
  cancel(body: Record<string, unknown>) {
    return this.done(body, "Cancelamento registrado");
  }
  rectify(body: Record<string, unknown>) {
    return this.done(body, "Retificação registrada");
  }
  close(body: Record<string, unknown>) {
    return this.done(body, "Encerramento registrado");
  }
}
