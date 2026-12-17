import { onlyDigits } from "@/lib/core/text";
import { aammFrom, buildAccessKey } from "./access-key";
import { nfeDateTime, UF_CODE } from "./uf";

/**
 * Payload do ERP (formato da Focus NFe, o mesmo de `toProviderPayload`) → XML oficial da NF-e/NFC-e, leiaute 4.00
 * (MOC 7.0, NT 2020.006 para pagamentos e intermediador, NT 2025.002 para os grupos IBS/CBS/IS da reforma).
 *
 * O XML sai em forma canônica (sem espaços entre elementos, sem elementos vazios, sem autofechamento, atributos em
 * ordem), para a assinatura C14N ser calculada sobre exatamente o que é transmitido.
 */

export const NFE_NS = "http://www.portalfiscal.inf.br/nfe";
export const HOMOLOG_NAME = "NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL";
export const HOMOLOG_FIRST_ITEM_NFCE = "NOTA FISCAL EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL";

export interface Emitter {
  cnpj: string;
  name: string;
  tradeName?: string | null;
  ie: string;
  crt: string;
  im?: string | null;
  cnae?: string | null;
  address: { street?: string; number?: string; complement?: string; district?: string; cityCode?: string; cityName?: string; uf: string; zip?: string; phone?: string };
}

export interface ResponsibleTech {
  cnpj: string;
  contact: string;
  email: string;
  phone: string;
}

export interface BuildOptions {
  model: "nfe" | "nfce";
  environment: "homologacao" | "producao";
  emitter: Emitter;
  cNF: string;
  /** 1 normal, 6 SVC-AN, 7 SVC-RS, 9 NFC-e offline */
  tpEmis?: number;
  contingency?: { at: string; reason: string } | null;
  verProc?: string;
  respTec?: ResponsibleTech | null;
}

export class NfeXmlError extends Error {}

// ───────────────────────────── utilidades de texto e número

/** Texto aceito pelo leiaute: Latin-1 visível, espaços simples, sem espaço nas pontas, cortado no tamanho máximo. */
export function nfeText(v: unknown, max: number): string {
  const s = String(v ?? "")
    .normalize("NFC")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/[^\x20-\x7e\xa0-\xff]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s.slice(0, max).trim();
}

export function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const num = (v: unknown) => (v == null || v === "" ? null : Number(v));
export const d2 = (v: unknown) => (num(v) ?? 0).toFixed(2);
export const d4 = (v: unknown) => (num(v) ?? 0).toFixed(4);
/** Até 10 casas (vUnCom/vUnTrib), sem zeros à direita além de 2. */
export const d10 = (v: unknown) => {
  const s = (num(v) ?? 0).toFixed(10).replace(/0+$/, "");
  const [i, f = ""] = s.split(".");
  return `${i}.${f.padEnd(2, "0")}`;
};

/** Elemento com texto escapado; omitido quando o valor é vazio/nulo. */
function el(tag: string, v: unknown, max = 500): string {
  if (v == null || v === "") return "";
  const t = typeof v === "number" ? String(v) : nfeText(v, max);
  if (!t) return "";
  return `<${tag}>${esc(t)}</${tag}>`;
}
/** Elemento com valor já formatado (números, códigos). */
function raw(tag: string, v: string | null | undefined): string {
  if (v == null || v === "") return "";
  return `<${tag}>${v}</${tag}>`;
}
const has = (v: unknown) => v != null && v !== "" && !Number.isNaN(Number(v));

// ───────────────────────────── grupos

