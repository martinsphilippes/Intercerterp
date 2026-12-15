import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import path from "node:path";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { listAll, newId } from "@/lib/db";
import type { Ctx } from "@/lib/core/ctx";
import type { MemoryStore } from "@/lib/db/memory-store";
import { setSetting } from "@/lib/core/settings";
import { readFile } from "@/lib/core/files";
import { buildAccessKey, isValidAccessKey } from "@/domain/fiscal/sefaz/access-key";
import { loadPfx, signXml, type SigningCredentials } from "@/domain/fiscal/sefaz/sign";
import { SoapTransportError, type SoapTransport } from "@/domain/fiscal/sefaz/soap";
import { getFiscalConfig } from "@/domain/fiscal/service";
import { REFORM_FEATURE } from "@/domain/fiscal/reform";
import {
  CTE_HOMOLOG_NAME, CTE_NS, CteXmlError, EV_CTE_CANCEL, buildCteCancelXml, buildCteConsSitXml, buildCteStatusXml, buildCteXml, checkCfop, cteAccessKey, cteQrCode, ieIndicator, withCteQrCode, type CteInput,
} from "@/domain/transport/cte-xml";
import { CTE_ENDPOINTS_SOURCE, CTE_PRODUCTION_RELEASED, SefazCteProvider, cteAuthorizer, cteEndpoint, cteQrBase } from "@/domain/transport/cte-provider";
import {
  CTE_SETTINGS_KEY, cancelCte, computeIcms, consultCte, createCteDraft, discardCteDraft, getCte, issueCte, listCte, parseNfeKeys, saveCteSettings, setCteDepsForTests,
} from "@/domain/transport/cte";
import { emitterPfx, makeCa, verifySignature } from "./sefaz-support";

/**
 * CT-e 4.00 (04.04): XML conferido contra os esquemas OFICIAIS (tests/fixtures/cte) com xmllint; assinatura conferida
 * por biblioteca independente (xml-crypto). Provedores: Simulação e SEFAZ direto com transporte falso.
 */

const XSD_SRC = path.join(__dirname, "fixtures/cte/xsd-4.00");
let xsdDir = "";
let hasXmllint = true;
let cred: SigningCredentials;
let certPem: string;
const CNPJ = "11222333000181";
const CPF = "52998224725";

