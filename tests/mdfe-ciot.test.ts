import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { listAll, newId } from "@/lib/db";
import type { Ctx } from "@/lib/core/ctx";
import type { MemoryStore } from "@/lib/db/memory-store";
import { setSetting } from "@/lib/core/settings";
import { buildAccessKey } from "@/domain/fiscal/sefaz/access-key";
import { MDFE_NS, MdfeXmlError, buildMdfeXml, mdfeQrCode, withQrCode, type MdfeInput } from "@/domain/transport/mdfe-xml";
import { loadPfx, signXml, type SigningCredentials } from "@/domain/fiscal/sefaz/sign";
import { emitterPfx, makeCa } from "./sefaz-support";
import { saveDriver, saveVehicle } from "@/domain/transport/fleet";
import { cancelCiot, createCiotDraft, declareCiot, setCiotDepsForTests, type CiotDraftInput } from "@/domain/transport/ciot";
import { createMdfeDraft, discardMdfeDraft, issueMdfe, setMdfeDepsForTests } from "@/domain/transport/mdfe";
import { CTE_SETTINGS_KEY } from "@/domain/transport/cte";

/**
 * MDF-e com CIOT (fase 6): veículo de terceiro na carga própria (tpTransp + proprietário) e MDF-e da transportadora
 * a partir de CT-e (tpEmit 1). Regras do MOC 3.00b Anexo I (F14–F20, F54–F66, F91/F92, F101, F108) e rejeição 684
 * (NT 2026.001). XML conferido contra os esquemas OFICIAIS (o grupo do modal também, em separado).
 */

const XSD_SRC = path.join(__dirname, "fixtures/mdfe/xsd-3.00b");
let xsdDir = "";
let hasXmllint = true;
let cred: SigningCredentials;
const CNPJ = "11222333000181";
const TAC = "52998224725";
const ETC = "34028316000103";
const CPF1 = "11144477735";