function icmsGroup(it: Record<string, any>, crt: string): string {
  const cst = String(it.icms_situacao_tributaria ?? "").trim();
  const orig = raw("orig", String(it.icms_origem ?? 0));
  const fcp3 = has(it.fcp_valor) ? raw("vBCFCP", d2(it.fcp_base_calculo)) + raw("pFCP", d4(it.fcp_percentual)) + raw("vFCP", d2(it.fcp_valor)) : "";
  const st = () =>
    raw("modBCST", String(it.icms_modalidade_base_calculo_st ?? 4)) +
    (has(it.icms_margem_valor_adicionado_st) ? raw("pMVAST", d4(it.icms_margem_valor_adicionado_st)) : "") +
    (has(it.icms_reducao_base_calculo_st) ? raw("pRedBCST", d4(it.icms_reducao_base_calculo_st)) : "") +
    raw("vBCST", d2(it.icms_base_calculo_st)) +
    raw("pICMSST", d4(it.icms_aliquota_st)) +
    raw("vICMSST", d2(it.icms_valor_st)) +
    (has(it.fcp_valor_st) ? raw("vBCFCPST", d2(it.fcp_base_calculo_st)) + raw("pFCPST", d4(it.fcp_percentual_st)) + raw("vFCPST", d2(it.fcp_valor_st)) : "");
  const own = (withRed: boolean) =>
    raw("modBC", String(it.icms_modalidade_base_calculo ?? 3)) +
    (withRed ? raw("pRedBC", d4(it.icms_reducao_base_calculo)) : "") +
    raw("vBC", d2(it.icms_base_calculo)) +
    raw("pICMS", d4(it.icms_aliquota)) +
    raw("vICMS", d2(it.icms_valor));
  const cred = () => raw("pCredSN", d4(it.icms_aliquota_credito_simples)) + raw("vCredICMSSN", d2(it.icms_valor_credito_simples));

  if (/^\d{3}$/.test(cst)) {
    // Simples Nacional (CSOSN)
    if (!["1", "4"].includes(crt) && crt !== "2") throw new NfeXmlError(`CSOSN ${cst} exige emitente do Simples Nacional (CRT 1, 2 ou 4).`);
    const c = raw("CSOSN", cst);
    switch (cst) {
      case "101":
        return `<ICMSSN101>${orig}${c}${cred()}</ICMSSN101>`;
      case "102":
      case "103":
      case "300":
      case "400":
        return `<ICMSSN102>${orig}${c}</ICMSSN102>`;
      case "201":
        return `<ICMSSN201>${orig}${c}${st()}${cred()}</ICMSSN201>`;
      case "202":
      case "203":
        return `<ICMSSN202>${orig}${c}${st()}</ICMSSN202>`;
      case "500":
        return `<ICMSSN500>${orig}${c}</ICMSSN500>`;
      case "900":
        return `<ICMSSN900>${orig}${c}${has(it.icms_base_calculo) ? own(has(it.icms_reducao_base_calculo)) : ""}${has(it.icms_valor_st) ? st() : ""}${has(it.icms_valor_credito_simples) ? cred() : ""}</ICMSSN900>`;
    }
    throw new NfeXmlError(`CSOSN ${cst} ainda não suportado pelo caminho SEFAZ direto.`);
  }
  const c = raw("CST", cst);
  switch (cst) {
    case "00":
      return `<ICMS00>${orig}${c}${own(false)}${has(it.fcp_valor) ? raw("pFCP", d4(it.fcp_percentual)) + raw("vFCP", d2(it.fcp_valor)) : ""}</ICMS00>`;
    case "10":
      return `<ICMS10>${orig}${c}${own(false)}${fcp3}${st()}</ICMS10>`;
    case "20":
      return `<ICMS20>${orig}${c}${own(true)}${fcp3}</ICMS20>`;
    case "40":
    case "41":
    case "50":
      return `<ICMS40>${orig}${c}</ICMS40>`;
    case "60":
      return `<ICMS60>${orig}${c}</ICMS60>`;
    case "70":
      return `<ICMS70>${orig}${c}${own(true)}${fcp3}${st()}</ICMS70>`;
    case "90":
      return `<ICMS90>${orig}${c}${has(it.icms_base_calculo) ? own(has(it.icms_reducao_base_calculo)) + fcp3 : ""}${has(it.icms_valor_st) ? st() : ""}</ICMS90>`;
  }
  throw new NfeXmlError(`CST de ICMS ${cst || "(vazio)"} ainda não suportado pelo caminho SEFAZ direto.`);
}

