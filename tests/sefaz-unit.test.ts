import { describe, it, expect, beforeAll } from "vitest";
import { DOMParser } from "@xmldom/xmldom";
import { buildAccessKey, isValidAccessKey, mod11, randomCNF } from "@/domain/fiscal/sefaz/access-key";
import { mapCStat } from "@/domain/fiscal/sefaz/cstat";
import { allEndpoints, authorizerFor, endpointFor, WEBSERVICES_SOURCE } from "@/domain/fiscal/sefaz/endpoints";
import { buildNfeXml, HOMOLOG_NAME, NfeXmlError, nfeText, type Emitter } from "@/domain/fiscal/sefaz/xml-nfe";
import { loadPfx, signXml } from "@/domain/fiscal/sefaz/sign";
import { soapEnvelope, soapResult, cutElement } from "@/domain/fiscal/sefaz/soap";
import { nfeDateTime, UF_CODE } from "@/domain/fiscal/sefaz/uf";
import { emitterPfx, makeCa, verifySignature, type TestPki } from "./sefaz-support";

const emitter: Emitter = {
  cnpj: "11222333000181",
  name: "Papelaria Intercert Ltda",
  tradeName: "Intercert",
  ie: "110042490114",
  crt: "1",
  address: { street: "Rua das Flores", number: "100", district: "Centro", cityCode: "3550308", cityName: "São Paulo", uf: "SP", zip: "01001000" },
};

const payload = (over: Record<string, any> = {}) => ({
  natureza_operacao: "Venda de mercadoria",
  data_emissao: "2026-12-11T13:00:00.000Z",
  tipo_documento: 1,
  finalidade_emissao: 1,
  cnpj_emitente: "11222333000181",
  presenca_comprador: 1,
  consumidor_final: 0,
  local_destino: 1,
  modalidade_frete: 9,
  valor_frete: 0,
  valor_seguro: 0,
  valor_outras_despesas: 0,
  valor_desconto: 0,
  valor_produtos: 25.8,
  valor_total: 25.8,
  numero: 7,
  serie: "1",
  cnpj_destinatario: "06990590000123",
  nome_destinatario: "Mercadinho Bom Preço & Cia <teste>",
  indicador_inscricao_estadual_destinatario: 1,
  inscricao_estadual_destinatario: "110042490301",
  logradouro_destinatario: "Rua Augusta",
  numero_destinatario: "110",
  bairro_destinatario: "Consolação",
  municipio_destinatario: "São Paulo",
  uf_destinatario: "SP",
  cep_destinatario: "01305000",
  codigo_municipio_destinatario: "3550308",
  items: [
    {
      numero_item: 1, codigo_produto: "CAN-U", descricao: "Caneca “Intercert” — azul", cfop: "5102", codigo_ncm: "69120000", unidade_comercial: "UN",
      quantidade_comercial: 2, valor_unitario_comercial: 12.9, unidade_tributavel: "UN", quantidade_tributavel: 2, valor_unitario_tributavel: 12.9, valor_bruto: 25.8,
      icms_origem: 0, icms_situacao_tributaria: "102", pis_situacao_tributaria: "07", cofins_situacao_tributaria: "07", inclui_no_total: 1,
    },
  ],
  formas_pagamento: [{ forma_pagamento: "17", valor_pagamento: 25.8 }],
  ...over,
});

