import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildCancelXml, buildDpsXml, cancelReasonCode, dpsId, DpsError, gunzipB64, gzipB64, NFSE_NS, nfseSummary, type DpsInput } from "@/domain/fiscal/nfse-nacional/dps";
import { apiMessages, baseUrl, effectiveUrl, ENDPOINTS_SOURCE } from "@/domain/fiscal/nfse-nacional/rest";
import { loadPfx, signXml } from "@/domain/fiscal/sefaz/sign";
import { emitterPfx, makeCa, verifySignature } from "./sefaz-support";

/**
 * NFS-e Padrão Nacional — unidades puras: DPS v1.01 e pedido de cancelamento conferidos contra os esquemas OFICIAIS
 * (tests/fixtures/nfse-nacional) com xmllint, assinatura conferida por biblioteca independente (xml-crypto).
 */

const XSD_SRC = path.join(__dirname, "fixtures/nfse-nacional/xsd-1.01");
let xsdDir = "";
let hasXmllint = true;

beforeAll(() => {
  try {
    execFileSync("xmllint", ["--version"], { stdio: "ignore" });
  } catch {
    hasXmllint = false;
  }
  // cópia temporária com o único defeito do pacote oficial corrigido: TSSerieDPS usa "^…$", literais em XML Schema
  xsdDir = mkdtempSync(path.join(tmpdir(), "nfsen-xsd-"));
  cpSync(XSD_SRC, xsdDir, { recursive: true });
  const f = path.join(xsdDir, "tiposSimples_v1.01.xsd");
  const fixed = readFileSync(f, "utf8").replace('value="^0{0,4}\\d{1,5}$"', 'value="0{0,4}\\d{1,5}"');
  expect(fixed).toContain('value="0{0,4}\\d{1,5}"');
  writeFileSync(f, fixed);
});

afterAll(() => {
  if (xsdDir) rmSync(xsdDir, { recursive: true, force: true });
});

function validate(xml: string, schema: string): string {
  const file = path.join(xsdDir, `doc-${Math.random().toString(36).slice(2)}.xml`);
  writeFileSync(file, xml);
  try {
    execFileSync("xmllint", ["--noout", "--schema", path.join(xsdDir, schema), file], { stdio: "pipe" });
    return "ok";
  } catch (e: any) {
    return String(e.stderr ?? e.message);
  }
}

const base = (): DpsInput => ({
  environment: "homologacao",
  issuedAt: "2026-12-11T10:00:00-03:00",
  competence: "2026-12-11",
  series: "1",
  number: 7,
  cityCode: "3550308",
  provider: { doc: "11222333000181", im: "1234567", opSimpNac: 1 },
  taker: { doc: "06990590000123", name: "Mercadinho Bom Preço & Cia", email: "financeiro@bompreco.example.com", address: { cityCode: "3550308", zip: "01305000", street: "Rua Augusta", number: "110", district: "Consolação" } },
  service: { placeCityCode: "3550308", nationalCode: "170101", municipalCode: "031", description: "Consultoria de imagem <2 horas>" },
  values: { amount: 36000, unconditionalDiscount: 1000, deductions: 500, tribISSQN: 1, issWithheld: true, issRateBps: 500, federal: { ir: 540, csll: 100, inss: 200 }, approxTaxes: { federal: 840, state: 0, municipal: 1725 } },
});