function contribGroup(prefix: "pis" | "cofins", it: Record<string, any>): string {
  const P = prefix.toUpperCase();
  const cst = String(it[`${prefix}_situacao_tributaria`] ?? "").padStart(2, "0");
  const n = Number(cst);
  const vals = raw("vBC", d2(it[`${prefix}_base_calculo`])) + raw(`p${P}`, d4(it[`${prefix}_aliquota_porcentual`])) + raw(`v${P}`, d2(it[`${prefix}_valor`]));
  let inner: string;
  if (cst === "01" || cst === "02") inner = `<${P}Aliq>${raw("CST", cst)}${vals}</${P}Aliq>`;
  else if (n >= 4 && n <= 9) inner = `<${P}NT>${raw("CST", cst)}</${P}NT>`;
  else if (n >= 49 && n <= 99) inner = `<${P}Outr>${raw("CST", cst)}${vals}</${P}Outr>`;
  else throw new NfeXmlError(`CST de ${P} ${cst} ainda não suportado pelo caminho SEFAZ direto.`);
  return `<${P}>${inner}</${P}>`;
}

/** Grupo IPI do item (02.07) — só quando o item traz o CST do IPI; sem ele, nada é gerado (como antes). */
function ipiGroup(it: Record<string, any>): string {
  const cst = String(it.ipi_situacao_tributaria ?? "").trim();
  if (!cst) return "";
  const cEnq = raw("cEnq", String(it.ipi_codigo_enquadramento_legal ?? "999").replace(/\D/g, "").padStart(3, "0").slice(0, 3));
  if (["00", "49", "50", "99"].includes(cst)) return `<IPI>${cEnq}<IPITrib>${raw("CST", cst)}${raw("vBC", d2(it.ipi_base_calculo))}${raw("pIPI", d4(it.ipi_aliquota))}${raw("vIPI", d2(it.ipi_valor))}</IPITrib></IPI>`;
  if (["01", "02", "03", "04", "05", "51", "52", "53", "54", "55"].includes(cst)) return `<IPI>${cEnq}<IPINT>${raw("CST", cst)}</IPINT></IPI>`;
  throw new NfeXmlError(`CST de IPI ${cst} inválido.`);
}

function difalGroup(it: Record<string, any>): string {
  if (!has(it.icms_valor_uf_destino) && !has(it.icms_base_calculo_uf_destino)) return "";
  return (
    "<ICMSUFDest>" +
    raw("vBCUFDest", d2(it.icms_base_calculo_uf_destino)) +
    raw("vBCFCPUFDest", d2(it.fcp_base_calculo_uf_destino)) +
    raw("pFCPUFDest", d4(it.fcp_percentual_uf_destino)) +
    raw("pICMSUFDest", d4(it.icms_aliquota_interna_uf_destino)) +
    raw("pICMSInter", d2(it.icms_aliquota_interestadual)) +
    raw("pICMSInterPart", d4(it.icms_percentual_partilha)) +
    raw("vFCPUFDest", d2(it.fcp_valor_uf_destino)) +
    raw("vICMSUFDest", d2(it.icms_valor_uf_destino)) +
    raw("vICMSUFRemet", d2(it.icms_valor_uf_remetente)) +
    "</ICMSUFDest>"
  );
}

/** Grupos da reforma (NT 2025.002). Conferir no XSD vigente na homologação real. */
function isGroup(it: Record<string, any>): string {
  if (!has(it.is_valor)) return "";
  return `<IS>${raw("CSTIS", String(it.is_situacao_tributaria))}${raw("cClassTribIS", it.is_classificacao_tributaria)}${raw("vBCIS", d2(it.is_base_calculo))}${raw("pIS", d4(it.is_aliquota))}${raw("vIS", d2(it.is_valor))}</IS>`;
}