describe("Chave de acesso (MOC)", () => {
  it("DV módulo 11 confere com o exemplo do manual e com chaves montadas", () => {
    const moc = "52060433009911002506550120000007800267301615";
    expect(mod11(moc.slice(0, 43))).toBe(5);
    expect(isValidAccessKey(moc)).toBe(true);
    expect(isValidAccessKey(moc.slice(0, 43) + "4")).toBe(false);
    const k = buildAccessKey({ cUF: "35", aamm: "2612", cnpj: "11222333000181", model: "55", series: 1, number: 7, tpEmis: 1, cNF: "12345670" });
    expect(k).toHaveLength(44);
    expect(k.slice(0, 2)).toBe("35");
    expect(k.slice(20, 22)).toBe("55");
    expect(k.slice(22, 25)).toBe("001");
    expect(k.slice(25, 34)).toBe("000000007");
    expect(isValidAccessKey(k)).toBe(true);
  });

  it("cNF aleatório nunca repete o número da nota nem sequência trivial", () => {
    for (let i = 0; i < 200; i++) {
      const c = randomCNF(12345678);
      expect(c).toMatch(/^\d{8}$/);
      expect(c).not.toBe("12345678");
      expect(c).not.toMatch(/^(\d)\1{7}$/);
    }
  });

  it("dhEmi no fuso da UF", () => {
    expect(nfeDateTime("2026-12-11T13:00:00.000Z", "SP")).toBe("2026-12-11T10:00:00-03:00");
    expect(nfeDateTime("2026-12-11T13:00:00.000Z", "AM")).toBe("2026-12-11T09:00:00-04:00");
    expect(nfeDateTime("2026-12-11T13:00:00.000Z", "AC")).toBe("2026-12-11T08:00:00-05:00");
    expect(Object.keys(UF_CODE)).toHaveLength(27);
  });
});