describe("NFS-e nacional — DPS v1.01", () => {
  it("Id da DPS: DPS + município(7) + tipo de inscrição + inscrição(14) + série(5) + número(15)", () => {
    expect(dpsId("3550308", "11222333000181", "1", 7)).toBe(["DPS", "3550308", "2", "11222333000181", "00001", "000000000000007"].join(""));
    expect(dpsId("3550308", "12345678909", "900", 15)).toBe(["DPS", "3550308", "1", "00012345678909", "00900", "000000000000015"].join(""));
    expect(dpsId("3550308", "11222333000181", "1", 7)).toHaveLength(45);
  });

  it("não optante: valida no XSD oficial; prestador sem nome/endereço (E0121), pAliq e retenções informados", () => {
    const { xml, id } = buildDpsXml(base());
    expect(xml.startsWith(`<DPS xmlns="${NFSE_NS}" versao="1.01"><infDPS Id="${id}">`)).toBe(true);
    expect(xml).toMatch(/<prest><CNPJ>11222333000181<\/CNPJ><IM>1234567<\/IM><regTrib><opSimpNac>1<\/opSimpNac><regEspTrib>0<\/regEspTrib><\/regTrib><\/prest>/);
    expect(xml).toContain("<pAliq>5.00</pAliq>");
    expect(xml).toContain("<tribFed><vRetCP>2.00</vRetCP><vRetIRRF>5.40</vRetIRRF><vRetCSLL>1.00</vRetCSLL></tribFed>");
    expect(xml).toContain("<vTotTrib><vTotTribFed>8.40</vTotTribFed><vTotTribEst>0.00</vTotTribEst><vTotTribMun>17.25</vTotTribMun></vTotTrib>");
    expect(xml).toContain("Mercadinho Bom Preço &amp; Cia");
    expect(xml).toContain("Consultoria de imagem &lt;2 horas&gt;");
    if (hasXmllint) expect(validate(xml, "DPS_v1.01.xsd")).toBe("ok");
  });

  it("ME/EPP do Simples: regApTribSN 1, sem indTotTrib (E0712); MEI: sem pAliq (E0600) e indTotTrib 0", () => {
    const sn = buildDpsXml({ ...base(), provider: { doc: "11222333000181", opSimpNac: 3, regApTribSN: 1 } }).xml;
    expect(sn).toContain("<regTrib><opSimpNac>3</opSimpNac><regApTribSN>1</regApTribSN><regEspTrib>0</regEspTrib></regTrib>");
    expect(sn).not.toContain("indTotTrib");
    const mei = buildDpsXml({ ...base(), taker: null, provider: { doc: "11222333000181", opSimpNac: 2 }, values: { ...base().values, issRateBps: null, federal: {}, approxTaxes: null, unconditionalDiscount: 0, deductions: 0 } }).xml;
    expect(mei).not.toContain("<pAliq>");
    expect(mei).not.toContain("<toma>");
    expect(mei).toContain("<totTrib><indTotTrib>0</indTotTrib></totTrib>");
    if (hasXmllint) {
      expect(validate(sn, "DPS_v1.01.xsd")).toBe("ok");
      expect(validate(mei, "DPS_v1.01.xsd")).toBe("ok");
    }
  });

  it("dados que o esquema recusaria viram erro de preenchimento claro (nunca XML inválido)", () => {
    expect(() => buildDpsXml({ ...base(), service: { ...base().service, nationalCode: "1701" } })).toThrow(DpsError);
    expect(() => buildDpsXml({ ...base(), cityCode: "" })).toThrow(/município emissor/);
    expect(() => buildDpsXml({ ...base(), competence: "2026-12-12" })).toThrow(/competência/);
    expect(() => buildDpsXml({ ...base(), values: { ...base().values, issRateBps: 600 } })).toThrow(/5%/);
    // código municipal fora do padrão (3 dígitos) e endereço incompleto: omitidos, não enviados quebrados
    const x = buildDpsXml({ ...base(), service: { ...base().service, municipalCode: "03115" }, taker: { doc: "06990590000123", name: "Cliente", address: { cityCode: "3550308" } } }).xml;
    expect(x).not.toContain("<cTribMun>");
    expect(x).not.toContain("<end>");
  });

  it("assinatura XMLDSig do infDPS: conferida por biblioteca independente e ainda válida no XSD", () => {
    const pki = makeCa();
    const { pfx, certPem } = emitterPfx(pki, "11222333000181", "senha");
    const cred = loadPfx(pfx, "senha");
    const { xml, id } = buildDpsXml(base());
    const signed = signXml(xml, "infDPS", id, cred, NFSE_NS);
    expect(signed).toMatch(/<\/infDPS><Signature xmlns="http:\/\/www.w3.org\/2000\/09\/xmldsig#">/);
    expect(verifySignature(signed, certPem)).toBe(true);
    expect(verifySignature(signed.replace("<vServ>360.00</vServ>", "<vServ>361.00</vServ>"), certPem)).toBe(false);
    if (hasXmllint) expect(validate(signed, "DPS_v1.01.xsd")).toBe("ok");
  });
});