function ibsCbsGroup(it: Record<string, any>): string {
  if (!it.ibs_cbs_situacao_tributaria) return "";
  const red = (p: string, e: string) => (has(it[p]) ? `<gRed>${raw("pRedAliq", d4(it[p]))}${raw("pAliqEfet", d4(it[e]))}</gRed>` : "");
  const values = has(it.ibs_cbs_base_calculo)
    ? "<gIBSCBS>" +
      raw("vBC", d2(it.ibs_cbs_base_calculo)) +
      `<gIBSUF>${raw("pIBSUF", d4(it.ibs_uf_aliquota))}${red("ibs_uf_percentual_reducao_aliquota", "ibs_uf_aliquota_efetiva")}${raw("vIBSUF", d2(it.ibs_uf_valor))}</gIBSUF>` +
      `<gIBSMun>${raw("pIBSMun", d4(it.ibs_mun_aliquota))}${red("ibs_mun_percentual_reducao_aliquota", "ibs_mun_aliquota_efetiva")}${raw("vIBSMun", d2(it.ibs_mun_valor))}</gIBSMun>` +
      raw("vIBS", d2(it.ibs_valor_total)) +
      `<gCBS>${raw("pCBS", d4(it.cbs_aliquota))}${red("cbs_percentual_reducao_aliquota", "cbs_aliquota_efetiva")}${raw("vCBS", d2(it.cbs_valor))}</gCBS>` +
      "</gIBSCBS>"
    : "";
  return `<IBSCBS>${raw("CST", String(it.ibs_cbs_situacao_tributaria))}${raw("cClassTrib", it.ibs_cbs_classificacao_tributaria)}${values}</IBSCBS>`;
}

function prodGroup(it: Record<string, any>, idx: number, o: BuildOptions): string {
  const homologNfce = o.model === "nfce" && o.environment === "homologacao" && idx === 0;
  const rastros = Array.isArray(it.rastros)
    ? it.rastros.map((r: any) => `<rastro>${el("nLote", r.numero_lote, 20)}${raw("qLote", Number(r.quantidade_lote).toFixed(3))}${raw("dFab", r.data_fabricacao)}${raw("dVal", r.data_validade)}</rastro>`).join("")
    : "";
  const ncm = onlyDigits(String(it.codigo_ncm ?? ""));
  if (!/^\d{8}$/.test(ncm)) throw new NfeXmlError(`Item ${it.numero_item}: NCM inválido.`);
  const gtin = (v: unknown) => (/^\d{8}$|^\d{12,14}$/.test(String(v ?? "")) ? String(v) : "SEM GTIN");
  return (
    "<prod>" +
    el("cProd", it.codigo_produto, 60) +
    raw("cEAN", gtin(it.codigo_barras_comercial)) +
    el("xProd", homologNfce ? HOMOLOG_FIRST_ITEM_NFCE : it.descricao, 120) +
    raw("NCM", ncm) +
    raw("CEST", it.cest ? onlyDigits(String(it.cest)) : null) +
    raw("CFOP", String(it.cfop)) +
    el("uCom", it.unidade_comercial || "UN", 6) +
    raw("qCom", d4(it.quantidade_comercial)) +
    raw("vUnCom", d10(it.valor_unitario_comercial)) +
    raw("vProd", d2(it.valor_bruto)) +
    raw("cEANTrib", gtin(it.codigo_barras_tributavel ?? it.codigo_barras_comercial)) +
    el("uTrib", it.unidade_tributavel || it.unidade_comercial || "UN", 6) +
    raw("qTrib", d4(it.quantidade_tributavel ?? it.quantidade_comercial)) +
    raw("vUnTrib", d10(it.valor_unitario_tributavel ?? it.valor_unitario_comercial)) +
    (has(it.valor_frete) && Number(it.valor_frete) > 0 ? raw("vFrete", d2(it.valor_frete)) : "") +
    (has(it.valor_seguro) && Number(it.valor_seguro) > 0 ? raw("vSeg", d2(it.valor_seguro)) : "") +
    (has(it.valor_desconto) && Number(it.valor_desconto) > 0 ? raw("vDesc", d2(it.valor_desconto)) : "") +
    (has(it.valor_outras_despesas) && Number(it.valor_outras_despesas) > 0 ? raw("vOutro", d2(it.valor_outras_despesas)) : "") +
    raw("indTot", String(it.inclui_no_total ?? 1)) +
    el("xPed", it.pedido_compra, 15) +
    raw("nItemPed", it.numero_item_pedido_compra ? String(it.numero_item_pedido_compra).padStart(6, "0").slice(-6) : null) +
    rastros +
    "</prod>"
  );
}