describe("XML da NF-e 4.00", () => {
  it("monta o documento a partir do payload da Focus: grupos na ordem, texto limpo, homologação e totais", () => {
    const b = buildNfeXml(payload(), { model: "nfe", environment: "homologacao", emitter, cNF: "87654320" });
    expect(isValidAccessKey(b.accessKey)).toBe(true);
    expect(b.id).toBe(`NFe${b.accessKey}`);
    const doc = new DOMParser().parseFromString(b.xml, "text/xml");
    const inf = doc.getElementsByTagName("infNFe")[0];
    expect(inf.getAttribute("versao")).toBe("4.00");
    const order = Array.from({ length: inf.childNodes.length }, (_, i) => (inf.childNodes[i] as any).nodeName);
    expect(order).toEqual(["ide", "emit", "dest", "det", "total", "transp", "pag"]);
    const t = (tag: string) => doc.getElementsByTagName(tag)[0]?.textContent;
    expect(t("tpAmb")).toBe("2");
    expect(t("mod")).toBe("55");
    expect(t("nNF")).toBe("7");
    expect(t("dhEmi")).toBe("2026-12-11T10:00:00-03:00");
    expect(t("cDV")).toBe(b.accessKey.slice(-1));
    // homologação: nome do destinatário obrigatório (regra da SEFAZ)
    expect(doc.getElementsByTagName("dest")[0].getElementsByTagName("xNome")[0].textContent).toBe(HOMOLOG_NAME);
    // aspas tipográficas e travessão normalizados para Latin-1
    expect(t("xProd")).toBe('Caneca "Intercert" - azul');
    expect(t("CSOSN")).toBe("102");
    expect(doc.getElementsByTagName("ICMSSN102")).toHaveLength(1);
    expect(doc.getElementsByTagName("PISNT")).toHaveLength(1);
    expect(t("vNF")).toBe("25.80");
    expect(t("vProd")).toBe("25.80");
    expect(t("vUnCom")).toBe("12.90");
    expect(t("qCom")).toBe("2.0000");
    expect(t("tPag")).toBe("17");
    expect(t("cEAN")).toBe("SEM GTIN");
    // forma canônica: sem autofechamento e sem espaço entre elementos
    expect(b.xml).not.toMatch(/\/>/);
    expect(b.xml).not.toMatch(/>\s+</);
  });

  it("produção usa o nome real do destinatário e escapa caracteres reservados", () => {
    const b = buildNfeXml(payload(), { model: "nfe", environment: "producao", emitter, cNF: "11111112" });
    expect(b.xml).toContain("<xNome>Mercadinho Bom Preço &amp; Cia &lt;teste&gt;</xNome>");
    expect(b.xml).toContain("<tpAmb>1</tpAmb>");
  });

  it("regime normal: ICMS00 com FCP, PISAliq e totais de base/valor", () => {
    const it0 = { ...payload().items[0], icms_situacao_tributaria: "00", icms_modalidade_base_calculo: 3, icms_base_calculo: 25.8, icms_aliquota: 18, icms_valor: 4.64, fcp_percentual: 2, fcp_valor: 0.52, pis_situacao_tributaria: "01", pis_base_calculo: 25.8, pis_aliquota_porcentual: 1.65, pis_valor: 0.43, cofins_situacao_tributaria: "01", cofins_base_calculo: 25.8, cofins_aliquota_porcentual: 7.6, cofins_valor: 1.96 };
    const b = buildNfeXml(payload({ items: [it0] }), { model: "nfe", environment: "homologacao", emitter: { ...emitter, crt: "3" }, cNF: "22222223" });
    expect(b.xml).toContain("<ICMS00><orig>0</orig><CST>00</CST><modBC>3</modBC><vBC>25.80</vBC><pICMS>18.0000</pICMS><vICMS>4.64</vICMS><pFCP>2.0000</pFCP><vFCP>0.52</vFCP></ICMS00>");
    expect(b.xml).toContain("<PISAliq><CST>01</CST><vBC>25.80</vBC><pPIS>1.6500</pPIS><vPIS>0.43</vPIS></PISAliq>");
    expect(b.xml).toContain("<vBC>25.80</vBC><vICMS>4.64</vICMS><vICMSDeson>0.00</vICMSDeson><vFCP>0.52</vFCP>");
    expect(b.xml).toContain("<vPIS>0.43</vPIS><vCOFINS>1.96</vCOFINS>");
  });

  it("reforma: grupos IBSCBS no item e IBSCBSTot no total quando o payload os traz", () => {
    const it0 = { ...payload().items[0], ibs_cbs_situacao_tributaria: "000", ibs_cbs_classificacao_tributaria: "000001", ibs_cbs_base_calculo: 25.8, ibs_uf_aliquota: 0.1, ibs_uf_valor: 0.03, ibs_mun_aliquota: 0, ibs_mun_valor: 0, ibs_valor_total: 0.03, cbs_aliquota: 0.9, cbs_valor: 0.23 };
    const b = buildNfeXml(payload({ items: [it0], ibs_cbs_base_calculo: 25.8, ibs_uf_valor_total: 0.03, ibs_mun_valor_total: 0, ibs_valor_total: 0.03, cbs_valor_total: 0.23 }), { model: "nfe", environment: "homologacao", emitter, cNF: "33333334" });
    expect(b.xml).toContain("<IBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib><gIBSCBS><vBC>25.80</vBC><gIBSUF><pIBSUF>0.1000</pIBSUF><vIBSUF>0.03</vIBSUF></gIBSUF>");
    expect(b.xml).toContain("<gCBS><pCBS>0.9000</pCBS><vCBS>0.23</vCBS></gCBS>");
    expect(b.xml).toMatch(/<\/ICMSTot><IBSCBSTot><vBCIBSCBS>25.80<\/vBCIBSCBS>/);
    // sem os campos no payload (filial sem adesão), nenhum grupo da reforma
    expect(buildNfeXml(payload(), { model: "nfe", environment: "homologacao", emitter, cNF: "33333335" }).xml).not.toContain("IBSCBS");
  });

  it("dados obrigatórios ausentes viram erro claro (sem transmitir)", () => {
    expect(() => buildNfeXml(payload({ numero: undefined }), { model: "nfe", environment: "homologacao", emitter, cNF: "1" })).toThrow(NfeXmlError);
    expect(() => buildNfeXml(payload(), { model: "nfe", environment: "homologacao", emitter: { ...emitter, ie: "" }, cNF: "1" })).toThrow(/Inscrição estadual/);
    expect(() => buildNfeXml(payload({ cnpj_destinatario: undefined }), { model: "nfe", environment: "homologacao", emitter, cNF: "1" })).toThrow(/destinatário/);
    expect(() => buildNfeXml(payload({ items: [{ ...payload().items[0], icms_situacao_tributaria: "51" }] }), { model: "nfe", environment: "homologacao", emitter: { ...emitter, crt: "3" }, cNF: "1" })).toThrow(/não suportado/);
    expect(nfeText("  a\u0000b \u{1F600} c  ", 60)).toBe("a b c");
  });
});