describe("NFS-e nacional — cancelamento (e101101) e transporte", () => {
  it("pedido de registro de evento: Id PRE + chave + 101101, motivo codificado, válido no XSD e assinável", () => {
    const key = "35503082112223330001810000000000000712261234567890".slice(0, 50);
    const { xml, id } = buildCancelXml({ environment: "homologacao", accessKey: key, authorDoc: "11222333000181", at: "2026-12-11T10:00:00-03:00", justification: "Serviço não prestado: cliente desistiu" });
    expect(id).toBe(`PRE${key}101101`);
    expect(xml).toContain("<cMotivo>2</cMotivo>");
    expect(xml).toContain("<xDesc>Cancelamento de NFS-e</xDesc>");
    const pki = makeCa();
    const { pfx, certPem } = emitterPfx(pki, "11222333000181", "senha");
    const signed = signXml(xml, "infPedReg", id, loadPfx(pfx, "senha"), NFSE_NS);
    expect(verifySignature(signed, certPem)).toBe(true);
    if (hasXmllint) expect(validate(signed, "pedRegEvento_v1.01.xsd")).toBe("ok");
    expect(() => buildCancelXml({ environment: "homologacao", accessKey: key, authorDoc: "11222333000181", at: "2026-12-11T10:00:00-03:00", justification: "curta" })).toThrow(/15 caracteres/);
    expect(cancelReasonCode("Nota emitida com erro no valor")).toBe("1");
    expect(cancelReasonCode("Serviço nao foi prestado")).toBe("2");
    expect(cancelReasonCode("Acordo comercial com o tomador")).toBe("9");
  });

  it("GZip + Base64, resumo da NFS-e gerada e mensagens de erro da API (sem XML)", () => {
    const xml = `<NFSe xmlns="${NFSE_NS}" versao="1.01"><infNFSe Id="NFS${"1".repeat(50)}"><nNFSe>42</nNFSe><cStat>100</cStat><dhProc>2026-12-11T10:00:05-03:00</dhProc></infNFSe></NFSe>`;
    expect(gunzipB64(gzipB64(xml))).toBe(xml);
    expect(nfseSummary(xml)).toEqual({ number: 42, cStat: "100", dhProc: "2026-12-11T10:00:05-03:00", accessKey: "1".repeat(50) });
    expect(apiMessages({ erros: [{ codigo: "E0312", descricao: "Código de tributação nacional não administrado", complemento: "170100" }] })).toEqual([{ code: "E0312", text: "Código de tributação nacional não administrado — 170100" }]);
    expect(apiMessages({ erro: { codigo: "E0001", descricao: "x" } })).toEqual([{ code: "E0001", text: "x" }]);
  });

  it("endereços com fonte e data; base de testes troca só a origem e nunca vale em produção", () => {
    expect(ENDPOINTS_SOURCE.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(baseUrl("sefin", "homologacao")).toBe("https://sefin.producaorestrita.nfse.gov.br/SefinNacional");
    expect(baseUrl("sefin", "producao")).toBe("https://sefin.nfse.gov.br/SefinNacional");
    expect(baseUrl("parametrizacao", "homologacao")).toBe("https://adn.producaorestrita.nfse.gov.br/parametrizacao");
    const prev = process.env.NFSE_NACIONAL_BASE_URL;
    process.env.NFSE_NACIONAL_BASE_URL = "https://127.0.0.1:9999";
    expect(effectiveUrl("https://sefin.producaorestrita.nfse.gov.br/SefinNacional/dps/DPS1?x=1")).toBe("https://127.0.0.1:9999/SefinNacional/dps/DPS1?x=1");
    if (prev === undefined) delete process.env.NFSE_NACIONAL_BASE_URL;
    else process.env.NFSE_NACIONAL_BASE_URL = prev;
  });
});