beforeAll(() => {
  try {
    execFileSync("xmllint", ["--version"], { stdio: "ignore" });
  } catch {
    hasXmllint = false;
  }
  xsdDir = mkdtempSync(path.join(tmpdir(), "cte-xsd-"));
  cpSync(XSD_SRC, xsdDir, { recursive: true });
  const pki = makeCa();
  const p = emitterPfx(pki, CNPJ, "senha-teste");
  cred = loadPfx(p.pfx, "senha-teste");
  certPem = p.certPem;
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

const nfeKey = (n: number, uf = "35") => buildAccessKey({ cUF: uf, aamm: "2612", cnpj: "06990590000123", model: "55", series: 1, number: n, tpEmis: 1, cNF: String(10000000 + n) });
const party = (doc: string, name: string, city: [string, string, string], ie?: string) => ({ doc, name, ie, address: { street: "Rua A", number: "10", district: "Centro", cityCode: city[0], cityName: city[1], uf: city[2], zip: "01001000" } });

const input = (over: Partial<CteInput> = {}): CteInput => ({
  environment: "homologacao",
  emitter: { cnpj: CNPJ, ie: "110042490114", name: "Transportes Modelo & Cia Ltda", crt: "3", address: { street: "Rua das Flores", number: "100", district: "Centro", cityCode: "3550308", cityName: "São Paulo", uf: "SP", zip: "01001000", phone: "1133334444" } },
  rntrc: "12345678",
  series: 1,
  number: 7,
  cCT: "48151623",
  issuedAt: "2026-12-15T13:00:00Z",
  cfop: "6353",
  natOp: "PRESTACAO DE SERVICO DE TRANSPORTE",
  start: { cityCode: "3550308", cityName: "São Paulo", uf: "SP" },
  end: { cityCode: "3304557", cityName: "Rio de Janeiro", uf: "RJ" },
  sender: party("06990590000123", "Remetente <Têxtil> SA", ["3550308", "São Paulo", "SP"], "110042490114"),
  recipient: party("33000167000101", "Destinatário Ltda", ["3304557", "Rio de Janeiro", "RJ"], "81281112"),
  taker: "0",
  serviceTotal: 150000,
  receivable: 150000,
  components: [{ name: "FRETE PESO", value: 140000 }, { name: "PEDAGIO", value: 10000 }],
  icms: { cst: "00", rateBps: 1200, base: 150000, value: 18000 },
  ibsCbs: null,
  cargo: { value: 2500000, product: "TECIDOS", measures: [{ unit: "01", type: "PESO BRUTO", qty: 1200500 }] },
  nfeKeys: [nfeKey(5), nfeKey(6)],
  billing: { number: "7", installments: [{ number: "001", dueDate: "2027-01-14", amount: 150000 }] },
  observations: "Entrega agendada",
  respTec: { cnpj: CNPJ, contact: "Suporte", email: "suporte@example.com", phone: "1133334444" },
  ...over,
});

function signedCte(i = input()) {
  const b = buildCteXml(i);
  return { ...b, xml: withCteQrCode(signXml(b.xml, "infCte", b.id, cred, CTE_NS), cteQrCode(cteQrBase(i.emitter.address.uf, i.environment), b.accessKey, i.environment)) };
}

describe("CT-e 4.00 — XML (esquema oficial)", () => {
  it("chave: cUF + AAMM + CNPJ + modelo 57 + série + número + tpEmis + cCT + DV", () => {
    const k = cteAccessKey({ uf: "SP", aamm: "2612", cnpj: CNPJ, series: 1, number: 7, tpEmis: 1, cCT: "48151623" });
    expect(k).toHaveLength(44);
    expect(k.slice(0, 20)).toBe("35" + "2612" + CNPJ);
    expect(k.slice(20, 22)).toBe("57");
    expect(k.slice(22, 34)).toBe("001000000007");
    expect(isValidAccessKey(k)).toBe(true);
  });

  it("CT-e assinado valida no XSD oficial (com modal rodoviário à parte); assinatura confere; QR do autorizador da UF", () => {
    const s = signedCte();
    expect(s.dhEmi).toBe("2026-12-15T10:00:00-03:00");
    expect(s.xml).toContain("<modal>01</modal><tpServ>0</tpServ>");
    expect(s.xml).toContain("<indIEToma>1</indIEToma><toma3><toma>0</toma></toma3>");
    expect(s.xml).toContain("<ICMS00><CST>00</CST><vBC>1500.00</vBC><pICMS>12.00</pICMS><vICMS>180.00</vICMS></ICMS00>");
    expect(s.xml).toContain("<infModal versaoModal=\"4.00\"><rodo><RNTRC>12345678</RNTRC></rodo></infModal>");
    expect(s.xml).toContain("<cobr><fat><nFat>7</nFat><vOrig>1500.00</vOrig><vLiq>1500.00</vLiq></fat><dup><nDup>001</nDup><dVenc>2027-01-14</dVenc><vDup>1500.00</vDup></dup></cobr>");
    expect(s.xml).toContain("Transportes Modelo &amp; Cia Ltda");
    // homologação: xNome de remetente e destinatário é a literal oficial (Anexo I, G002/G005 — rejeições 646/649)
    expect(s.xml).toContain(`<rem><CNPJ>06990590000123</CNPJ><IE>110042490114</IE><xNome>${CTE_HOMOLOG_NAME}</xNome>`);
    expect(s.xml).toContain(`<dest><CNPJ>33000167000101</CNPJ><IE>81281112</IE><xNome>${CTE_HOMOLOG_NAME}</xNome>`);
    // produção (só montagem; envio bloqueado): nome real, escapado
    expect(buildCteXml(input({ environment: "producao" })).xml).toContain("<xNome>Remetente &lt;Têxtil&gt; SA</xNome>");
    const qr = s.xml.match(/<qrCodCTe>([^<]+)<\/qrCodCTe>/)![1].replace(/&amp;/g, "&");
    expect(qr).toBe(`https://homologacao.nfe.fazenda.sp.gov.br/CTeConsulta/qrCode?chCTe=${s.accessKey}&tpAmb=2`);
    expect(s.xml.indexOf("</infCte><infCTeSupl>")).toBeGreaterThan(0);
    expect(s.xml.indexOf("</infCTeSupl><Signature")).toBeGreaterThan(0);
    expect(verifySignature(s.xml, certPem)).toBe(true);
    if (hasXmllint) {
      expect(validate(s.xml, "cte_v4.00.xsd")).toBe("ok");
      const rodo = s.xml.match(/<rodo>[\s\S]*<\/rodo>/)![0].replace("<rodo>", `<rodo xmlns="${CTE_NS}">`);
      expect(validate(rodo, "cteModalRodoviario_v4.00.xsd")).toBe("ok");
    }
  });

  it("Simples Nacional, isenção, IBS/CBS e CT-e sem cobrança também validam", () => {
    const sn = signedCte(input({ emitter: { ...input().emitter, crt: "1" }, icms: { cst: "SN" }, billing: null, components: [], observations: null, respTec: null }));
    expect(sn.xml).toContain("<ICMSSN><CST>90</CST><indSN>1</indSN></ICMSSN>");
    expect(sn.xml).not.toContain("<cobr>");
    const isento = signedCte(input({ icms: { cst: "41" }, start: { cityCode: "3550308", cityName: "São Paulo", uf: "SP" }, end: { cityCode: "3509502", cityName: "Campinas", uf: "SP" }, cfop: "5353", recipient: party("33000167000101", "Destinatário Ltda", ["3509502", "Campinas", "SP"], "81281112") }));
    expect(isento.xml).toContain("<ICMS45><CST>41</CST></ICMS45>");
    const ibs = signedCte(input({ ibsCbs: { cst: "000", cClassTrib: "000001", base: 132000, ibsUfRateBps: 10, ibsUf: 132, ibsMunRateBps: 0, ibsMun: 0, cbsRateBps: 90, cbs: 1188 } }));
    expect(ibs.xml).toContain("<IBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib><gIBSCBS><vBC>1320.00</vBC><gIBSUF><pIBSUF>0.1000</pIBSUF><vIBSUF>1.32</vIBSUF></gIBSUF>");
    expect(ibs.xml).toContain("<gCBS><pCBS>0.9000</pCBS><vCBS>11.88</vCBS></gCBS></gIBSCBS></IBSCBS>");
    const red = signedCte(input({ icms: computeIcms(150000, "20", 1200, 3333) }));
    expect(red.xml).toContain("<ICMS20><CST>20</CST><pRedBC>33.33</pRedBC><vBC>1000.05</vBC><pICMS>12.00</pICMS><vICMS>120.01</vICMS></ICMS20>");
    if (hasXmllint) for (const s of [sn, isento, ibs, red]) expect(validate(s.xml, "cte_v4.00.xsd")).toBe("ok");
  });

  it("recusa dados que a SEFAZ rejeitaria, com mensagem clara", () => {
    const bad = (over: Partial<CteInput>) => () => buildCteXml(input(over));
    expect(bad({ cfop: "5353" })).toThrow(/entre UFs começa com 6/);
    expect(bad({ cfop: "6102" })).toThrow(/serviço de transporte/);
    expect(bad({ rntrc: "123" })).toThrow(/RNTRC/);
    expect(bad({ nfeKeys: [] })).toThrow(/ao menos uma NF-e/);
    expect(bad({ nfeKeys: [nfeKey(1), nfeKey(1)] })).toThrow(/mais de uma vez/);
    expect(bad({ components: [{ name: "FRETE", value: 1 }] })).toThrow(/soma dos componentes/);
    expect(bad({ receivable: 999999 })).toThrow(/Valor a receber/);
    expect(bad({ icms: { cst: "SN" } })).toThrow(/só vale para emitente do Simples/);
    expect(bad({ sender: party("11111111111111", "X Y", ["3550308", "São Paulo", "SP"], "110042490114") })).toThrow(/CNPJ ou CPF inválido/);
    expect(bad({ start: { cityCode: "3304557", cityName: "Rio", uf: "SP" } })).toThrow(/não é da UF SP/);
    // tomador não contribuinte em prestação interestadual tributada: partilha (ICMSUFFim) ainda não emitida
    expect(bad({ sender: party(CPF, "Fulano de Tal", ["3550308", "São Paulo", "SP"]) })).toThrow(/partilha do ICMS/);
    expect(bad({ billing: { number: "7", installments: [{ number: "1", dueDate: "2027-01-01", amount: 1 }] } })).toThrow(/soma das parcelas/);
    expect(() => checkCfop("5932", "SP", "SP")).not.toThrow();
    expect(ieIndicator("ISENTO")).toBe("2");
    expect(ieIndicator("110.042.490.114")).toBe("1");
    expect(ieIndicator(null)).toBe("9");
  });

  it("evento de cancelamento: Id com sequência de 3 dígitos, órgão e CNPJ da chave; valida envelope e parte específica", () => {
    const key = buildCteXml(input()).accessKey;
    const ev = buildCteCancelXml({ accessKey: key, environment: "homologacao", at: "2026-12-15T15:00:00Z", sequence: 1, protocol: "135260000000001", justification: "Valor do frete informado errado" });
    expect(ev.id).toBe(`ID${EV_CTE_CANCEL}${key}001`);
    expect(ev.xml).toContain(`<cOrgao>35</cOrgao><tpAmb>2</tpAmb><CNPJ>${CNPJ}</CNPJ>`);
    const signed = signXml(ev.xml, "infEvento", ev.id, cred, CTE_NS);
    expect(verifySignature(signed, certPem)).toBe(true);
    if (hasXmllint) {
      expect(validate(signed, "eventoCTe_v4.00.xsd")).toBe("ok");
      const inner = signed.match(/<evCancCTe>[\s\S]*<\/evCancCTe>/)![0].replace("<evCancCTe>", `<evCancCTe xmlns="${CTE_NS}">`);
      expect(validate(inner, "evCancCTe_v4.00.xsd")).toBe("ok");
    }
    expect(() => buildCteCancelXml({ accessKey: key, environment: "homologacao", at: new Date(), sequence: 1, protocol: "135260000000001", justification: "curta" })).toThrow(/15 a 255/);
    expect(() => buildCteCancelXml({ accessKey: nfeKey(1), environment: "homologacao", at: new Date(), sequence: 1, protocol: "135260000000001", justification: "x".repeat(20) })).toThrow(CteXmlError);
  });

  it("consulta e status validam; endereços da tabela oficial por UF; produção bloqueada", () => {
    if (hasXmllint) {
      expect(validate(buildCteConsSitXml(buildCteXml(input()).accessKey, "homologacao"), "consSitCTe_v4.00.xsd")).toBe("ok");
      expect(validate(buildCteStatusXml("homologacao", "SP"), "consStatServCTe_v4.00.xsd")).toBe("ok");
    }
    expect(cteAuthorizer("SP")).toBe("SP");
    expect(cteAuthorizer("PE")).toBe("SVSP");
    expect(cteAuthorizer("SC")).toBe("SVRS");
    const ep = cteEndpoint("SP", "homologacao", "CTeRecepcaoSincV4");
    expect(ep.url).toBe("https://homologacao.nfe.fazenda.sp.gov.br/CTeWS/WS/CTeRecepcaoSincV4.asmx");
    expect(ep.ns).toBe("http://www.portalfiscal.inf.br/cte/wsdl/CTeRecepcaoSincV4");
    expect(ep.action).toBe("http://www.portalfiscal.inf.br/cte/wsdl/CTeRecepcaoSincV4/cteRecepcao");
    expect(cteEndpoint("SC", "producao", "CTeRecepcaoEventoV4").url).toBe("https://cte.svrs.rs.gov.br/ws/CTeRecepcaoEventoV4/CTeRecepcaoEventoV4.asmx");
    expect(CTE_ENDPOINTS_SOURCE.source).toContain("cte.fazenda.gov.br");
    expect(CTE_ENDPOINTS_SOURCE.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(CTE_PRODUCTION_RELEASED).toBe(false);
    expect(() => new SefazCteProvider("producao", "SP", async () => ({ keyPem: "", certPem: "" }))).toThrow(/produção ainda não liberado/);
  });
});

// ───────────────────────────── fluxo no ERP

let store: MemoryStore;
let refs: DemoRefs;
let admin: Ctx;
let clock: Date;

const noActions = (c: Ctx): Ctx => ({ ...c, user: { ...c.user, isAdmin: false, actions: [] } as Ctx["user"] });

async function customer(name: string, doc: string, city: [string, string, string], ie?: string) {
  return store.create(
    "customers",
    { companyId: admin.companyId, personType: doc.length === 14 ? "PJ" : "PF", doc, name, ie: ie ?? null, status: "active", addresses: [{ main: true, street: "Rua das Palmeiras", number: "50", district: "Centro", cityCode: city[0], cityName: city[1], uf: city[2], zip: "20000000" }] },
    newId(),
  );
}

async function parties() {
  const s = await customer("Têxtil Remetente SA", "11444777000161", ["3550308", "São Paulo", "SP"], "110042490114");
  const d = await customer("Loja Destino Ltda", "34028316000103", ["3304557", "Rio de Janeiro", "RJ"], "81281112");
  return { s, d };
}

const draftInput = (s: any, d: any, over: Record<string, any> = {}) => ({ senderId: s.id, recipientId: d.id, taker: "0" as const, serviceTotal: 150000, cargoValue: 2500000, product: "TECIDOS", weightMilli: 1200500, nfeKeys: [nfeKey(5), nfeKey(6)], ...over });

beforeEach(async () => {
  store = freshStore();
  refs = await seedBase(store);
  admin = await refs.ctxFor("admin", "matriz");
  clock = new Date("2026-12-15T13:00:00Z");
  setCteDepsForTests({ now: () => clock });
  // transportadora do regime normal (ICMS 00) com RNTRC configurado
  await store.update("companies", admin.companyId, { regime: "normal", crt: "3" });
  await setSetting(store, admin.companyId, refs.branches.matriz.id, CTE_SETTINGS_KEY, { provider: "simulated", series: 1, rntrc: "12345678" });
});

afterEach(() => setCteDepsForTests({}));

describe("CT-e no ERP — Simulação", () => {
  it("rascunho do cadastro de clientes; emite; título a receber contra o tomador; auditoria sem XML", async () => {
    const { s, d } = await parties();
    const draft = await createCteDraft(admin, draftInput(s, d));
    expect(draft.status).toBe("draft");
    expect(draft.cfop).toBe("6353");
    expect(draft.icms).toEqual({ cst: "00", rateBps: 1200, base: 150000, value: 18000 });
    expect(draft.dueDate).toBe("2027-01-14");
    expect(draft.takerName).toBe("Têxtil Remetente SA");
    // a mesma NF-e não entra em outro CT-e vivo
    await expect(createCteDraft(admin, draftInput(s, d, { nfeKeys: [nfeKey(5)] }))).rejects.toThrow(/já está no CT-e/);

    const issued = await issueCte(admin, draft.id, { createReceivable: true });
    expect(issued.status).toBe("authorized");
    expect(issued.number).toBe(1);
    expect(isValidAccessKey(issued.accessKey)).toBe(true);
    expect(issued.accessKey.slice(20, 22)).toBe("57");
    expect(issued.protocol).toMatch(/^9\d{14}$/);
    const xml = (await readFile(admin, issued.xmlFileId))!.data.toString("utf8");
    expect(xml).toContain("SIMULACAO - SEM VALOR FISCAL");
    expect(xml).toContain(`<chave>${nfeKey(5)}</chave>`);
    // simulação nunca gera título a receber (não há receita real)
    expect(issued.titleId ?? null).toBeNull();
    expect(issued.titleNote).toMatch(/Simulação/);

    const logs = JSON.stringify(await listAll(store, "audit_logs", {}));
    expect(logs).toContain("cte.create");
    expect(logs).toContain("cte.issue");
    expect(logs).not.toContain("<CTe");
    expect(logs).not.toContain("<infCte");
    expect((await listCte(admin)).map((x) => x.id)).toEqual([draft.id]);
  });

  it("cancelamento em até 7 dias; não cancela quando o CT-e está em MDF-e; descartar só rascunho", async () => {
    const { s, d } = await parties();
    const c = await issueCte(admin, (await createCteDraft(admin, draftInput(s, d))).id);
    await expect(discardCteDraft(admin, c.id)).rejects.toThrow(/descartados/);
    await expect(cancelCte(admin, c.id, "curta")).rejects.toThrow(/15 a 255/);
    // MDF-e (rascunho) com o CT-e: a SEFAZ veda o cancelamento (regra Q15)
    const m = await store.create("mdfe_documents", { companyId: admin.companyId, branchId: refs.branches.matriz.id, status: "draft", unloading: [{ cityCode: "3304557", cityName: "Rio de Janeiro", nfeKeys: [], cteKeys: [c.accessKey] }] }, newId());
    await expect(cancelCte(admin, c.id, "Frete cobrado em duplicidade")).rejects.toThrow(/está no MDF-e/);
    await store.update("mdfe_documents", m.id, { status: "discarded" });
    clock = new Date(clock.getTime() + 169 * 3600000);
    await expect(cancelCte(admin, c.id, "Frete cobrado em duplicidade")).rejects.toThrow(/Prazo de cancelamento/);
    clock = new Date(clock.getTime() - 2 * 3600000);
    const x = await cancelCte(admin, c.id, "Frete cobrado em duplicidade");
    expect(x.status).toBe("cancelled");
    const { events } = await getCte(admin, c.id);
    expect(events.map((e) => [e.type, e.status])).toEqual([["110111", "registered"]]);
    // depois do cancelamento as NF-e ficam livres para outro CT-e
    expect((await createCteDraft(admin, draftInput(s, d, { nfeKeys: [nfeKey(5)] }))).status).toBe("draft");
  });

  it("tomador destinatário, Simples Nacional, componentes, volumes e IBS/CBS com a adesão à reforma", async () => {
    const { s, d } = await parties();
    await store.update("companies", admin.companyId, { regime: "simples", crt: "1" });
    const sn = await createCteDraft(admin, draftInput(s, d, { taker: "3", components: [{ name: "FRETE PESO", value: 140000 }, { name: "PEDAGIO", value: 10000 }], volumes: 12 }));
    expect(sn.icms).toEqual({ cst: "SN" });
    expect(sn.takerName).toBe("Loja Destino Ltda");
    expect(sn.measures).toEqual([{ unit: "01", type: "PESO BRUTO", qty: 1200500 }, { unit: "03", type: "VOLUMES", qty: 12000 }]);
    await expect(createCteDraft(admin, draftInput(s, d, { nfeKeys: [nfeKey(9)], components: [{ name: "FRETE", value: 1 }] }))).rejects.toThrow(/soma dos componentes/);

    // reforma: recurso ligado + adesão vigente → grupo IBSCBS com as alíquotas de teste (base = frete − ICMS)
    await store.update("companies", admin.companyId, { regime: "normal", crt: "3" });
    await setSetting(store, admin.companyId, null, `feature.${REFORM_FEATURE}`, true);
    const cfg = await getFiscalConfig(store, admin.companyId, refs.branches.matriz.id);
    await store.update("fiscal_configs", cfg!.id, { reformAdherence: true, reformAdherenceFrom: "2026-01-01" });
    const r = await issueCte(admin, (await createCteDraft(admin, draftInput(s, d, { nfeKeys: [nfeKey(10)] }))).id);
    expect(r.ibsCbs).toMatchObject({ cst: "000", cClassTrib: "000001", base: 132000, ibsUf: 132, cbs: 1188 });
    const xml = (await readFile(admin, r.xmlFileId))!.data.toString("utf8");
    expect(xml).toContain("<IBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib>");
  });

  it("permissões próprias: sem elas não configura, não monta, não emite nem cancela", async () => {
    const { s, d } = await parties();
    const op = noActions(await refs.ctxFor("admin", "matriz"));
    await expect(saveCteSettings(op, { provider: "simulated", series: 1, rntrc: "12345678" })).rejects.toThrow();
    await expect(createCteDraft(op, draftInput(s, d))).rejects.toThrow();
    const c = await issueCte(admin, (await createCteDraft(admin, draftInput(s, d))).id);
    await expect(issueCte(op, c.id)).rejects.toThrow();
    await expect(cancelCte(op, c.id, "Frete cobrado em duplicidade")).rejects.toThrow();
  });

  it("configuração: RNTRC obrigatório, CFOP de transporte, SEFAZ exige certificado; sem RNTRC o rascunho é recusado", async () => {
    await expect(saveCteSettings(admin, { provider: "simulated", series: 1, rntrc: "12" })).rejects.toThrow(/RNTRC/);
    await expect(saveCteSettings(admin, { provider: "simulated", series: 1, rntrc: "12345678", cfopIntra: "5102" })).rejects.toThrow(/CFOP padrão/);
    await expect(saveCteSettings(admin, { provider: "sefaz", series: 1, rntrc: "12345678" })).rejects.toThrow(/certificado A1/);
    expect((await saveCteSettings(admin, { provider: "simulated", series: 2, rntrc: "isento" })).rntrc).toBe("ISENTO");
    await setSetting(store, admin.companyId, refs.branches.matriz.id, CTE_SETTINGS_KEY, { provider: "simulated", series: 1, rntrc: "" });
    const { s, d } = await parties();
    await expect(createCteDraft(admin, draftInput(s, d))).rejects.toThrow(/RNTRC/);
  });
});

describe("CT-e no ERP — ajustes da revisão", () => {
  it("chaves coladas como no DANFE (grupos de 4) são lidas; linha incompleta é erro", () => {
    const k1 = nfeKey(5);
    const spaced = k1.replace(/(\d{4})/g, "$1 ").trim();
    expect(parseNfeKeys(`${spaced}\n${nfeKey(6)}`)).toEqual([k1, nfeKey(6)]);
    expect(() => parseNfeKeys(`${k1}\n1234 5678`)).toThrow(/8 dígitos/);
  });

  it("MDF-e encerrado com o CT-e também impede o cancelamento (só o cancelamento do MDF-e libera)", async () => {
    const { s, d } = await parties();
    const c = await issueCte(admin, (await createCteDraft(admin, draftInput(s, d))).id);
    const m = await store.create("mdfe_documents", { companyId: admin.companyId, branchId: refs.branches.matriz.id, status: "closed", unloading: [{ cityCode: "3304557", cityName: "Rio de Janeiro", nfeKeys: [], cteKeys: [c.accessKey] }] }, newId());
    await expect(cancelCte(admin, c.id, "Frete cobrado em duplicidade")).rejects.toThrow(/está no MDF-e/);
    await store.update("mdfe_documents", m.id, { status: "cancelled" });
    expect((await cancelCte(admin, c.id, "Frete cobrado em duplicidade")).status).toBe("cancelled");
  });

  it("indicador de IE do cadastro: isento sem número vai como ISENTO (indIEToma 2)", async () => {
    const s = await customer("Associação Isenta", "11444777000161", ["3550308", "São Paulo", "SP"]);
    await store.update("customers", s.id, { ieIndicator: "2" });
    const d = await customer("Loja Destino Ltda", "34028316000103", ["3304557", "Rio de Janeiro", "RJ"], "81281112");
    const draft = await createCteDraft(admin, draftInput(s, d));
    expect(draft.sender.ie).toBe("ISENTO");
    const c = await issueCte(admin, draft.id);
    const xml = (await readFile(admin, c.xmlFileId))!.data.toString("utf8");
    expect(xml).toContain("<indIEToma>2</indIEToma>");
  });

  it("rascunho emitido dias depois: vencimento mantém o prazo contado da emissão", async () => {
    const { s, d } = await parties();
    const draft = await createCteDraft(admin, draftInput(s, d, { dueDate: "2026-12-20" }));
    clock = new Date("2026-12-28T13:00:00Z");
    const c = await issueCte(admin, draft.id);
    expect(c.dueDate).toBe("2027-01-02");
  });
});

describe("CT-e no ERP — SEFAZ direto (transporte falso)", () => {
  const calls: Array<{ url: string; body: string; contentType: string }> = [];
  let reply: (url: string, body: string) => string;
  const transport: SoapTransport = {
    async post(url, body, contentType) {
      calls.push({ url, body, contentType });
      return { status: 200, text: `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><cteResultMsg xmlns="x">${reply(url, body)}</cteResultMsg></soap:Body></soap:Envelope>` };
    },
  };
  const prot = (key: string, cStat = "100", motivo = "Autorizado o uso do CT-e") =>
    `<retCTe xmlns="${CTE_NS}" versao="4.00"><tpAmb>2</tpAmb><cUF>35</cUF><verAplic>SP</verAplic><cStat>${cStat === "100" ? "100" : cStat}</cStat><xMotivo>${motivo}</xMotivo><protCTe versao="4.00"><infProt><tpAmb>2</tpAmb><verAplic>SP</verAplic><chCTe>${key}</chCTe><dhRecbto>2026-12-15T10:00:05-03:00</dhRecbto>${cStat === "100" ? "<nProt>135260000000123</nProt>" : ""}<cStat>${cStat}</cStat><xMotivo>${motivo}</xMotivo></infProt></protCTe></retCTe>`;
  const sentXml = (body: string) => gunzipSync(Buffer.from(body.match(/<cteDadosMsg[^>]*>([^<]+)<\/cteDadosMsg>/)![1], "base64")).toString("utf8");
  const keyOf = (body: string) => sentXml(body).match(/Id="CTe(\d{44})"/)![1];
  const consOk = (key: string) => `<retConsSitCTe xmlns="${CTE_NS}" versao="4.00"><tpAmb>2</tpAmb><verAplic>SP</verAplic><cStat>100</cStat><xMotivo>Autorizado</xMotivo><cUF>35</cUF>${prot(key).match(/<protCTe[\s\S]*<\/protCTe>/)![0]}</retConsSitCTe>`;

  beforeEach(async () => {
    calls.length = 0;
    setCteDepsForTests({ now: () => clock, transport, credentials: cred });
    await setSetting(store, admin.companyId, refs.branches.matriz.id, CTE_SETTINGS_KEY, { provider: "sefaz", series: 3, rntrc: "12345678" });
  });

  it("envia GZip+Base64 ao autorizador da UF; autorizado grava cteProc; título a receber gerado e cancelado junto", async () => {
    // produção ainda bloqueada: o teste libera o título em homologação para conferir o fluxo do Contas a receber
    setCteDepsForTests({ now: () => clock, transport, credentials: cred, titleInHomologation: true });
    const { s, d } = await parties();
    const draft = await createCteDraft(admin, draftInput(s, d));
    reply = (_url, body) => {
      const xml = sentXml(body);
      expect(verifySignature(xml, certPem)).toBe(true);
      if (hasXmllint) expect(validate(xml, "cte_v4.00.xsd")).toBe("ok");
      return prot(keyOf(body));
    };
    const c = await issueCte(admin, draft.id, { createReceivable: true });
    expect(calls[0].url).toBe("https://homologacao.nfe.fazenda.sp.gov.br/CTeWS/WS/CTeRecepcaoSincV4.asmx");
    expect(calls[0].contentType).toContain('action="http://www.portalfiscal.inf.br/cte/wsdl/CTeRecepcaoSincV4/cteRecepcao"');
    expect(calls[0].body).toContain('<cteDadosMsg xmlns="http://www.portalfiscal.inf.br/cte/wsdl/CTeRecepcaoSincV4">');
    expect(c.status).toBe("authorized");
    expect(c.series).toBe(3);
    expect(c.protocol).toBe("135260000000123");
    const xml = (await readFile(admin, c.xmlFileId))!.data.toString("utf8");
    expect(xml.startsWith(`<cteProc xmlns="${CTE_NS}" versao="4.00"><CTe`)).toBe(true);
    if (hasXmllint) expect(validate(xml, "procCTe_v4.00.xsd")).toBe("ok");
    // título a receber do frete, contra o tomador (remetente), no vencimento do rascunho
    const title = await store.get("titles", c.titleId);
    expect(title).toMatchObject({ kind: "receivable", partyId: s.id, total: 150000, originType: "cte", originId: c.id, status: "open" });
    const inst = (await listAll(store, "installments", { filters: [["eq", "titleId", c.titleId]] }))[0];
    expect(inst.dueDate).toBe("2027-01-14");

    reply = (url, body) => {
      expect(url).toContain("/CTeRecepcaoEventoV4");
      expect(body).toContain("<eventoCTe");
      const id = body.match(/Id="(ID\d+)"/)![1];
      return `<retEventoCTe xmlns="${CTE_NS}" versao="4.00"><infEvento><tpAmb>2</tpAmb><verAplic>SP</verAplic><cOrgao>35</cOrgao><cStat>135</cStat><xMotivo>Evento registrado e vinculado a CT-e</xMotivo><chCTe>${c.accessKey}</chCTe><tpEvento>${id.slice(2, 8)}</tpEvento><xEvento>Cancelamento</xEvento><nSeqEvento>1</nSeqEvento><dhRegEvento>2026-12-15T10:10:00-03:00</dhRegEvento><nProt>135260000000999</nProt></infEvento></retEventoCTe>`;
    };
    const x = await cancelCte(admin, c.id, "Frete cobrado em duplicidade");
    expect(x.status).toBe("cancelled");
    expect((await store.get("titles", c.titleId))!.status).toBe("cancelled");
    const ev = (await listAll(store, "cte_events", {}))[0];
    const evXml = (await readFile(admin, ev.xmlFileId))!.data.toString("utf8");
    if (hasXmllint) expect(validate(evXml, "procEventoCTe_v4.00.xsd")).toBe("ok");
  });

  it("rejeição: mostra o motivo e permite reenviar com o mesmo número", async () => {
    const { s, d } = await parties();
    const draft = await createCteDraft(admin, draftInput(s, d));
    reply = (_u, body) => prot(keyOf(body), "478", "Rejeição: CFOP inválido");
    const r = await issueCte(admin, draft.id);
    expect(r.status).toBe("rejected");
    expect(r.statusMessage).toContain("CFOP");
    reply = (_u, body) => prot(keyOf(body));
    const ok = await issueCte(admin, draft.id);
    expect(ok.status).toBe("authorized");
    expect(ok.number).toBe(r.number);
  });

  it("duplicidade (204) recupera o protocolo pela consulta; 539 fica “sem resposta” e não pode ser descartado", async () => {
    const { s, d } = await parties();
    const draft = await createCteDraft(admin, draftInput(s, d));
    let key = "";
    reply = (url, body) => {
      if (url.includes("CTeRecepcaoSinc")) {
        key = keyOf(body);
        return prot(key, "204", "Rejeição: Duplicidade de CT-e [nProt:135260000000123]");
      }
      expect(url).toContain("CTeConsultaV4");
      return consOk(key);
    };
    const c = await issueCte(admin, draft.id);
    expect(c.status).toBe("authorized");
    expect(c.protocol).toBe("135260000000123");

    const d2 = await createCteDraft(admin, draftInput(s, d, { nfeKeys: [nfeKey(20)] }));
    reply = (_u, body) => prot(keyOf(body), "539", "Rejeição: Duplicidade de CT-e, com diferença na Chave de Acesso");
    const u = await issueCte(admin, d2.id);
    expect(u.status).toBe("unknown");
    await expect(discardCteDraft(admin, d2.id)).rejects.toThrow(/descartados/);
    await expect(issueCte(admin, d2.id)).rejects.toThrow(/Consultar/);
  });

  it("sem resposta: consulta pela chave com o XML exatamente como foi enviado; 403 permite corrigir e reenviar", async () => {
    const { s, d } = await parties();
    const draft = await createCteDraft(admin, draftInput(s, d));
    let sent = "";
    setCteDepsForTests({ now: () => clock, credentials: cred, transport: { post: async (_u, body) => { sent = sentXml(body); throw new SoapTransportError("Tempo esgotado", true, false); } } });
    const u = await issueCte(admin, draft.id);
    expect(u.status).toBe("unknown");
    clock = new Date(clock.getTime() + 3600000);
    setCteDepsForTests({ now: () => clock, credentials: cred, transport });
    reply = () => consOk(u.accessKey);
    const c = await consultCte(admin, draft.id);
    expect(c.status).toBe("authorized");
    const xml = (await readFile(admin, c.xmlFileId))!.data.toString("utf8");
    expect(xml).toContain(sent.match(/<SignatureValue>([^<]+)</)![1]);
    expect(xml).toContain(sent.match(/<dhEmi>[^<]+</)![0]);

    const d2 = await createCteDraft(admin, draftInput(s, d, { nfeKeys: [nfeKey(30)] }));
    setCteDepsForTests({ now: () => clock, credentials: cred, transport: { post: async () => ({ status: 403, text: "Forbidden" }) } });
    await expect(issueCte(admin, d2.id)).rejects.toThrow(/403/);
    expect((await getCte(admin, d2.id)).doc.status).toBe("rejected");
  });

  it("dois cliques em “emitir” ao mesmo tempo: só um transmite", async () => {
    const { s, d } = await parties();
    const draft = await createCteDraft(admin, draftInput(s, d));
    reply = (_u, body) => prot(keyOf(body));
    const res = await Promise.allSettled([issueCte(admin, draft.id), issueCte(admin, draft.id)]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(calls.filter((c) => c.url.includes("CTeRecepcaoSinc"))).toHaveLength(1);
  });

  it("homologação real não lança título a receber (sem valor fiscal)", async () => {
    const { s, d } = await parties();
    reply = (_u, body) => prot(keyOf(body));
    const c = await issueCte(admin, (await createCteDraft(admin, draftInput(s, d))).id, { createReceivable: true });
    expect(c.status).toBe("authorized");
    expect(c.titleId ?? null).toBeNull();
    expect(c.titleNote).toMatch(/Homologação/);
  });

  it("539 com a chave de uma tentativa anterior: recupera essa chave e o protocolo pela consulta", async () => {
    const { s, d } = await parties();
    const draft = await createCteDraft(admin, draftInput(s, d));
    // 1ª tentativa sem resposta no fim do mês; consulta cedo demais dá 217 e libera o reenvio
    setCteDepsForTests({ now: () => clock, credentials: cred, transport: { post: async () => { throw new SoapTransportError("Tempo esgotado", true, false); } } });
    const first = await issueCte(admin, draft.id);
    const firstKey = first.accessKey;
    setCteDepsForTests({ now: () => clock, credentials: cred, transport });
    reply = () => `<retConsSitCTe xmlns="${CTE_NS}" versao="4.00"><tpAmb>2</tpAmb><verAplic>SP</verAplic><cStat>217</cStat><xMotivo>Rejeição: CT-e não consta na base de dados da SEFAZ</xMotivo><cUF>35</cUF></retConsSitCTe>`;
    expect((await consultCte(admin, draft.id)).status).toBe("rejected");
    // reenvio no mês seguinte: chave nova (outro AAMM); a SEFAZ já tinha autorizado a primeira → 539 com a chave dela
    clock = new Date("2027-01-02T13:00:00Z");
    reply = (_u, body) => prot(keyOf(body), "539", `Rejeição: Duplicidade de CT-e, com diferença na Chave de Acesso [chCTe:${firstKey}][nProt:135260000000777][dhAut:2026-12-15T10:00:10-03:00]`);
    const u = await issueCte(admin, draft.id);
    expect(u.status).toBe("unknown");
    expect(u.accessKey).toBe(firstKey);
    expect(u.number).toBe(first.number);
    reply = () => consOk(firstKey);
    const ok = await consultCte(admin, draft.id);
    expect(ok.status).toBe("authorized");
    expect(ok.issuedAt.slice(0, 10)).toBe("2026-12-15");
    const xml = (await readFile(admin, ok.xmlFileId))!.data.toString("utf8");
    expect(xml).toContain(`Id="CTe${firstKey}"`);
    if (hasXmllint) expect(validate(xml, "procCTe_v4.00.xsd")).toBe("ok");
  });

  it("539 com chave que não é deste CT-e: número queimado e o próximo envio usa número novo", async () => {
    const { s, d } = await parties();
    const draft = await createCteDraft(admin, draftInput(s, d));
    reply = (_u, body) => prot(keyOf(body), "539", `Rejeição: Duplicidade de CT-e, com diferença na Chave de Acesso [chCTe:${"3".repeat(44)}][nProt:135260000000001]`);
    const r = await issueCte(admin, draft.id);
    expect(r.status).toBe("rejected");
    expect(r.number ?? null).toBeNull();
    expect(r.burnedNumbers).toEqual([1]);
    reply = (_u, body) => prot(keyOf(body));
    const ok = await issueCte(admin, draft.id);
    expect(ok.status).toBe("authorized");
    expect(ok.number).toBe(2);
  });

  it("consulta e descarte esperam a transmissão em andamento (outra aba)", async () => {
    const { s, d } = await parties();
    const draft = await createCteDraft(admin, draftInput(s, d));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    setCteDepsForTests({ now: () => clock, credentials: cred, transport: { post: async (url, body, ct) => { await gate; return transport.post(url, body, ct); } } });
    reply = (_u, body) => prot(keyOf(body));
    const sending = issueCte(admin, draft.id);
    for (let i = 0; i < 50 && (await getCte(admin, draft.id)).doc.status !== "unknown"; i++) await new Promise((r) => setTimeout(r, 10));
    await expect(consultCte(admin, draft.id)).rejects.toThrow(/sendo transmitido/);
    release();
    expect((await sending).status).toBe("authorized");
  });
});