describe("Assinatura XMLDSig", () => {
  let pki: TestPki;
  beforeAll(() => {
    pki = makeCa();
  });

  it("assina o infNFe e a conferência independente (xml-crypto) aceita; adulteração é recusada", () => {
    const { pfx, certPem } = emitterPfx(pki, "11222333000181", "segredo-a1");
    const cred = loadPfx(pfx, "segredo-a1");
    expect(cred.cnpj).toBe("11222333000181");
    const b = buildNfeXml(payload(), { model: "nfe", environment: "homologacao", emitter, cNF: "44444445" });
    const signed = signXml(b.xml, "infNFe", b.id, cred);
    expect(signed).toMatch(/<\/infNFe><Signature xmlns="http:\/\/www.w3.org\/2000\/09\/xmldsig#"><SignedInfo>/);
    expect(signed).toContain(`<Reference URI="#${b.id}">`);
    expect(signed).toContain('SignatureMethod Algorithm="http://www.w3.org/2000/09/xmldsig#rsa-sha1"');
    expect(verifySignature(signed, certPem)).toBe(true);
    expect(verifySignature(signed.replace("<vNF>25.80</vNF>", "<vNF>25.81</vNF>"), certPem)).toBe(false);
  });

  it("senha errada não abre o certificado e a mensagem não expõe a senha", () => {
    const { pfx } = emitterPfx(pki, "11222333000181", "segredo-a1");
    expect(() => loadPfx(pfx, "errada-123")).toThrow(/senha incorreta/);
    try {
      loadPfx(pfx, "errada-123");
    } catch (e: any) {
      expect(e.message).not.toContain("errada-123");
    }
  });
});