// ───────────────────────────── documento

export interface BuiltNfe {
  /** `<NFe xmlns=…><infNFe Id=… versao="4.00">…</infNFe></NFe>`, ainda sem assinatura */
  xml: string;
  accessKey: string;
  id: string;
  dhEmi: string;
}

export function buildNfeXml(p: Record<string, any>, o: BuildOptions): BuiltNfe {
  const e = o.emitter;
  const uf = e.address.uf;
  const cUF = UF_CODE[uf];
  if (!cUF) throw new NfeXmlError(`UF do emitente inválida: ${uf || "(vazia)"}. Preencha em Fiscal → Configurações → Emitente.`);
  const cnpj = onlyDigits(e.cnpj);
  if (!/^\d{14}$/.test(cnpj)) throw new NfeXmlError("CNPJ do emitente inválido.");
  if (!e.ie) throw new NfeXmlError("Inscrição estadual do emitente não informada (Fiscal → Configurações → Emitente).");
  if (!/^\d{7}$/.test(e.address.cityCode ?? "")) throw new NfeXmlError("Município (código IBGE) do emitente não informado.");
  const mod = o.model === "nfce" ? "65" : "55";
  const number = Number(p.numero);
  if (!Number.isInteger(number) || number < 1 || number > 999_999_999) throw new NfeXmlError("Número da nota ausente: a numeração é reservada antes da transmissão.");
  const series = Number(p.serie ?? 1);
  const tpEmis = o.tpEmis ?? 1;
  const tpAmb = o.environment === "producao" ? "1" : "2";
  const dhEmi = nfeDateTime(p.data_emissao ?? new Date().toISOString(), uf);
  const accessKey = buildAccessKey({ cUF, aamm: aammFrom(dhEmi), cnpj, model: mod, series, number, tpEmis, cNF: o.cNF });
  const id = `NFe${accessKey}`;
  const items: Record<string, any>[] = Array.isArray(p.items) ? p.items : [];
  if (!items.length) throw new NfeXmlError("Documento sem itens.");
  if (items.length > 990) throw new NfeXmlError("O leiaute aceita no máximo 990 itens por nota.");
  const homolog = o.environment === "homologacao";
  const indPres = String(p.presenca_comprador ?? 1);

  const ide =
    "<ide>" +
    raw("cUF", cUF) +
    raw("cNF", o.cNF) +
    el("natOp", p.natureza_operacao || "Venda de mercadoria", 60) +
    raw("mod", mod) +
    raw("serie", String(series)) +
    raw("nNF", String(number)) +
    raw("dhEmi", dhEmi) +
    (mod === "55" && p.data_entrada_saida ? raw("dhSaiEnt", nfeDateTime(p.data_entrada_saida, uf)) : "") +
    raw("tpNF", String(p.tipo_documento ?? 1)) +
    raw("idDest", String(p.local_destino ?? 1)) +
    raw("cMunFG", e.address.cityCode!) +
    raw("tpImp", mod === "65" ? "4" : "1") +
    raw("tpEmis", String(tpEmis)) +
    raw("cDV", accessKey.slice(-1)) +
    raw("tpAmb", tpAmb) +
    raw("finNFe", String(p.finalidade_emissao ?? 1)) +
    raw("indFinal", String(p.consumidor_final ?? 0)) +
    raw("indPres", indPres) +
    (["2", "3", "4", "9"].includes(indPres) ? raw("indIntermed", "0") : "") +
    raw("procEmi", "0") +
    el("verProc", o.verProc ?? "Intercert ERP", 20) +
    (o.contingency ? raw("dhCont", nfeDateTime(o.contingency.at, uf)) + el("xJust", o.contingency.reason, 256) : "") +
    (Array.isArray(p.notas_referenciadas) ? p.notas_referenciadas.map((r: any) => `<NFref>${raw("refNFe", onlyDigits(String(r.chave_nfe)))}</NFref>`).join("") : "") +
    "</ide>";

  const ea = e.address;
  const emit =
    "<emit>" +
    raw("CNPJ", cnpj) +
    el("xNome", e.name, 60) +
    el("xFant", e.tradeName, 60) +
    "<enderEmit>" +
    el("xLgr", ea.street || "Não informado", 60) +
    el("nro", ea.number || "S/N", 60) +
    el("xCpl", ea.complement, 60) +
    el("xBairro", ea.district || "Não informado", 60) +
    raw("cMun", ea.cityCode!) +
    el("xMun", ea.cityName || "Não informado", 60) +
    raw("UF", uf) +
    raw("CEP", onlyDigits(ea.zip ?? "") || null) +
    raw("cPais", "1058") +
    raw("xPais", "BRASIL") +
    raw("fone", onlyDigits(ea.phone ?? "") || null) +
    "</enderEmit>" +
    raw("IE", onlyDigits(e.ie) || e.ie.toUpperCase()) +
    (e.im ? el("IM", e.im, 15) + raw("CNAE", onlyDigits(e.cnae ?? "") || null) : "") +
    raw("CRT", String(e.crt)) +
    "</emit>";

  let dest = "";
  const dCnpj = p.cnpj_destinatario ? onlyDigits(String(p.cnpj_destinatario)) : "";
  const dCpf = p.cpf_destinatario ? onlyDigits(String(p.cpf_destinatario)) : "";
  if (dCnpj || dCpf || mod === "55") {
    if (mod === "55" && !dCnpj && !dCpf) throw new NfeXmlError("NF-e sem CPF/CNPJ do destinatário.");
    const hasAddr = mod === "55" && p.uf_destinatario;
    const indIE = mod === "65" ? "9" : String(p.indicador_inscricao_estadual_destinatario ?? 9);
    dest =
      "<dest>" +
      (dCnpj ? raw("CNPJ", dCnpj) : raw("CPF", dCpf)) +
      el("xNome", homolog ? HOMOLOG_NAME : p.nome_destinatario, 60) +
      (hasAddr
        ? "<enderDest>" +
          el("xLgr", p.logradouro_destinatario || "Não informado", 60) +
          el("nro", p.numero_destinatario || "S/N", 60) +
          el("xCpl", p.complemento_destinatario, 60) +
          el("xBairro", p.bairro_destinatario || "Não informado", 60) +
          raw("cMun", p.codigo_municipio_destinatario) +
          el("xMun", p.municipio_destinatario, 60) +
          raw("UF", p.uf_destinatario) +
          raw("CEP", onlyDigits(String(p.cep_destinatario ?? "")) || null) +
          raw("cPais", "1058") +
          raw("xPais", "BRASIL") +
          "</enderDest>"
        : "") +
      raw("indIEDest", indIE) +
      (indIE === "1" && p.inscricao_estadual_destinatario ? raw("IE", onlyDigits(String(p.inscricao_estadual_destinatario))) : "") +
      el("email", p.email_destinatario, 60) +
      "</dest>";
    if (mod === "55" && !hasAddr) throw new NfeXmlError("NF-e sem endereço do destinatário.");
  }

  // itens e totais
  let vBC = 0, vICMS = 0, vFCP = 0, vBCST = 0, vST = 0, vFCPST = 0, vPIS = 0, vCOFINS = 0, vFCPUFDest = 0, vICMSUFDest = 0, vICMSUFRemet = 0, vIPI = 0;
  let hasDifal = false;
  const det = items
    .map((it, idx) => {
      vBC += Number(it.icms_base_calculo ?? 0);
      vICMS += Number(it.icms_valor ?? 0);
      vFCP += Number(it.fcp_valor ?? 0);
      vBCST += Number(it.icms_base_calculo_st ?? 0);
      vST += Number(it.icms_valor_st ?? 0);
      vFCPST += Number(it.fcp_valor_st ?? 0);
      vPIS += Number(it.pis_valor ?? 0);
      vCOFINS += Number(it.cofins_valor ?? 0);
      vIPI += Number(it.ipi_valor ?? 0);
      if (has(it.icms_valor_uf_destino)) {
        hasDifal = true;
        vFCPUFDest += Number(it.fcp_valor_uf_destino ?? 0);
        vICMSUFDest += Number(it.icms_valor_uf_destino ?? 0);
        vICMSUFRemet += Number(it.icms_valor_uf_remetente ?? 0);
      }
      const imposto =
        "<imposto>" +
        (has(it.valor_total_tributos) ? raw("vTotTrib", d2(it.valor_total_tributos)) : "") +
        `<ICMS>${icmsGroup(it, String(e.crt))}</ICMS>` +
        ipiGroup(it) +
        contribGroup("pis", it) +
        contribGroup("cofins", it) +
        difalGroup(it) +
        isGroup(it) +
        ibsCbsGroup(it) +
        "</imposto>";
      return `<det nItem="${idx + 1}">${prodGroup(it, idx, o)}${imposto}</det>`;
    })
    .join("");

  const reformTot = p.ibs_cbs_base_calculo != null
    ? (has(p.is_valor_total) ? `<ISTot>${raw("vIS", d2(p.is_valor_total))}</ISTot>` : "") +
      "<IBSCBSTot>" +
      raw("vBCIBSCBS", d2(p.ibs_cbs_base_calculo)) +
      `<gIBS><gIBSUF>${raw("vDif", "0.00")}${raw("vDevTrib", "0.00")}${raw("vIBSUF", d2(p.ibs_uf_valor_total))}</gIBSUF><gIBSMun>${raw("vDif", "0.00")}${raw("vDevTrib", "0.00")}${raw("vIBSMun", d2(p.ibs_mun_valor_total))}</gIBSMun>${raw("vIBS", d2(p.ibs_valor_total))}${raw("vCredPres", "0.00")}${raw("vCredPresCondSus", "0.00")}</gIBS>` +
      `<gCBS>${raw("vDif", "0.00")}${raw("vDevTrib", "0.00")}${raw("vCBS", d2(p.cbs_valor_total))}${raw("vCredPres", "0.00")}${raw("vCredPresCondSus", "0.00")}</gCBS>` +
      "</IBSCBSTot>"
    : "";

  const total =
    "<total><ICMSTot>" +
    raw("vBC", d2(vBC)) +
    raw("vICMS", d2(vICMS)) +
    raw("vICMSDeson", "0.00") +
    (hasDifal ? raw("vFCPUFDest", d2(vFCPUFDest)) + raw("vICMSUFDest", d2(vICMSUFDest)) + raw("vICMSUFRemet", d2(vICMSUFRemet)) : "") +
    raw("vFCP", d2(vFCP)) +
    raw("vBCST", d2(vBCST)) +
    raw("vST", d2(vST)) +
    raw("vFCPST", d2(vFCPST)) +
    raw("vFCPSTRet", "0.00") +
    raw("vProd", d2(p.valor_produtos)) +
    raw("vFrete", d2(p.valor_frete)) +
    raw("vSeg", d2(p.valor_seguro)) +
    raw("vDesc", d2(p.valor_desconto)) +
    raw("vII", "0.00") +
    raw("vIPI", d2(vIPI)) +
    raw("vIPIDevol", "0.00") +
    raw("vPIS", d2(vPIS)) +
    raw("vCOFINS", d2(vCOFINS)) +
    raw("vOutro", d2(p.valor_outras_despesas)) +
    raw("vNF", d2(p.valor_total)) +
    (has(p.valor_total_tributos) ? raw("vTotTrib", d2(p.valor_total_tributos)) : "") +
    "</ICMSTot>" +
    reformTot +
    "</total>";

  let transp = `<transp>${raw("modFrete", String(p.modalidade_frete ?? 9))}`;
  if (p.nome_transportador) {
    const tdoc = p.cnpj_transportador ? raw("CNPJ", onlyDigits(String(p.cnpj_transportador))) : p.cpf_transportador ? raw("CPF", onlyDigits(String(p.cpf_transportador))) : "";
    transp += `<transporta>${tdoc}${el("xNome", p.nome_transportador, 60)}${raw("UF", p.uf_transportador)}</transporta>`;
  }
  if (mod === "55" && p.veiculo_placa) transp += `<veicTransp>${raw("placa", String(p.veiculo_placa))}${raw("UF", p.veiculo_uf)}</veicTransp>`;
  if (Array.isArray(p.volumes))
    transp += p.volumes
      .map((v: any) => `<vol>${raw("qVol", v.quantidade ? String(v.quantidade) : null)}${el("esp", v.especie, 60)}${has(v.peso_liquido) ? raw("pesoL", Number(v.peso_liquido).toFixed(3)) : ""}${has(v.peso_bruto) ? raw("pesoB", Number(v.peso_bruto).toFixed(3)) : ""}</vol>`)
      .join("");
  transp += "</transp>";

  const pays: Array<{ forma_pagamento: string; valor_pagamento: number }> = Array.isArray(p.formas_pagamento) && p.formas_pagamento.length ? p.formas_pagamento : [{ forma_pagamento: "90", valor_pagamento: 0 }];
  const totalPaid = pays.reduce((s, x) => s + Number(x.valor_pagamento ?? 0), 0);
  const troco = Math.max(0, Math.round((totalPaid - Number(p.valor_total ?? 0)) * 100) / 100);
  const pag =
    "<pag>" +
    pays
      .map((x) => {
        const t = String(x.forma_pagamento).padStart(2, "0");
        return `<detPag>${raw("tPag", t)}${t === "99" ? el("xPag", "Outros", 60) : ""}${raw("vPag", d2(x.valor_pagamento))}${["03", "04"].includes(t) ? "<card><tpIntegra>2</tpIntegra></card>" : ""}</detPag>`;
      })
      .join("") +
    (troco > 0 ? raw("vTroco", d2(troco)) : "") +
    "</pag>";

  const infAdic = p.informacoes_adicionais_contribuinte ? `<infAdic>${el("infCpl", p.informacoes_adicionais_contribuinte, 5000)}</infAdic>` : "";
  const rt = o.respTec;
  const respTec = rt ? `<infRespTec>${raw("CNPJ", onlyDigits(rt.cnpj))}${el("xContato", rt.contact, 60)}${el("email", rt.email, 60)}${raw("fone", onlyDigits(rt.phone))}</infRespTec>` : "";

  const inf = `<infNFe Id="${id}" versao="4.00">${ide}${emit}${dest}${det}${total}${transp}${pag}${infAdic}${respTec}</infNFe>`;
  return { xml: `<NFe xmlns="${NFE_NS}">${inf}</NFe>`, accessKey, id, dhEmi };
}
