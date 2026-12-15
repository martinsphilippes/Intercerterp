import { gzipSync } from "node:zlib";
import { cutElement, effectiveUrl, httpsTransport, parseXml, SoapTransportError, type SoapTransport, type TlsIdentity } from "@/domain/fiscal/sefaz/soap";
import { MDFE_NS, MDFE_VERSION, type MdfeEnvironment } from "./mdfe-xml";

/**
 * Provedores do MDF-e: SEFAZ direto (SVRS, autorizador de todas as UFs) e Simulação.
 *
 * Endereços: página oficial https://dfe-portal.svrs.rs.gov.br/MDFE/Servicos (consultada em 15/12/2026).
 * Mensagem (MOC 3.00b — Visão Geral, 3.4.1): SOAP 1.2, corpo em `<mdfeDadosMsg>`; na recepção síncrona o MDF-e vai
 * compactado em GZip e codificado em Base64; os demais serviços recebem o XML sem compactação.
 * O retorno é lido recortando o elemento de resposta do leiaute (retMDFe, retEventoMDFe, retConsSitMDFe,
 * retConsStatServMDFe), sem depender do nome do invólucro SOAP.
 *
 * Produção bloqueada até a homologação real (fase 7), como no SEFAZ direto da NF-e.
 */

export const MDFE_PRODUCTION_RELEASED = false;
export const MDFE_ENDPOINTS_SOURCE = { source: "https://dfe-portal.svrs.rs.gov.br/MDFE/Servicos", date: "2026-12-15" };

const WSDL = "http://www.portalfiscal.inf.br/mdfe/wsdl/";
const HOSTS: Record<MdfeEnvironment, string> = { homologacao: "https://mdfe-homologacao.svrs.rs.gov.br/ws/", producao: "https://mdfe.svrs.rs.gov.br/ws/" };
export type MdfeService = "MDFeRecepcaoSinc" | "MDFeRecepcaoEvento" | "MDFeConsulta" | "MDFeStatusServico";
const METHOD: Record<MdfeService, string> = { MDFeRecepcaoSinc: "mdfeRecepcao", MDFeRecepcaoEvento: "mdfeRecepcaoEvento", MDFeConsulta: "mdfeConsultaMDF", MDFeStatusServico: "mdfeStatusServicoMDF" };

export function mdfeEndpoint(env: MdfeEnvironment, service: MdfeService) {
  return { url: `${HOSTS[env]}${service}/${service}.asmx`, action: `${WSDL}${service}/${METHOD[service]}`, ns: `${WSDL}${service}` };
}

export interface MdfeAuthResult {
  /** authorized: protocolo recebido; rejected: recusado (pode corrigir e reenviar); unknown: sem resposta conclusiva */
  status: "authorized" | "rejected" | "unknown";
  cStat: string | null;
  message: string;
  protocol: string | null;
  receivedAt: string | null;
  /** mdfeProc (MDF-e + protocolo) quando autorizado */
  procXml: string | null;
}

export interface MdfeEventResult {
  status: "registered" | "rejected" | "unknown";
  cStat: string | null;
  message: string;
  protocol: string | null;
  registeredAt: string | null;
  /** procEventoMDFe quando registrado */
  procXml: string | null;
}

export interface MdfeProvider {
  readonly id: "sefaz" | "simulated";
  readonly simulated: boolean;
  authorize(signedXml: string, accessKey: string): Promise<MdfeAuthResult>;
  event(signedEventXml: string): Promise<MdfeEventResult>;
  consult(accessKey: string): Promise<MdfeAuthResult>;
  status(): Promise<{ ok: boolean; message: string }>;
}

const text = (v: any): string | null => (v == null ? null : typeof v === "object" ? (v["#text"] ?? null) : String(v));

function envelope(ns: string, body: string) {
  return (
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">` +
    `<soap12:Body><mdfeDadosMsg xmlns="${ns}">${body}</mdfeDadosMsg></soap12:Body></soap12:Envelope>`
  );
}

export const gzipB64 = (xml: string) => gzipSync(Buffer.from(xml, "utf8")).toString("base64");