describe("SOAP 1.2, cStat e endereços", () => {
  it("envelope com namespace do serviço e action no Content-Type", () => {
    const ep = endpointFor("55", "SP", "homologacao", "NfeAutorizacao");
    const env = soapEnvelope(ep, "<enviNFe/>");
    expect(env.xml).toContain('<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">');
    expect(env.xml).toContain('<nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeAutorizacao4"><enviNFe/></nfeDadosMsg>');
    expect(env.contentType).toBe('application/soap+xml; charset=utf-8; action="http://www.portalfiscal.inf.br/nfe/wsdl/NFeAutorizacao4/nfeAutorizacaoLote"');
    const resp = `<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeResultMsg xmlns="x"><retEnviNFe><protNFe versao="4.00"><infProt><cStat>100</cStat></infProt></protNFe></retEnviNFe></nfeResultMsg></soap:Body></soap:Envelope>`;
    const inner = soapResult(resp);
    expect(cutElement(inner, "protNFe")).toBe('<protNFe versao="4.00"><infProt><cStat>100</cStat></infProt></protNFe>');
    expect(() => soapResult("<html>erro</html>")).toThrow(/nfeResultMsg/);
  });

  it("mapa de cStat do titular, com processamento e indisponibilidade tratados à parte", () => {
    expect(mapCStat("100")).toBe("authorized");
    expect(mapCStat("150")).toBe("authorized");
    for (const c of ["110", "301", "302", "303"]) expect(mapCStat(c)).toBe("denied");
    expect(mapCStat("135", "event")).toBe("authorized");
    expect(mapCStat("155", "event")).toBe("authorized");
    expect(mapCStat("573", "event")).toBe("rejected");
    expect(mapCStat("102", "disable")).toBe("unused");
    expect(mapCStat("778")).toBe("rejected");
    expect(mapCStat("105")).toBe("processing");
    expect(mapCStat("108")).toBe("error");
    expect(mapCStat("999")).toBe("error");
  });

  it("tabela de endereços: toda UF tem autorizador de NF-e com os seis serviços nos dois ambientes, sempre https", () => {
    expect(WEBSERVICES_SOURCE.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(WEBSERVICES_SOURCE.source).toBeTruthy();
    for (const uf of Object.keys(UF_CODE))
      for (const env of ["homologacao", "producao"] as const)
        for (const svc of ["NfeAutorizacao", "NfeRetAutorizacao", "NfeConsultaProtocolo", "NfeStatusServico", "RecepcaoEvento", "NfeInutilizacao"] as const) {
          const e = endpointFor("55", uf, env, svc);
          expect(e.url).toMatch(/^https:\/\//);
        }
    expect(allEndpoints().every((e) => e.url.startsWith("https://"))).toBe(true);
    expect(endpointFor("55", "SP", "homologacao", "NfeAutorizacao").url).toBe("https://homologacao.nfe.fazenda.sp.gov.br/ws/nfeautorizacao4.asmx");
    expect(authorizerFor("55", "RJ")).toBe("SVRS");
    expect(authorizerFor("55", "MA")).toBe("SVAN");
    expect(authorizerFor("55", "SP", { svc: true })).toBe("SVCAN");
    expect(authorizerFor("55", "PR", { svc: true })).toBe("SVCRS");
    expect(endpointFor("55", "SP", "producao", "NfeAutorizacao", { svc: true }).authorizer).toBe("SVCAN");
  });
});

describe("SEFAZ direto — eventos e inutilização (fase 2)", () => {
  const KEY = "52060433009911002506550120000007800267301615";

  it("cancelamento: Id, ordem dos campos, protocolo e justificativa obrigatórios", async () => {
    const { buildEventXml, eventId, EVENT_CANCEL } = await import("@/domain/fiscal/sefaz/xml-events");
    expect(eventId("110111", KEY, 1)).toBe(`ID110111${KEY}01`);
    expect(eventId("110111", KEY, 1)).toHaveLength(54);
    const { xml, id } = buildEventXml({ accessKey: KEY, uf: "SP", environment: "homologacao", cnpj: "33009911002506", dhEvento: "2026-12-11T10:00:00-03:00", type: EVENT_CANCEL, sequence: 1, protocol: "135260000000001", justification: "Cliente desistiu da compra & devolveu" });
    expect(id).toBe(`ID110111${KEY}01`);
    expect(xml).toBe(
      `<evento xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00"><infEvento Id="${id}"><cOrgao>35</cOrgao><tpAmb>2</tpAmb><CNPJ>33009911002506</CNPJ><chNFe>${KEY}</chNFe><dhEvento>2026-12-11T10:00:00-03:00</dhEvento><tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento><verEvento>1.00</verEvento><detEvento versao="1.00"><descEvento>Cancelamento</descEvento><nProt>135260000000001</nProt><xJust>Cliente desistiu da compra &amp; devolveu</xJust></detEvento></infEvento></evento>`,
    );
    expect(() => buildEventXml({ accessKey: KEY, uf: "SP", environment: "homologacao", cnpj: "33009911002506", dhEvento: "x", type: EVENT_CANCEL, sequence: 1, protocol: "135260000000001", justification: "curta" })).toThrow(/15 a 255/);
    expect(() => buildEventXml({ accessKey: KEY, uf: "SP", environment: "homologacao", cnpj: "33009911002506", dhEvento: "x", type: EVENT_CANCEL, sequence: 1, justification: "Justificativa suficientemente longa" })).toThrow(/Protocolo/);
    expect(() => buildEventXml({ accessKey: KEY.slice(0, 43) + "0", uf: "SP", environment: "homologacao", cnpj: "33009911002506", dhEvento: "x", type: EVENT_CANCEL, sequence: 1, protocol: "135260000000001", justification: "Justificativa suficientemente longa" })).toThrow(/Chave/);
  });

  it("CC-e: texto fixo de condições de uso, sequência 1–20, assinatura verificável", async () => {
    const { buildEventXml, CCE_CONDITIONS, EVENT_CCE } = await import("@/domain/fiscal/sefaz/xml-events");
    const { xml, id } = buildEventXml({ accessKey: KEY, uf: "GO", environment: "producao", cnpj: "33009911002506", dhEvento: "2026-12-11T10:00:00-03:00", type: EVENT_CCE, sequence: 3, correction: "Corrige o endereço: Rua Nova, 10" });
    expect(id).toBe(`ID110110${KEY}03`);
    expect(xml).toContain("<cOrgao>52</cOrgao><tpAmb>1</tpAmb>");
    expect(xml).toContain(`<descEvento>Carta de Correcao</descEvento><xCorrecao>Corrige o endereço: Rua Nova, 10</xCorrecao><xCondUso>${CCE_CONDITIONS}</xCondUso>`);
    expect(CCE_CONDITIONS).not.toMatch(/[^\x20-\x7e]/);
    expect(() => buildEventXml({ accessKey: KEY, uf: "GO", environment: "producao", cnpj: "33009911002506", dhEvento: "x", type: EVENT_CCE, sequence: 21, correction: "Texto suficientemente longo" })).toThrow(/1 e 20/);
    const { pfx, certPem } = emitterPfx(makeCa(), "33009911002506", "segredo-a1");
    const signed = signXml(xml, "infEvento", id, loadPfx(pfx, "segredo-a1"));
    expect(signed).toMatch(/<\/infEvento><Signature xmlns="http:\/\/www.w3.org\/2000\/09\/xmldsig#">[\s\S]*<\/Signature><\/evento>$/);
    expect(verifySignature(signed, certPem)).toBe(true);
    expect(verifySignature(signed.replace("Rua Nova", "Rua Velha"), certPem)).toBe(false);
  });

  it("inutilização: Id de 43 caracteres, série e números sem zeros no corpo", async () => {
    const { buildDisableXml, disableId } = await import("@/domain/fiscal/sefaz/xml-events");
    const id = disableId({ uf: "SP", year: "26", cnpj: "11222333000181", model: "55", series: 1, from: 10, to: 12 });
    expect(id).toBe("ID352611222333000181550010000000100000000" + "12");
    expect(id).toHaveLength(43);
    const { xml } = buildDisableXml({ uf: "SP", environment: "homologacao", cnpj: "11222333000181", year: "26", model: "55", series: 1, from: 10, to: 12, justification: "Falha de sistema pulou a numeração" });
    expect(xml).toBe(
      `<inutNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><infInut Id="${id}"><tpAmb>2</tpAmb><xServ>INUTILIZAR</xServ><cUF>35</cUF><ano>26</ano><CNPJ>11222333000181</CNPJ><mod>55</mod><serie>1</serie><nNFIni>10</nNFIni><nNFFin>12</nNFFin><xJust>Falha de sistema pulou a numeração</xJust></infInut></inutNFe>`,
    );
    expect(() => buildDisableXml({ uf: "SP", environment: "homologacao", cnpj: "11222333000181", year: "26", model: "55", series: 1, from: 12, to: 10, justification: "Falha de sistema pulou a numeração" })).toThrow(/Faixa/);
  });

  it("eventos devolvidos pela consulta de situação são lidos com tipo, sequência e protocolo", async () => {
    const { eventsIn } = await import("@/domain/fiscal/sefaz/provider");
    const proc = (t: string, seq: number, cStat: string, nProt: string) =>
      `<procEventoNFe versao="1.00"><evento versao="1.00"><infEvento Id="x"><tpEvento>${t}</tpEvento><nSeqEvento>${seq}</nSeqEvento></infEvento></evento><retEvento versao="1.00"><infEvento><cStat>${cStat}</cStat><nProt>${nProt}</nProt></infEvento></retEvento></procEventoNFe>`;
    const evs = eventsIn(`<retConsSitNFe><cStat>101</cStat>${proc("110110", 1, "135", "135260000000011")}${proc("110111", 1, "135", "135260000000012")}</retConsSitNFe>`);
    expect(evs.map((e) => [e.type, e.seq, e.cStat, e.protocol])).toEqual([
      ["110110", 1, "135", "135260000000011"],
      ["110111", 1, "135", "135260000000012"],
    ]);
    expect(evs[0].xml).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?><procEventoNFe/);
  });
});

describe("SEFAZ direto — NFC-e: QR Code e infNFeSupl (fase 3)", () => {
  const KEY = "35261211222333000181650010000000011123456785";

  it("tabela da UF: SP usa QR v3 em homologação e v2 em produção, com URL de consulta pela chave", async () => {
    const { nfceUrls, nfceConsultUrl } = await import("@/domain/fiscal/sefaz/qrcode");
    expect(nfceUrls("SP", "homologacao")).toEqual({ qrUrl: "https://www.homologacao.nfce.fazenda.sp.gov.br/qrcode", version: "300", urlChave: "https://www.homologacao.nfce.fazenda.sp.gov.br/NFCeConsultaPublica" });
    expect(nfceUrls("SP", "producao").version).toBe("200");
    expect(nfceConsultUrl("SP", "producao")).toBe("https://www.nfce.fazenda.sp.gov.br/NFCeConsultaPublica");
    expect(nfceConsultUrl("XX", "producao")).toBeNull();
    expect(() => nfceUrls("XX", "producao")).toThrow(/sem endereço/);
  });

  it("QR v2 on-line e off-line: hash SHA-1 com o CSC, ID sem zeros à esquerda, DigestValue em hexadecimal", async () => {
    const crypto = await import("node:crypto");
    const { buildQrCode } = await import("@/domain/fiscal/sefaz/qrcode");
    const csc = "0123456789ABCDEF0123456789ABCDEF";
    const sha = (t: string) => crypto.createHash("sha1").update(t).digest("hex").toUpperCase();
    const on = buildQrCode({ accessKey: KEY, environment: "producao", version: "200", url: "https://www.nfce.fazenda.sp.gov.br/qrcode", tpEmis: 1, dhEmi: "2026-12-11T10:00:00-03:00", vNF: "44.9", csc, cscId: "000001" });
    expect(on).toBe(`https://www.nfce.fazenda.sp.gov.br/qrcode?p=${KEY}|2|1|1|${sha(`${KEY}|2|1|1${csc}`)}`);
    const dig = "Rnvq3n0xkgk2CHKmh9bX8w0d2FU=";
    const off = buildQrCode({ accessKey: KEY, environment: "homologacao", version: "200", url: "https://x/qr?p=", tpEmis: 9, dhEmi: "2026-12-05T23:59:00-03:00", vNF: "44.9", csc, cscId: "2", digestValue: dig });
    const hex = Buffer.from(dig).toString("hex");
    expect(off).toBe(`https://x/qr?p=${KEY}|2|2|05|44.90|${hex}|2|${sha(`${KEY}|2|2|05|44.90|${hex}|2${csc}`)}`);
    expect(() => buildQrCode({ accessKey: KEY, environment: "producao", version: "200", url: "u", tpEmis: 1, dhEmi: "2026-12-11T10:00:00-03:00", vNF: "1", csc: null, cscId: "1" })).toThrow(/CSC/);
  });

  it("infNFeSupl entra depois de </infNFe> e antes de <Signature>, sem quebrar a assinatura", async () => {
    const { insertSupl } = await import("@/domain/fiscal/sefaz/qrcode");
    const b = buildNfeXml(payload({ consumidor_final: 1 }), { model: "nfce", environment: "homologacao", emitter, cNF: "12345678" });
    const { pfx, certPem } = emitterPfx(makeCa(), "11222333000181", "segredo-a1");
    const signed = signXml(b.xml, "infNFe", b.id, loadPfx(pfx, "segredo-a1"));
    const out = insertSupl(signed, `https://q?p=${b.accessKey}|3|2`, "https://c");
    expect(out).toMatch(/<\/infNFe><infNFeSupl><qrCode>https:\/\/q\?p=\d{44}\|3\|2<\/qrCode><urlChave>https:\/\/c<\/urlChave><\/infNFeSupl><Signature /);
    expect(verifySignature(out, certPem)).toBe(true);
  });
});