beforeAll(() => {
  try {
    execFileSync("xmllint", ["--version"], { stdio: "ignore" });
  } catch {
    hasXmllint = false;
  }
  xsdDir = mkdtempSync(path.join(tmpdir(), "mdfe-ciot-xsd-"));
  cpSync(XSD_SRC, xsdDir, { recursive: true });
  cred = loadPfx(emitterPfx(makeCa(), CNPJ, "senha-teste").pfx, "senha-teste");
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

/** Documento assinado inteiro e o grupo do modal rodoviário (o esquema principal aceita qualquer modal). */
function validateAll(xml: string) {
  if (!hasXmllint) return;
  const b = buildMdfeXml(lastInput!);
  const signed = withQrCode(signXml(b.xml, "infMDFe", b.id, cred, MDFE_NS), mdfeQrCode(b.accessKey, "homologacao"));
  expect(validate(signed, "mdfe_v3.00.xsd")).toBe("ok");
  const rodo = xml.match(/<rodo>[\s\S]*<\/rodo>/)![0].replace("<rodo>", `<rodo xmlns="${MDFE_NS}">`);
  expect(validate(rodo, "mdfeModalRodoviario_v3.00.xsd")).toBe("ok");
}

const nfeKey = (n: number) => buildAccessKey({ cUF: "35", aamm: "2612", cnpj: CNPJ, model: "55", series: 1, number: n, tpEmis: 1, cNF: String(10000000 + n) });
const cteKey = (n: number) => buildAccessKey({ cUF: "35", aamm: "2612", cnpj: CNPJ, model: "57" as "55", series: 1, number: n, tpEmis: 1, cNF: String(20000000 + n) });

const owner = { doc: TAC, rntrc: "12345678", name: "José Motorista", type: "1" as const };
const antt = (over: Partial<NonNullable<MdfeInput["antt"]>> = {}): NonNullable<MdfeInput["antt"]> => ({
  rntrc: null,
  ciot: [{ code: "123456789012", responsibleDoc: CNPJ }],
  contractors: [{ name: "Loja Modelo", doc: CNPJ }],
  payments: [{ name: "Loja Modelo", doc: CNPJ, components: [{ type: "99", value: 350000, description: "Frete" }], contractValue: 350000, installments: [], bank: { pix: "motorista@example.com" } }],
  ...over,
});
const prodPred = { cargoType: "05", product: "Mercadorias diversas", lotacao: { loadZip: "01001000", unloadZip: "20000000" } };

let lastInput: MdfeInput | null = null;
const base = (over: Partial<MdfeInput> = {}): MdfeInput => (lastInput = {
  environment: "homologacao",
  emitter: { cnpj: CNPJ, ie: "110042490114", name: "Loja Modelo & Cia Ltda", tradeName: "Loja Modelo", address: { street: "Rua das Flores", number: "100", district: "Centro", cityCode: "3550308", cityName: "São Paulo", uf: "SP", zip: "01001000" } },
  series: 1,
  number: 7,
  cMDF: "48151623",
  issuedAt: "2026-12-15T13:00:00Z",
  ufStart: "SP",
  ufEnd: "RJ",
  loading: [{ cityCode: "3550308", cityName: "São Paulo" }],
  route: [],
  vehicle: { plate: "ABC1D23", tareKg: 3000, capacityKg: 5000, bodyType: "01", cargoBody: "02", uf: "SP", owner },
  trailers: [],
  drivers: [{ name: "José Motorista", cpf: TAC }],
  unloading: [{ cityCode: "3304557", cityName: "Rio de Janeiro", nfeKeys: [nfeKey(10)] }],
  tpTransp: "2",
  antt: antt(),
  prodPred,
  insurance: [],
  cargoValue: 1000000,
  weightUnit: "01",
  weight: 12000000,
  ...over,
});

describe("MDF-e com CIOT — XML (esquemas oficiais e regras do MOC)", () => {
  it("carga própria com veículo de TAC: tpTransp 2, proprietário, infANTT (CIOT, contratante, Pix) e produto predominante — valida no XSD", () => {
    const { xml } = buildMdfeXml(base());
    expect(xml).toContain("<tpEmit>2</tpEmit><tpTransp>2</tpTransp><mod>58</mod>");
    expect(xml).toContain(`<rodo><infANTT><infCIOT><CIOT>123456789012</CIOT><CNPJ>${CNPJ}</CNPJ></infCIOT><infContratante><xNome>Loja Modelo</xNome><CNPJ>${CNPJ}</CNPJ></infContratante>`);
    expect(xml).toContain("<Comp><tpComp>99</tpComp><vComp>3500.00</vComp><xComp>Frete</xComp></Comp><vContrato>3500.00</vContrato><indPag>0</indPag><infBanc><PIX>motorista@example.com</PIX></infBanc>");
    expect(xml).toContain(`<prop><CPF>${TAC}</CPF><RNTRC>12345678</RNTRC><xNome>José Motorista</xNome><tpProp>1</tpProp></prop><condutor>`);
    expect(xml).toContain("<prodPred><tpCarga>05</tpCarga><xProd>Mercadorias diversas</xProd><infLotacao><infLocalCarrega><CEP>01001000</CEP></infLocalCarrega><infLocalDescarrega><CEP>20000000</CEP></infLocalDescarrega></infLotacao></prodPred><tot>");
    validateAll(xml);
  });

  it("pagamento a prazo com adiantamento e conta bancária; ETC (CNPJ) com tpTransp 1 e tpProp 2 — valida no XSD", () => {
    const pay = { name: null, doc: CNPJ, components: [{ type: "99" as const, value: 300000 }, { type: "01" as const, value: 50000 }], contractValue: 350000, installments: [{ number: 1, dueDate: "2026-12-20", value: 150000 }, { number: 2, dueDate: "2027-01-20", value: 100000 }], advance: 100000, bank: { bank: "001", agency: "1234-5" } };
    const { xml } = buildMdfeXml(base({ tpTransp: "1", vehicle: { ...base().vehicle, owner: { doc: ETC, rntrc: "87654321", name: "Transportes ETC Ltda", type: "2" } }, antt: antt({ payments: [pay] }), unloading: [{ cityCode: "3304557", cityName: "Rio de Janeiro", nfeKeys: [nfeKey(10), nfeKey(11)] }], prodPred: { cargoType: "05", product: "Mercadorias diversas", ncm: "73" } }));
    expect(xml).toContain("<indPag>1</indPag><vAdiant>1000.00</vAdiant><infPrazo><nParcela>001</nParcela><dVenc>2026-12-20</dVenc><vParcela>1500.00</vParcela></infPrazo><infPrazo><nParcela>002</nParcela>");
    expect(xml).toContain("<infBanc><codBanco>001</codBanco><codAgencia>1234-5</codAgencia></infBanc>");
    expect(xml).toContain(`<prop><CNPJ>${ETC}</CNPJ><RNTRC>87654321</RNTRC><xNome>Transportes ETC Ltda</xNome><tpProp>2</tpProp></prop>`);
    expect(xml).not.toContain("infLotacao");
    validateAll(xml);
  });

  it("transportadora (tpEmit 1) com CT-e e veículo próprio: RNTRC, CIOT, contratante = tomador, seguro completo — valida no XSD", () => {
    const { xml } = buildMdfeXml(
      base({
        tpEmit: "1",
        tpTransp: null,
        vehicle: { ...base().vehicle, owner: null },
        unloading: [{ cityCode: "3304557", cityName: "Rio de Janeiro", nfeKeys: [], cteKeys: [cteKey(1), cteKey(2)] }],
        antt: antt({ rntrc: "12345678", contractors: [{ name: "Cliente A", doc: ETC }], payments: [] }),
        prodPred: { cargoType: "05", product: "Mercadorias diversas" },
        insurance: [{ responsible: "1", insurerName: "Seguradora Exemplo", insurerCnpj: CNPJ, policy: "APL-1", endorsements: ["AV-1"] }],
      }),
    );
    expect(xml).toContain("<tpEmit>1</tpEmit><mod>58</mod>");
    expect(xml).toContain("<infANTT><RNTRC>12345678</RNTRC><infCIOT>");
    expect(xml).toContain(`<infMunDescarga><cMunDescarga>3304557</cMunDescarga><xMunDescarga>Rio de Janeiro</xMunDescarga><infCTe><chCTe>${cteKey(1)}</chCTe></infCTe>`);
    expect(xml).toContain("<tot><qCTe>2</qCTe><vCarga>");
    expect(xml).not.toContain("<qNFe>");
    validateAll(xml);
  });

  it("recusa o que a SEFAZ rejeitaria (684, F14, F15, F18–F20, F54, F55, F58, F62, F64, F65, F66, F91, F108)", () => {
    const bad = (over: Partial<MdfeInput>) => () => buildMdfeXml(base(over));
    expect(bad({ antt: antt({ ciot: [] }) })).toThrow(/684/);
    expect(bad({ antt: null })).toThrow(/684/);
    expect(bad({ prodPred: null })).toThrow(/F54/);
    expect(bad({ prodPred: { cargoType: "05", product: "X" } })).toThrow(/F55/);
    expect(bad({ tpTransp: null })).toThrow(/F18/);
    expect(bad({ tpTransp: "1" })).toThrow(/F18/);
    expect(bad({ vehicle: { ...base().vehicle, owner: { ...owner, doc: ETC } } })).toThrow(/F19/);
    expect(bad({ vehicle: { ...base().vehicle, owner: null } })).toThrow(/F20/);
    expect(bad({ tpTransp: "1", vehicle: { ...base().vehicle, owner: { ...owner, doc: CNPJ, type: "2" } } })).toThrow(/F64/);
    expect(bad({ antt: antt({ contractors: [{ doc: ETC }] }) })).toThrow(/F65/);
    expect(bad({ antt: antt({ contractors: [{ doc: CNPJ }, { doc: CNPJ }] }) })).toThrow(/F66/);
    expect(bad({ antt: antt({ payments: [{ ...antt().payments[0], contractValue: 1 }] }) })).toThrow(/F58/);
    expect(bad({ antt: antt({ payments: [{ ...antt().payments[0], installments: [{ number: 1, dueDate: "2026-12-20", value: 1 }] }] }) })).toThrow(/F62/);
    expect(bad({ antt: antt({ payments: [{ ...antt().payments[0], installments: [{ number: 1, dueDate: "2026-12-01", value: 350000 }] }] }) })).toThrow(/F60/);
    expect(bad({ unloading: [{ cityCode: "3304557", cityName: "Rio de Janeiro", nfeKeys: [nfeKey(10)], cteKeys: [cteKey(1)] }] })).toThrow(/F15/);
    expect(bad({ tpEmit: "1" })).toThrow(/F14/);
    const t1 = { tpEmit: "1" as const, tpTransp: null, vehicle: { ...base().vehicle, owner: null }, unloading: [{ cityCode: "3304557", cityName: "Rio de Janeiro", nfeKeys: [], cteKeys: [cteKey(1), cteKey(2)] }], antt: antt({ contractors: [{ doc: ETC }], payments: [] }), prodPred: { cargoType: "05", product: "X" } };
    expect(bad(t1)).toThrow(/F108/);
    expect(bad({ ...t1, antt: antt({ rntrc: "12345678", contractors: [{ doc: ETC }], payments: [] }) })).toThrow(/F91/);
    // carga própria com veículo próprio continua sem CIOT (nada muda no MDF-e de hoje)
    expect(bad({ tpTransp: null, vehicle: { ...base().vehicle, owner: null }, antt: null, prodPred: null })).not.toThrow();
    expect(bad({ tpTransp: null, vehicle: { ...base().vehicle, owner: null }, antt: null })).toThrow(MdfeXmlError);
  });
});

// ───────────────────────────── no ERP

let store: MemoryStore;
let refs: DemoRefs;
let admin: Ctx;
let clock: Date;

const ciotInput = (over: Partial<CiotDraftInput> = {}): CiotDraftInput => ({
  type: 1,
  contractedDoc: TAC,
  contractedRntrc: "12345678",
  contractedName: "José Motorista",
  recipientDoc: "06990590000123",
  freight: 350000,
  tripStart: "2026-12-16",
  tripEnd: "2026-12-18",
  vehicles: [{ plate: "ABC1D23", axles: 3, kind: "automotor" }],
  routes: [{ origin: { cityCode: "3550308" }, destination: { cityCode: "3304557" }, distanceKm: 430 }],
  cargo: { natureCode: "0001", weightGrams: 12_000_000, typeCode: 5 },
  payments: [{ type: 6, pixKey: "chave-secreta@example.com", creditedDoc: TAC }],
  ...over,
});

async function declared(over: Partial<CiotDraftInput> = {}) {
  const d = await createCiotDraft(admin, ciotInput(over));
  return declareCiot(admin, d.id);
}

async function nfeDoc(n: number, zip = "20000000") {
  return store.create(
    "fiscal_documents",
    {
      companyId: admin.companyId, branchId: refs.branches.matriz.id, model: "nfe", ref: `t-${n}-${newId()}`, status: "authorized", number: n, series: "1", accessKey: nfeKey(n),
      environment: "simulacao", isSimulated: true, issuedAt: clock.toISOString(), authorizedAt: clock.toISOString(),
      recipient: { name: `Cliente ${n}`, doc: "06990590000123", address: { cityCode: "3304557", cityName: "Rio de Janeiro", uf: "RJ", zip } }, recipientName: `Cliente ${n}`,
      totals: { total: 10000 }, total: 10000, transport: { mode: "0", grossWeightKg: 100 },
    },
    newId(),
  );
}

async function cteDoc(n: number, status = "authorized") {
  const party = (name: string, doc: string) => ({ id: newId(), name, doc, address: { street: "Rua A", number: "1", cityCode: "3304557", cityName: "Rio de Janeiro", uf: "RJ", zip: "20000000" } });
  return store.create(
    "cte_documents",
    {
      companyId: admin.companyId, branchId: refs.branches.matriz.id, status, number: n, accessKey: cteKey(n), environment: "simulacao", isSimulated: true,
      start: { cityCode: "3550308", cityName: "São Paulo", uf: "SP" }, end: { cityCode: "3304557", cityName: "Rio de Janeiro", uf: "RJ" },
      sender: party("Remetente SA", CNPJ), recipient: party("Cliente Destino", "06990590000123"), taker: "1",
      cargoValue: 500000, product: "Peças automotivas", measures: [{ unit: "01", type: "PESO BRUTO", qty: 2_500_000 }],
    },
    newId(),
  );
}

async function fleet() {
  const v = await saveVehicle(admin, null, { kind: "traction", plate: "abc-1d23", tareKg: 3000, capacityKg: 5000, bodyType: "01", cargoBody: "02", uf: "SP" });
  const other = await saveVehicle(admin, null, { kind: "traction", plate: "QWE1R23", tareKg: 3000, capacityKg: 5000, bodyType: "01", cargoBody: "02", uf: "SP" });
  const d = await saveDriver(admin, null, { name: "José Motorista", cpf: CPF1 });
  return { v, other, d };
}

beforeEach(async () => {
  store = freshStore();
  refs = await seedBase(store);
  admin = await refs.ctxFor("admin", "matriz");
  clock = new Date("2026-12-15T13:00:00Z");
  setMdfeDepsForTests({ now: () => clock });
  setCiotDepsForTests({ now: () => clock });
});
afterEach(() => {
  setMdfeDepsForTests({});
  setCiotDepsForTests({});
});

describe("MDF-e com CIOT no ERP — Simulação", () => {
  it("carga própria + veículo de TAC: proprietário e pagamento vêm do CIOT; aviso da ANTT nas informações; emite e trava o cancelamento do CIOT", async () => {
    const { v, d } = await fleet();
    const c = await declared();
    const n = await nfeDoc(201);
    const m = await createMdfeDraft(admin, { vehicleId: v.id, driverIds: [d.id], fiscalDocumentIds: [n.id], ciotId: c.id, product: { name: "Mercadorias diversas" } });
    expect(m.tpEmit).toBe("2");
    expect(m.tpTransp).toBe("2");
    expect(m.vehicle.owner).toMatchObject({ doc: TAC, rntrc: "12345678", name: "José Motorista", type: "1" });
    expect(m.antt.ciot).toEqual([{ code: c.ciot, responsibleDoc: CNPJ }]);
    expect(m.antt.contractors).toEqual([{ name: expect.any(String), doc: CNPJ }]);
    expect(m.antt.payments[0]).toMatchObject({ contractValue: 350000, installments: [], bank: { pix: "chave-secreta@example.com" } });
    expect(m.prodPred).toEqual({ cargoType: "05", product: "Mercadorias diversas", ncm: null, lotacao: { loadZip: "01001000", unloadZip: "20000000" } });
    expect(m.ciot.operationIds).toEqual([c.id]);
    const issued = await issueMdfe(admin, m.id);
    expect(issued.status).toBe("authorized");
    await expect(cancelCiot(admin, c.id, "Viagem desmarcada pelo cliente")).rejects.toThrow(/está no MDF-e/);
    const logs = await listAll(store, "audit_logs", { filters: [["eq", "entityId", m.id]] });
    const text = JSON.stringify(logs);
    expect(text).toContain(`CIOT ${c.ciot}`);
    expect(text).not.toContain("chave-secreta");
    expect(text).not.toContain(TAC);
  });

  it("recusas claras: veículo fora do CIOT, CIOT cancelado ou de outra filial, sem produto, contratado = a própria empresa", async () => {
    const { v, other, d } = await fleet();
    const c = await declared();
    const n = await nfeDoc(202);
    const base = { vehicleId: v.id, driverIds: [d.id], fiscalDocumentIds: [n.id], ciotId: c.id, product: { name: "Mercadorias" } };
    await expect(createMdfeDraft(admin, { ...base, vehicleId: other.id })).rejects.toThrow(/não está no CIOT/);
    await expect(createMdfeDraft(admin, { ...base, product: null })).rejects.toThrow(/produto predominante/);
    const shop = await refs.ctxFor("admin", "shopping");
    await expect(createMdfeDraft(shop, base)).rejects.toThrow();
    const draftOnly = await createCiotDraft(admin, ciotInput());
    await expect(createMdfeDraft(admin, { ...base, ciotId: draftOnly.id })).rejects.toThrow(/declarado/);
    const ownCiot = await declared({ contractedDoc: CNPJ, contractedName: "Loja", contractorDoc: "06990590000123", recipientDoc: "34028316000103", payments: [{ type: 6, pixKey: "x@example.com", creditedDoc: CNPJ }] });
    await expect(createMdfeDraft(admin, { ...base, ciotId: ownCiot.id })).rejects.toThrow(/própria empresa/);
    // sem CIOT a carga própria segue como hoje
    const plain = await createMdfeDraft(admin, { vehicleId: v.id, driverIds: [d.id], fiscalDocumentIds: [n.id] });
    expect(plain.tpTransp ?? null).toBeNull();
    expect(plain.antt ?? null).toBeNull();
    await discardMdfeDraft(admin, plain.id);
    // descartado o MDF-e, o CIOT volta a poder ser cancelado
    const m = await createMdfeDraft(admin, base);
    await discardMdfeDraft(admin, m.id);
    expect((await cancelCiot(admin, c.id, "Viagem desmarcada pelo cliente")).status).toBe("cancelled");
  });

  it("transportadora: MDF-e a partir de CT-e (tpEmit 1) exige CIOT, RNTRC e seguro completo; contratante = tomador; peso e valor dos CT-e", async () => {
    const { v, d } = await fleet();
    const c = await declared({ contractedDoc: CNPJ, contractedName: "Loja", contractorDoc: "06990590000123", recipientDoc: "34028316000103", payments: [{ type: 6, pixKey: "x@example.com", creditedDoc: CNPJ }] });
    const a = await cteDoc(1);
    const b = await cteDoc(2);
    const pending = await cteDoc(3, "draft");
    const ins = { insurerName: "Seguradora Exemplo", insurerCnpj: CNPJ, policy: "APL-1", endorsement: "AV-1" };
    const base = { vehicleId: v.id, driverIds: [d.id], fiscalDocumentIds: [], cteIds: [a.id, b.id], ciotId: c.id, insurance: ins };
    await expect(createMdfeDraft(admin, { ...base, ciotId: null })).rejects.toThrow(/684/);
    await expect(createMdfeDraft(admin, base)).rejects.toThrow(/F108/);
    await setSetting(store, admin.companyId, refs.branches.matriz.id, CTE_SETTINGS_KEY, { rntrc: "12345678" });
    await expect(createMdfeDraft(admin, { ...base, insurance: { ...ins, endorsement: "" } })).rejects.toThrow(/F91/);
    await expect(createMdfeDraft(admin, { ...base, cteIds: [pending.id] })).rejects.toThrow(/não está autorizado/);
    const m = await createMdfeDraft(admin, base);
    expect(m.tpEmit).toBe("1");
    expect(m.tpTransp).toBeNull();
    expect(m.vehicle.owner).toBeNull();
    expect(m.antt).toMatchObject({ rntrc: "12345678", contractors: [{ name: "Cliente Destino", doc: "06990590000123" }], payments: [] });
    expect(m.prodPred.product).toBe("Peças automotivas");
    expect(m.cargoValue).toBe(1000000);
    expect(m.weight).toBe(5_000_000);
    expect(m.cteCount).toBe(2);
    await expect(createMdfeDraft(admin, { ...base, cteIds: [a.id] })).rejects.toThrow(/já está no MDF-e/);
    expect((await issueMdfe(admin, m.id)).status).toBe("authorized");
  });

  it("revisão: CIOT de TAC-agregado exige o tipo de carga no MDF-e; chave Pix acima de 60 caracteres é recusada (não é cortada)", async () => {
    const { v, d } = await fleet();
    const agreg = await declared({ type: 3, recipientDoc: null, tripStart: null, tripEnd: "2026-12-30", routes: [], cargo: null });
    const n = await nfeDoc(301);
    const base = { vehicleId: v.id, driverIds: [d.id], fiscalDocumentIds: [n.id], ciotId: agreg.id, product: { name: "Mercadorias" } };
    await expect(createMdfeDraft(admin, base)).rejects.toThrow(/Tipo de carga/);
    const m = await createMdfeDraft(admin, { ...base, product: { name: "Mercadorias", cargoType: "5" } });
    expect(m.prodPred.cargoType).toBe("05");
    expect(m.vehicle.owner.type).toBe("0");
    await discardMdfeDraft(admin, m.id);
    const longPix = `${"a".repeat(60)}@example.com`;
    const c = await declared({ payments: [{ type: 6, pixKey: longPix, creditedDoc: TAC }] });
    await expect(createMdfeDraft(admin, { ...base, ciotId: c.id })).rejects.toThrow(/60 caracteres/);
  });
});