/** Protocolo de autorização → mdfeProc. */
function procMdfe(signedXml: string, protXml: string) {
  const mdfe = signedXml.replace(/^<\?xml[^>]*>/, "");
  return `<mdfeProc xmlns="${MDFE_NS}" versao="${MDFE_VERSION}">${mdfe}${protXml.replace(` xmlns="${MDFE_NS}"`, "")}</mdfeProc>`;
}

export class SefazMdfeProvider implements MdfeProvider {
  readonly id = "sefaz" as const;
  readonly simulated = false;
  constructor(
    readonly environment: MdfeEnvironment,
    private readonly identity: () => Promise<TlsIdentity>,
    private readonly transport: SoapTransport = httpsTransport,
    private readonly timeoutMs = 30000,
  ) {
    if (environment === "producao" && !MDFE_PRODUCTION_RELEASED) throw new Error("MDF-e em produção ainda não liberado: falta a homologação real (docs/validacao.md).");
  }

  private async call(service: MdfeService, body: string, root: string): Promise<{ xml: string; parsed: any }> {
    const ep = mdfeEndpoint(this.environment, service);
    const res = await this.transport.post(effectiveUrl(ep.url), envelope(ep.ns, body), `application/soap+xml; charset=utf-8; action="${ep.action}"`, await this.identity(), this.timeoutMs);
    if (res.status === 403) throw new SoapTransportError("A SEFAZ recusou o certificado do emitente (HTTP 403): confira se o A1 é ICP-Brasil, está válido e pertence ao CNPJ da filial.", false, true);
    const xml = cutElement(res.text, root);
    if (!xml) {
      const fault = res.text.match(/<(?:[\w-]+:)?(?:Text|faultstring)[^>]*>([\s\S]*?)<\//)?.[1];
      throw new SoapTransportError(fault ? `SEFAZ devolveu erro SOAP: ${fault.slice(0, 300)}` : `Resposta da SEFAZ sem ${root} (HTTP ${res.status}).`, false, false);
    }
    return { xml, parsed: parseXml(xml)[root] };
  }

  private authFrom(signedXml: string, r: { xml: string; parsed: any }, prot: any): MdfeAuthResult {
    const cStat = text(prot?.infProt?.cStat) ?? text(r.parsed?.cStat);
    const message = text(prot?.infProt?.xMotivo) ?? text(r.parsed?.xMotivo) ?? "Sem mensagem da SEFAZ.";
    if (cStat === "100") {
      const protXml = cutElement(r.xml, "protMDFe");
      // autorizado sem o protocolo legível: não dá para descartar nem reenviar com segurança → consultar
      if (!protXml || !text(prot?.infProt?.nProt)) return { status: "unknown", cStat, message: "SEFAZ respondeu 100 sem protocolo legível: consulte a situação.", protocol: null, receivedAt: null, procXml: null };
      return { status: "authorized", cStat, message, protocol: text(prot.infProt.nProt), receivedAt: text(prot.infProt.dhRecbto), procXml: signedXml ? procMdfe(signedXml, protXml) : null };
    }
    return { status: "rejected", cStat, message, protocol: null, receivedAt: text(prot?.infProt?.dhRecbto), procXml: null };
  }

  async authorize(signedXml: string, accessKey?: string): Promise<MdfeAuthResult> {
    try {
      const r = await this.call("MDFeRecepcaoSinc", gzipB64(signedXml), "retMDFe");
      const res = this.authFrom(signedXml, r, r.parsed?.protMDFe);
      // 204 = duplicidade: esta chave JÁ foi autorizada (resposta anterior perdida) → busca o protocolo pela consulta
      if (res.cStat === "204") {
        const key = accessKey ?? signedXml.match(/Id="MDFe(\d{44})"/)?.[1];
        if (key) {
          try {
            const c = await this.consult(key, signedXml);
            if (c.status === "authorized") return c;
          } catch {
            /* cai no "consultar" abaixo */
          }
        }
        return { ...res, status: "unknown", message: `${res.message} — já consta na SEFAZ: use “Consultar na SEFAZ”.` };
      }
      return res;
    } catch (e) {
      if (e instanceof SoapTransportError && !e.notDelivered) return { status: "unknown", cStat: null, message: `${e.message} Consulte a situação antes de reenviar.`, protocol: null, receivedAt: null, procXml: null };
      throw e;
    }
  }

  /** Consulta pela chave: recupera o protocolo quando a autorização ficou sem resposta. */
  async consult(accessKey: string, signedXml = ""): Promise<MdfeAuthResult> {
    const body = `<consSitMDFe xmlns="${MDFE_NS}" versao="${MDFE_VERSION}"><tpAmb>${this.environment === "producao" ? "1" : "2"}</tpAmb><xServ>CONSULTAR</xServ><chMDFe>${accessKey}</chMDFe></consSitMDFe>`;
    const r = await this.call("MDFeConsulta", body, "retConsSitMDFe");
    const prot = r.parsed?.protMDFe;
    if (prot && text(prot?.infProt?.cStat) === "100") return this.authFrom(signedXml, r, prot);
    const cStat = text(r.parsed?.cStat);
    return { status: cStat === "217" ? "rejected" : "unknown", cStat, message: text(r.parsed?.xMotivo) ?? "Sem mensagem da SEFAZ.", protocol: null, receivedAt: null, procXml: null };
  }

  async event(signedEventXml: string): Promise<MdfeEventResult> {
    try {
      const r = await this.call("MDFeRecepcaoEvento", signedEventXml, "retEventoMDFe");
      const inf = r.parsed?.infEvento ?? {};
      const cStat = text(inf.cStat);
      const ok = cStat === "135" || cStat === "136";
      return {
        status: ok ? "registered" : "rejected",
        cStat,
        message: text(inf.xMotivo) ?? "Sem mensagem da SEFAZ.",
        protocol: ok ? text(inf.nProt) : null,
        registeredAt: ok ? text(inf.dhRegEvento) : null,
        procXml: ok ? `<procEventoMDFe xmlns="${MDFE_NS}" versao="${MDFE_VERSION}">${signedEventXml.replace(` xmlns="${MDFE_NS}"`, "")}${r.xml.replace(` xmlns="${MDFE_NS}"`, "")}</procEventoMDFe>` : null,
      };
    } catch (e) {
      if (e instanceof SoapTransportError && !e.notDelivered) return { status: "unknown", cStat: null, message: `${e.message} Tente de novo: o evento repetido é reconhecido pela SEFAZ.`, protocol: null, registeredAt: null, procXml: null };
      throw e;
    }
  }

  async status() {
    const body = `<consStatServMDFe xmlns="${MDFE_NS}" versao="${MDFE_VERSION}"><tpAmb>${this.environment === "producao" ? "1" : "2"}</tpAmb><xServ>STATUS</xServ></consStatServMDFe>`;
    const r = await this.call("MDFeStatusServico", body, "retConsStatServMDFe");
    const cStat = text(r.parsed?.cStat);
    return { ok: cStat === "107", message: `${cStat ?? "?"} — ${text(r.parsed?.xMotivo) ?? ""}`.trim() };
  }
}

/** Simulação: nada sai do ERP. Protocolo fictício marcado como simulado; nunca tem valor fiscal. */
export class SimulatedMdfeProvider implements MdfeProvider {
  readonly id = "simulated" as const;
  readonly simulated = true;
  constructor(private readonly now: () => Date = () => new Date()) {}

  private protocol(seed: string) {
    let h = 0;
    for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return `9${String(h).padStart(14, "0").slice(-14)}`;
  }

  async authorize(_signedXml: string, accessKey: string): Promise<MdfeAuthResult> {
    return { status: "authorized", cStat: "100", message: "Autorizado (SIMULAÇÃO — sem valor fiscal).", protocol: this.protocol(accessKey), receivedAt: this.now().toISOString(), procXml: null };
  }
  async consult(accessKey: string) {
    return this.authorize("", accessKey);
  }
  async event(xml: string): Promise<MdfeEventResult> {
    const id = xml.match(/Id="(ID\d+)"/)?.[1] ?? xml.length.toString();
    return { status: "registered", cStat: "135", message: "Evento registrado (SIMULAÇÃO — sem valor fiscal).", protocol: this.protocol(id), registeredAt: this.now().toISOString(), procXml: null };
  }
  async status() {
    return { ok: true, message: "Simulação: nenhuma comunicação com a SEFAZ." };
  }
}
