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
import type { SoapTransport } from "@/domain/fiscal/sefaz/soap";
import {
  EV_ADD_DRIVER, EV_CANCEL, EV_CLOSE, MDFE_NS, MdfeXmlError, buildConsSitXml, buildMdfeEventXml, buildMdfeXml, buildStatusXml, mdfeAccessKey, mdfeQrCode, withQrCode, type MdfeInput,
} from "@/domain/transport/mdfe-xml";
import { MDFE_PRODUCTION_RELEASED, SefazMdfeProvider, mdfeEndpoint } from "@/domain/transport/mdfe-provider";
import { listDrivers, maskCpf, saveDriver, saveVehicle, setVehicleActive } from "@/domain/transport/fleet";
import {
  MDFE_SETTINGS_KEY, addMdfeDriver, cancelMdfe, closeMdfe, consultMdfe, createMdfeDraft, discardMdfeDraft, issueMdfe, listCandidateNfes, openManifests, saveMdfeSettings, setMdfeDepsForTests,
} from "@/domain/transport/mdfe";
import { notifyOpenManifests } from "@/domain/routines/mdfe";
import { emitterPfx, makeCa, verifySignature } from "./sefaz-support";

/**
 * MDF-e 3.00b (04.05 com encerramento 04.23) e cadastros de veículos/motoristas (40.01/40.02).
 * XML conferido contra os esquemas OFICIAIS (tests/fixtures/mdfe) com xmllint; assinatura conferida por biblioteca
 * independente (xml-crypto). Provedores: Simulação e SEFAZ direto com transporte falso (nada sai da máquina).
 */

const XSD_SRC = path.join(__dirname, "fixtures/mdfe/xsd-3.00b");
let xsdDir = "";
let hasXmllint = true;
let cred: SigningCredentials;
let certPem: string;
const CNPJ = "11222333000181";
const CPF1 = "52998224725";
const CPF2 = "11144477735";

beforeAll(() => {
  try {
    execFileSync("xmllint", ["--version"], { stdio: "ignore" });
  } catch {
    hasXmllint = false;
  }
  xsdDir = mkdtempSync(path.join(tmpdir(), "mdfe-xsd-"));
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

const nfeKey = (n: number, uf = "35") => buildAccessKey({ cUF: uf, aamm: "2612", cnpj: CNPJ, model: "55", series: 1, number: n, tpEmis: 1, cNF: String(10000000 + n) });

const input = (over: Partial<MdfeInput> = {}): MdfeInput => ({
  environment: "homologacao",
  emitter: { cnpj: CNPJ, ie: "110042490114", name: "Loja Modelo & Cia Ltda", tradeName: "Loja Modelo", address: { street: "Rua das Flores", number: "100", district: "Centro", cityCode: "3550308", cityName: "São Paulo", uf: "SP", zip: "01001000", phone: "1133334444" } },
  series: 1,
  number: 42,
  cMDF: "48151623",
  issuedAt: "2026-12-15T13:00:00Z",
  ufStart: "SP",
  ufEnd: "RJ",
  loading: [{ cityCode: "3550308", cityName: "São Paulo" }],
  route: [],
  vehicle: { plate: "ABC1D23", tareKg: 3000, capacityKg: 5000, bodyType: "01", cargoBody: "02", uf: "SP", renavam: "12345678901" },
  trailers: [{ plate: "XYZ9876", tareKg: 2000, capacityKg: 10000, cargoBody: "01", uf: "SP" }],
  drivers: [{ name: "José da Silva", cpf: CPF1 }],
  unloading: [{ cityCode: "3304557", cityName: "Rio de Janeiro", nfeKeys: [nfeKey(10, "35"), nfeKey(11, "35")] }],
  insurance: [{ responsible: "1", insurerName: "Seguradora Exemplo", insurerCnpj: "11222333000181", policy: "APL-123", endorsements: ["AV-9"] }],
  cargoValue: 1234567,
  weightUnit: "01",
  weight: 1500500,
  seals: ["LAC-1"],
  additionalInfo: "Entrega agendada <manhã>",
  respTec: { cnpj: "11222333000181", contact: "Suporte", email: "suporte@example.com", phone: "1133334444" },
  ...over,
});

function signedMdfe(i = input()) {
  const b = buildMdfeXml(i);
  return { ...b, xml: withQrCode(signXml(b.xml, "infMDFe", b.id, cred, MDFE_NS), mdfeQrCode(b.accessKey, i.environment)) };
}

describe("MDF-e 3.00b — XML (esquema oficial)", () => {
  it("chave: cUF + AAMM + CNPJ + modelo 58 + série + número + tpEmis + cMDF + DV", () => {
    const k = mdfeAccessKey({ uf: "SP", aamm: "2612", cnpj: CNPJ, series: 1, number: 42, tpEmis: 1, cMDF: "48151623" });
    expect(k).toHaveLength(44);
    expect(k.slice(0, 20)).toBe("35" + "2612" + CNPJ);
    expect(k.slice(20, 22)).toBe("58");
    expect(k.slice(22, 34)).toBe("001000000042");
    expect(isValidAccessKey(k)).toBe(true);
  });

  it("MDF-e assinado valida no XSD oficial; assinatura confere; QR no padrão ER49; carga própria sem CIOT", () => {
    const s = signedMdfe();
    expect(s.dhEmi).toBe("2026-12-15T10:00:00-03:00");
    expect(s.xml).toContain("<tpEmit>2</tpEmit>");
    expect(s.xml).not.toContain("<tpTransp>");
    expect(s.xml).not.toContain("infANTT");
    expect(s.xml).not.toContain("prodPred");
    expect(s.xml).toContain("<tot><qNFe>2</qNFe><vCarga>12345.67</vCarga><cUnid>01</cUnid><qCarga>1500.5000</qCarga></tot>");
    expect(s.xml).toContain("Loja Modelo &amp; Cia Ltda");
    expect(s.xml).toContain("Entrega agendada &lt;manhã&gt;");
    const qr = s.xml.match(/<qrCodMDFe>([^<]+)<\/qrCodMDFe>/)![1].replace(/&amp;/g, "&");
    expect(qr).toMatch(/^https:\/\/dfe-portal\.svrs\.rs\.gov\.br\/mdfe\/QRCode\?chMDFe=\d{44}&tpAmb=2$/);
    expect(s.xml.indexOf("</infMDFe><infMDFeSupl>")).toBeGreaterThan(0);
    expect(s.xml.indexOf("</infMDFeSupl><Signature")).toBeGreaterThan(0);
    expect(verifySignature(s.xml, certPem)).toBe(true);
    if (hasXmllint) expect(validate(s.xml, "mdfe_v3.00.xsd")).toBe("ok");
  });

  it("sem reboque, seguro, lacres e responsável técnico também valida; percurso e início de viagem entram em ide", () => {
    const s = signedMdfe(input({ trailers: [], insurance: [], seals: [], respTec: null, additionalInfo: null, route: ["MG"], tripStartAt: "2026-12-15T14:00:00Z", ufEnd: "ES", unloading: [{ cityCode: "3205309", cityName: "Vitória", nfeKeys: [nfeKey(12)] }] }));
    expect(s.xml).toContain("<infPercurso><UFPer>MG</UFPer></infPercurso><dhIniViagem>2026-12-15T11:00:00-03:00</dhIniViagem>");
    if (hasXmllint) expect(validate(s.xml, "mdfe_v3.00.xsd")).toBe("ok");
  });

  it("recusa dados que a SEFAZ rejeitaria, com mensagem clara", () => {
    const bad = (over: Partial<MdfeInput>) => () => buildMdfeXml(input(over));
    expect(bad({ vehicle: { ...input().vehicle, plate: "AB-12" } })).toThrow(/placa inválida/);
    expect(bad({ drivers: [{ name: "Fulano", cpf: "11111111111" }] })).toThrow(/CPF do motorista inválido/);
    expect(bad({ drivers: [{ name: "Ana", cpf: CPF1 }, { name: "Bia", cpf: CPF1 }] })).toThrow(/mesmo motorista/);
    expect(bad({ unloading: [{ cityCode: "3550308", cityName: "São Paulo", nfeKeys: [nfeKey(1)] }] })).toThrow(/não é da UF RJ/);
    expect(bad({ unloading: [{ cityCode: "3304557", cityName: "Rio", nfeKeys: [nfeKey(1), nfeKey(1)] }] })).toThrow(/mais de uma vez/);
    expect(bad({ unloading: [{ cityCode: "3304557", cityName: "Rio", nfeKeys: [] }] })).toThrow(/ao menos uma NF-e/);
    expect(bad({ route: ["SP"] })).toThrow(/não repita/);
    expect(bad({ trailers: [1, 2, 3, 4].map((n) => ({ plate: `XYZ000${n}`, tareKg: 1, capacityKg: 1, cargoBody: "01" })) })).toThrow(/3 reboques/);
    expect(bad({ weight: 0 })).toThrow(/peso/);
    expect(bad({ emitter: { ...input().emitter, ie: "" } })).toThrow(MdfeXmlError);
  });

  it("eventos: cancelamento, encerramento e inclusão de condutor validam (envelope e parte específica)", () => {
    const key = buildMdfeXml(input()).accessKey;
    const base = { accessKey: key, environment: "homologacao" as const, cnpj: CNPJ, uf: "SP", at: "2026-12-15T15:00:00Z", sequence: 1, protocol: "935260000000001" };
    const cases = [
      { ev: buildMdfeEventXml({ ...base, type: EV_CANCEL, justification: "Carga não saiu: manifesto emitido por engano" }), det: "evCancMDFe", xsd: "evCancMDFe_v3.00.xsd" },
      { ev: buildMdfeEventXml({ ...base, type: EV_CLOSE, closeDate: "2026-12-16", closeUf: "RJ", closeCityCode: "3304557" }), det: "evEncMDFe", xsd: "evEncMDFe_v3.00.xsd" },
      { ev: buildMdfeEventXml({ ...base, type: EV_ADD_DRIVER, driver: { name: "Maria Souza", cpf: CPF2 } }), det: "evIncCondutorMDFe", xsd: "evIncCondutorMDFe_v3.00.xsd" },
    ];
    for (const c of cases) {
      expect(c.ev.id).toMatch(new RegExp(`^ID\\d{6}${key}01$`));
      const signed = signXml(c.ev.xml, "infEvento", c.ev.id, cred, MDFE_NS);
      expect(verifySignature(signed, certPem)).toBe(true);
      if (hasXmllint) {
        expect(validate(signed, "eventoMDFe_v3.00.xsd")).toBe("ok");
        const inner = signed.match(new RegExp(`<${c.det}>[\\s\\S]*</${c.det}>`))![0].replace(`<${c.det}>`, `<${c.det} xmlns="${MDFE_NS}">`);
        expect(validate(inner, c.xsd)).toBe("ok");
      }
    }
    expect(() => buildMdfeEventXml({ ...base, type: EV_CANCEL, justification: "curta" })).toThrow(/15 a 255/);
    expect(() => buildMdfeEventXml({ ...base, type: EV_CLOSE, closeDate: "2026-12-16", closeUf: "RJ", closeCityCode: "3550308" })).toThrow(/não é da UF RJ/);
    expect(() => buildMdfeEventXml({ ...base, accessKey: nfeKey(1), type: EV_CANCEL, justification: "x".repeat(20) })).toThrow(/Chave do MDF-e/);
  });

  it("consulta e status validam; endereços oficiais da SVRS; produção bloqueada", () => {
    if (hasXmllint) {
      expect(validate(buildConsSitXml(buildMdfeXml(input()).accessKey, "homologacao"), "consSitMDFe_v3.00.xsd")).toBe("ok");
      expect(validate(buildStatusXml("homologacao"), "consStatServMDFe_v3.00.xsd")).toBe("ok");
    }
    expect(mdfeEndpoint("homologacao", "MDFeRecepcaoSinc").url).toBe("https://mdfe-homologacao.svrs.rs.gov.br/ws/MDFeRecepcaoSinc/MDFeRecepcaoSinc.asmx");
    expect(mdfeEndpoint("producao", "MDFeRecepcaoEvento").url).toBe("https://mdfe.svrs.rs.gov.br/ws/MDFeRecepcaoEvento/MDFeRecepcaoEvento.asmx");
    expect(MDFE_PRODUCTION_RELEASED).toBe(false);
    expect(() => new SefazMdfeProvider("producao", async () => ({ keyPem: "", certPem: "" }))).toThrow(/produção ainda não liberado/);
  });
});

// ───────────────────────────── fluxo no ERP

let store: MemoryStore;
let refs: DemoRefs;
let admin: Ctx;
let clock: Date;

const noActions = (c: Ctx): Ctx => ({ ...c, user: { ...c.user, isAdmin: false, actions: [] } as Ctx["user"] });

async function nfeDoc(n: number, opts: { city?: [string, string, string]; total?: number; weight?: number | null; env?: string } = {}) {
  const [cityCode, cityName, uf] = opts.city ?? ["3304557", "Rio de Janeiro", "RJ"];
  return store.create(
    "fiscal_documents",
    {
      companyId: admin.companyId, branchId: refs.branches.matriz.id, model: "nfe", ref: `t-${n}-${newId()}`, status: "authorized", number: n, series: "1", accessKey: nfeKey(n),
      environment: opts.env ?? "simulacao", isSimulated: (opts.env ?? "simulacao") === "simulacao", issuedAt: clock.toISOString(), authorizedAt: clock.toISOString(),
      recipient: { name: `Cliente ${n}`, doc: "06990590000123", address: { cityCode, cityName, uf } }, recipientName: `Cliente ${n}`,
      totals: { total: opts.total ?? 10000 }, total: opts.total ?? 10000, transport: { mode: "0", grossWeightKg: opts.weight === undefined ? 100 : opts.weight },
    },
    newId(),
  );
}

async function fleet() {
  const v = await saveVehicle(admin, null, { kind: "traction", plate: "abc-1d23", tareKg: 3000, capacityKg: 5000, bodyType: "01", cargoBody: "02", uf: "SP", renavam: "12345678901" });
  const t = await saveVehicle(admin, null, { kind: "trailer", plate: "XYZ9876", tareKg: 2000, capacityKg: 10000, cargoBody: "01", uf: "SP" });
  const d1 = await saveDriver(admin, null, { name: "José da Silva", cpf: "529.982.247-25" });
  const d2 = await saveDriver(admin, null, { name: "Maria Souza", cpf: CPF2 });
  return { v, t, d1, d2 };
}

beforeEach(async () => {
  store = freshStore();
  refs = await seedBase(store);
  admin = await refs.ctxFor("admin", "matriz");
  clock = new Date("2026-12-15T13:00:00Z");
  setMdfeDepsForTests({ now: () => clock });
});

afterEach(() => setMdfeDepsForTests({}));

describe("cadastros de veículos e motoristas", () => {
  it("placa normalizada e única; reboque exige capacidade; CPF validado e nunca na auditoria", async () => {
    const { v, d1 } = await fleet();
    expect(v.plate).toBe("ABC1D23");
    await expect(saveVehicle(admin, null, { kind: "traction", plate: "ABC1D23", tareKg: 1, bodyType: "01", cargoBody: "01", uf: "SP" })).rejects.toThrow(/Já existe um veículo/);
    await expect(saveVehicle(admin, null, { kind: "trailer", plate: "QQQ1111", tareKg: 1, cargoBody: "01", uf: "SP" })).rejects.toThrow(/Capacidade/);
    await expect(saveVehicle(admin, null, { kind: "traction", plate: "Q1", tareKg: 1, bodyType: "01", cargoBody: "01", uf: "SP" })).rejects.toThrow(/Placa inválida/);
    await expect(saveDriver(admin, null, { name: "X Y", cpf: "123" })).rejects.toThrow(/CPF/);
    await expect(saveDriver(admin, null, { name: "Outro", cpf: CPF1 })).rejects.toThrow(/Já existe um motorista/);
    expect(d1.cpf).toBe(CPF1);
    expect(maskCpf(CPF1)).toBe("***.982.***-**");
    expect((await listDrivers(admin)).map((d) => d.name)).toEqual(["José da Silva", "Maria Souza"]);
    const logs = JSON.stringify(await listAll(store, "audit_logs", {}));
    expect(logs).toContain("transport.driver.create");
    expect(logs).not.toContain(CPF1);
    expect(logs).not.toContain(CPF2);
  });

  it("sem a permissão própria não cadastra nem emite", async () => {
    const op = noActions(await refs.ctxFor("admin", "matriz"));
    await expect(saveVehicle(op, null, { kind: "traction", plate: "ABC1234", tareKg: 1, bodyType: "01", cargoBody: "01", uf: "SP" })).rejects.toThrow();
    await expect(saveDriver(op, null, { name: "Fulano", cpf: CPF1 })).rejects.toThrow();
    await expect(createMdfeDraft(op, { vehicleId: "x", driverIds: ["y"], fiscalDocumentIds: ["z"] })).rejects.toThrow();
    await expect(saveMdfeSettings(op, { provider: "simulated", series: 1 })).rejects.toThrow();
  });
});

describe("MDF-e no ERP — Simulação", () => {
  it("rascunho a partir das NF-e: agrupa por município, soma valor e peso; emite, encerra; auditoria sem CPF nem XML", async () => {
    const { v, t, d1 } = await fleet();
    const a = await nfeDoc(101, { total: 25000, weight: 120.5 });
    const b = await nfeDoc(102, { total: 15000, weight: 80 });
    const c = await nfeDoc(103, { city: ["3303302", "Niterói", "RJ"], total: 5000, weight: 10 });
    const cands = await listCandidateNfes(admin);
    expect(cands.map((x) => x.number).sort()).toEqual([101, 102, 103]);
    const draft = await createMdfeDraft(admin, { vehicleId: v.id, trailerIds: [t.id], driverIds: [d1.id], fiscalDocumentIds: [a.id, b.id, c.id] });
    expect(draft.status).toBe("draft");
    expect(draft.ufStart).toBe("SP");
    expect(draft.ufEnd).toBe("RJ");
    expect(draft.cargoValue).toBe(45000);
    expect(draft.weight).toBe(210500);
    expect(draft.unloading.map((u: any) => [u.cityName, u.nfeKeys.length])).toEqual([["Rio de Janeiro", 2], ["Niterói", 1]]);
    // as notas saem da lista de candidatas e não entram em outro manifesto
    expect(await listCandidateNfes(admin)).toHaveLength(0);
    await expect(createMdfeDraft(admin, { vehicleId: v.id, driverIds: [d1.id], fiscalDocumentIds: [a.id] })).rejects.toThrow(/já está no MDF-e/);

    const issued = await issueMdfe(admin, draft.id);
    expect(issued.status).toBe("authorized");
    expect(issued.number).toBe(1);
    expect(isValidAccessKey(issued.accessKey)).toBe(true);
    expect(issued.accessKey.slice(20, 22)).toBe("58");
    expect(issued.protocol).toMatch(/^\d{15}$/);
    const file = await readFile(admin, issued.xmlFileId);
    const xml = file!.data.toString("utf8");
    expect(xml).toContain("SIMULACAO - SEM VALOR FISCAL");
    expect(xml).toContain(`<chNFe>${a.accessKey}</chNFe>`);
    if (hasXmllint) expect(validate(xml, "mdfe_v3.00.xsd")).toContain("Signature"); // simulação não é assinada

    // mesma placa não sai em outro MDF-e antes do encerramento (regra F85 da SEFAZ)
    const e = await nfeDoc(104);
    const draft2 = await createMdfeDraft(admin, { vehicleId: v.id, driverIds: [d1.id], fiscalDocumentIds: [e.id] });
    await expect(issueMdfe(admin, draft2.id)).rejects.toThrow(/não encerrado/);
    expect(openManifests([issued], new Date(clock.getTime() + 6 * 86400000))[0].days).toBe(6);

    clock = new Date("2026-12-16T12:00:00Z");
    const closed = await closeMdfe(admin, draft.id, { date: "2026-12-16" });
    expect(closed.status).toBe("closed");
    expect(closed.close).toEqual({ date: "2026-12-16", uf: "RJ", cityCode: "3303302" });
    expect((await issueMdfe(admin, draft2.id)).number).toBe(2);

    const logs = JSON.stringify(await listAll(store, "audit_logs", {}));
    expect(logs).toContain("mdfe.issue");
    expect(logs).toContain("mdfe.close");
    expect(logs).not.toContain(CPF1);
    expect(logs).not.toContain("<MDFe");
    expect(logs).not.toContain("<infMDFe");
  });

  it("uma UF de destino por manifesto; peso obrigatório quando as notas não trazem", async () => {
    const { v, d1 } = await fleet();
    const a = await nfeDoc(201);
    const b = await nfeDoc(202, { city: ["3106200", "Belo Horizonte", "MG"] });
    await expect(createMdfeDraft(admin, { vehicleId: v.id, driverIds: [d1.id], fiscalDocumentIds: [a.id, b.id] })).rejects.toThrow(/um MDF-e por UF/);
    const c = await nfeDoc(203, { weight: null });
    await expect(createMdfeDraft(admin, { vehicleId: v.id, driverIds: [d1.id], fiscalDocumentIds: [c.id] })).rejects.toThrow(/peso/);
    const ok = await createMdfeDraft(admin, { vehicleId: v.id, driverIds: [d1.id], fiscalDocumentIds: [c.id], weightKg: 55 });
    expect(ok.weight).toBe(55000);
    await discardMdfeDraft(admin, ok.id, "teste");
    expect((await listCandidateNfes(admin)).map((x) => x.number).sort()).toEqual([201, 202, 203]);
    await setVehicleActive(admin, v.id, false, "vendido");
    await expect(createMdfeDraft(admin, { vehicleId: v.id, driverIds: [d1.id], fiscalDocumentIds: [c.id], weightKg: 1 })).rejects.toThrow(/veículo de tração ativo/);
  });

  it("cancelamento só em até 24 h; inclusão de motorista registra evento", async () => {
    const { v, d1, d2 } = await fleet();
    const a = await nfeDoc(301);
    const m = await issueMdfe(admin, (await createMdfeDraft(admin, { vehicleId: v.id, driverIds: [d1.id], fiscalDocumentIds: [a.id] })).id);
    const withDriver = await addMdfeDriver(admin, m.id, d2.id);
    expect(withDriver.drivers.map((d: any) => d.name)).toEqual(["José da Silva", "Maria Souza"]);
    await expect(addMdfeDriver(admin, m.id, d2.id)).rejects.toThrow(/já está/);
    await expect(cancelMdfe(admin, m.id, "curta")).rejects.toThrow(/15 a 255/);
    clock = new Date(clock.getTime() + 25 * 3600000);
    await expect(cancelMdfe(admin, m.id, "Viagem desistida pelo cliente")).rejects.toThrow(/Prazo de cancelamento/);
    clock = new Date(clock.getTime() - 2 * 3600000);
    const c = await cancelMdfe(admin, m.id, "Viagem desistida pelo cliente");
    expect(c.status).toBe("cancelled");
    const evs = await listAll(store, "mdfe_events", {});
    expect(evs.map((e) => [e.type, e.status]).sort()).toEqual([["110111", "registered"], ["110114", "registered"]]);
    expect(JSON.stringify(evs)).not.toContain(CPF2);
    // a NF-e volta a ficar livre depois do cancelamento
    expect((await listCandidateNfes(admin)).map((x) => x.number)).toEqual([301]);
  });
});

describe("MDF-e — concorrência e módulo desligado", () => {
  it("dois cliques em “emitir” ao mesmo tempo: um transmite, o outro é barrado (nunca dois manifestos)", async () => {
    const { v, d1 } = await fleet();
    const a = await nfeDoc(951);
    const draft = await createMdfeDraft(admin, { vehicleId: v.id, driverIds: [d1.id], fiscalDocumentIds: [a.id] });
    const res = await Promise.allSettled([issueMdfe(admin, draft.id), issueMdfe(admin, draft.id)]);
    const ok = res.filter((r) => r.status === "fulfilled");
    expect(ok).toHaveLength(1);
    const fail = res.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(String(fail.reason?.message)).toMatch(/já está sendo transmitido|mudou enquanto|já está no MDF-e|não pode mais/);
    const doc = (ok[0] as PromiseFulfilledResult<any>).value;
    expect(doc.number).toBe(1);
    const files = (await listAll(store, "files", {})).filter((f) => f.entityId === draft.id && !String(f.name).includes("enviado"));
    expect(files).toHaveLength(1);
    // arquivo e auditoria levam a chave (não "mdfe-mdfe.xml" nem chave nula)
    expect(files[0].name).toContain(doc.accessKey);
    const logs = (await listAll(store, "audit_logs", {})).filter((l) => l.action === "mdfe.issue");
    expect(JSON.stringify(logs)).toContain(doc.accessKey);
    // depois de autorizado, outro clique só devolve o documento
    expect((await issueMdfe(admin, draft.id)).protocol).toBe(doc.protocol);
  });

  it("com o módulo desligado, encerrar, consultar e cancelar continuam permitidos", async () => {
    const { actionAllowed } = await import("@/lib/modules/access");
    const { MODULE_MAP } = await import("@/lib/modules/catalog");
    const def = MODULE_MAP.get("fiscal.mdfe_carga_propria");
    for (const a of ["closeMdfeAction", "cancelMdfeAction", "consultMdfeAction"]) expect(actionAllowed("read", def, a)).toBe(true);
    for (const a of ["issueMdfeAction", "createMdfeAction", "addMdfeDriverAction"]) expect(actionAllowed("read", def, a)).toBe(false);
  });
});

describe("alerta diário de MDF-e em aberto", () => {
  it("avisa a partir de 5 dias sem encerramento (uma vez só) e resolve ao encerrar", async () => {
    const { v, d1 } = await fleet();
    const a = await nfeDoc(801);
    const m = await issueMdfe(admin, (await createMdfeDraft(admin, { vehicleId: v.id, driverIds: [d1.id], fiscalDocumentIds: [a.id] })).id);
    expect((await notifyOpenManifests(store, admin.companyId, new Date(clock.getTime() + 4 * 86400000))).notified).toBe(0);
    const later = new Date(clock.getTime() + 6 * 86400000);
    expect((await notifyOpenManifests(store, admin.companyId, later)).notified).toBeGreaterThan(0);
    expect((await notifyOpenManifests(store, admin.companyId, later)).notified).toBe(0);
    const n = (await listAll(store, "notifications", {})).filter((x) => x.occurrenceKey === `mdfe_open:${m.id}`);
    expect(n.length).toBeGreaterThan(0);
    expect(JSON.stringify(n)).not.toContain(CPF1);
    clock = new Date(clock.getTime() + 86400000);
    await closeMdfe(admin, m.id);
    expect((await notifyOpenManifests(store, admin.companyId, later)).resolved).toBeGreaterThan(0);
  });
});

describe("MDF-e no ERP — SEFAZ direto (transporte falso)", () => {
  const calls: Array<{ url: string; body: string; contentType: string }> = [];
  let reply: (url: string, body: string) => string;
  const transport: SoapTransport = {
    async post(url, body, contentType) {
      calls.push({ url, body, contentType });
      return { status: 200, text: `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><mdfeResultMsg xmlns="x">${reply(url, body)}</mdfeResultMsg></soap:Body></soap:Envelope>` };
    },
  };
  const prot = (key: string, cStat = "100", motivo = "Autorizado o uso do MDF-e") =>
    `<retMDFe xmlns="${MDFE_NS}" versao="3.00"><tpAmb>2</tpAmb><cUF>43</cUF><verAplic>RS</verAplic><cStat>104</cStat><xMotivo>Processado</xMotivo><protMDFe versao="3.00"><infProt><tpAmb>2</tpAmb><verAplic>RS</verAplic><chMDFe>${key}</chMDFe><dhRecbto>2026-12-15T10:00:05-03:00</dhRecbto>${cStat === "100" ? "<nProt>943260000000123</nProt>" : ""}<cStat>${cStat}</cStat><xMotivo>${motivo}</xMotivo></infProt></protMDFe></retMDFe>`;

  beforeEach(async () => {
    calls.length = 0;
    setMdfeDepsForTests({ now: () => clock, transport, credentials: cred });
    await setSetting(store, admin.companyId, refs.branches.matriz.id, MDFE_SETTINGS_KEY, { provider: "sefaz", series: 3 });
  });

  it("envia GZip+Base64 para MDFeRecepcaoSinc; autorizado grava mdfeProc; eventos vão sem compactação", async () => {
    const { v, d1 } = await fleet();
    const a = await nfeDoc(401, { env: "homologacao" });
    const draft = await createMdfeDraft(admin, { vehicleId: v.id, driverIds: [d1.id], fiscalDocumentIds: [a.id] });
    let sentKey = "";
    reply = (url, body) => {
      const inner = body.match(/<mdfeDadosMsg[^>]*>([^<]+)<\/mdfeDadosMsg>/)![1];
      const xml = gunzipSync(Buffer.from(inner, "base64")).toString("utf8");
      expect(verifySignature(xml, certPem)).toBe(true);
      if (hasXmllint) expect(validate(xml, "mdfe_v3.00.xsd")).toBe("ok");
      sentKey = xml.match(/Id="MDFe(\d{44})"/)![1];
      return prot(sentKey);
    };
    const m = await issueMdfe(admin, draft.id);
    expect(calls[0].url).toBe("https://mdfe-homologacao.svrs.rs.gov.br/ws/MDFeRecepcaoSinc/MDFeRecepcaoSinc.asmx");
    expect(calls[0].contentType).toContain('action="http://www.portalfiscal.inf.br/mdfe/wsdl/MDFeRecepcaoSinc/mdfeRecepcao"');
    expect(m.status).toBe("authorized");
    expect(m.series).toBe(3);
    expect(m.protocol).toBe("943260000000123");
    expect(m.accessKey).toBe(sentKey);
    const xml = (await readFile(admin, m.xmlFileId))!.data.toString("utf8");
    expect(xml.startsWith(`<mdfeProc xmlns="${MDFE_NS}" versao="3.00"><MDFe`)).toBe(true);
    expect(xml).toContain("<nProt>943260000000123</nProt>");
    if (hasXmllint) expect(validate(xml, "procMDFe_v3.00.xsd")).toBe("ok");

    reply = (_url, body) => {
      expect(body).toContain("<eventoMDFe");
      const id = body.match(/Id="(ID\d+)"/)![1];
      return `<retEventoMDFe xmlns="${MDFE_NS}" versao="3.00"><infEvento Id="ID943260000000999"><tpAmb>2</tpAmb><verAplic>RS</verAplic><cOrgao>35</cOrgao><cStat>135</cStat><xMotivo>Evento registrado e vinculado a MDF-e</xMotivo><chMDFe>${sentKey}</chMDFe><tpEvento>${id.slice(2, 8)}</tpEvento><xEvento>Encerramento</xEvento><nSeqEvento>1</nSeqEvento><dhRegEvento>2026-12-15T10:10:00-03:00</dhRegEvento><nProt>943260000000999</nProt></infEvento></retEventoMDFe>`;
    };
    const closed = await closeMdfe(admin, m.id);
    expect(closed.status).toBe("closed");
    expect(calls[1].url).toContain("/MDFeRecepcaoEvento/");
    const ev = (await listAll(store, "mdfe_events", {}))[0];
    expect(ev.protocol).toBe("943260000000999");
    const evXml = (await readFile(admin, ev.xmlFileId))!.data.toString("utf8");
    if (hasXmllint) expect(validate(evXml, "procEventoMDFe_v3.00.xsd")).toBe("ok");
  });

  it("rejeição: mostra o motivo e permite reenviar com o mesmo número", async () => {
    const { v, d1 } = await fleet();
    const a = await nfeDoc(501, { env: "homologacao" });
    const draft = await createMdfeDraft(admin, { vehicleId: v.id, driverIds: [d1.id], fiscalDocumentIds: [a.id] });
    reply = (_u, body) => {
      const xml = gunzipSync(Buffer.from(body.match(/<mdfeDadosMsg[^>]*>([^<]+)</)![1], "base64")).toString("utf8");
      return prot(xml.match(/Id="MDFe(\d{44})"/)![1], "611", "Rejeição: Existe MDF-e não encerrado para esta placa");
    };
    const r = await issueMdfe(admin, draft.id);
    expect(r.status).toBe("rejected");
    expect(r.statusMessage).toContain("não encerrado");
    reply = (_u, body) => prot(gunzipSync(Buffer.from(body.match(/<mdfeDadosMsg[^>]*>([^<]+)</)![1], "base64")).toString("utf8").match(/Id="MDFe(\d{44})"/)![1]);
    const ok = await issueMdfe(admin, draft.id);
    expect(ok.status).toBe("authorized");
    expect(ok.number).toBe(r.number);
  });

  it("sem resposta: não reenvia às cegas — consulta pela chave e recupera o protocolo", async () => {
    const { v, d1 } = await fleet();
    const a = await nfeDoc(601, { env: "homologacao" });
    const draft = await createMdfeDraft(admin, { vehicleId: v.id, driverIds: [d1.id], fiscalDocumentIds: [a.id] });
    const { SoapTransportError } = await import("@/domain/fiscal/sefaz/soap");
    setMdfeDepsForTests({ now: () => clock, credentials: cred, transport: { post: async () => { throw new SoapTransportError("Tempo esgotado", true, false); } } });
    const u = await issueMdfe(admin, draft.id);
    expect(u.status).toBe("unknown");
    await expect(issueMdfe(admin, draft.id)).rejects.toThrow(/Consultar/);
    setMdfeDepsForTests({ now: () => clock, credentials: cred, transport });
    reply = (url) => {
      expect(url).toContain("/MDFeConsulta/");
      return `<retConsSitMDFe xmlns="${MDFE_NS}" versao="3.00"><tpAmb>2</tpAmb><verAplic>RS</verAplic><cStat>100</cStat><xMotivo>Autorizado</xMotivo><cUF>43</cUF>${prot(u.accessKey).match(/<protMDFe[\s\S]*<\/protMDFe>/)![0]}</retConsSitMDFe>`;
    };
    const c = await consultMdfe(admin, draft.id);
    expect(c.status).toBe("authorized");
    expect(c.protocol).toBe("943260000000123");
  });

  const sentKeyOf = (body: string) => gunzipSync(Buffer.from(body.match(/<mdfeDadosMsg[^>]*>([^<]+)</)![1], "base64")).toString("utf8").match(/Id="MDFe(\d{44})"/)![1];
  const consOk = (key: string) => `<retConsSitMDFe xmlns="${MDFE_NS}" versao="3.00"><tpAmb>2</tpAmb><verAplic>RS</verAplic><cStat>100</cStat><xMotivo>Autorizado</xMotivo><cUF>43</cUF>${prot(key).match(/<protMDFe[\s\S]*<\/protMDFe>/)![0]}</retConsSitMDFe>`;

  it("duplicidade (204): a chave já autorizada é recuperada pela consulta — nunca vira rejeição descartável", async () => {
    const { v, d1 } = await fleet();
    const a = await nfeDoc(901, { env: "homologacao" });
    const draft = await createMdfeDraft(admin, { vehicleId: v.id, driverIds: [d1.id], fiscalDocumentIds: [a.id] });
    let key = "";
    reply = (url, body) => {
      if (url.includes("/MDFeRecepcaoSinc/")) {
        key = sentKeyOf(body);
        return prot(key, "204", "Rejeição: Duplicidade de MDF-e [nProt:943260000000123]");
      }
      return consOk(key);
    };
    const m = await issueMdfe(admin, draft.id);
    expect(m.status).toBe("authorized");
    expect(m.protocol).toBe("943260000000123");
    const xml = (await readFile(admin, m.xmlFileId))!.data.toString("utf8");
    expect(xml.startsWith("<mdfeProc")).toBe(true);
    if (hasXmllint) expect(validate(xml, "procMDFe_v3.00.xsd")).toBe("ok");

    // se a consulta também falhar, fica "sem resposta": não pode ser descartado nem reenviado às cegas
    const b = await nfeDoc(902, { env: "homologacao" });
    const v2 = await saveVehicle(admin, null, { kind: "traction", plate: "BRA2E19", tareKg: 3000, capacityKg: 5000, bodyType: "01", cargoBody: "02", uf: "SP" });
    const d2 = await createMdfeDraft(admin, { vehicleId: v2.id, driverIds: [d1.id], fiscalDocumentIds: [b.id] });
    reply = (url, body) => (url.includes("/MDFeRecepcaoSinc/") ? prot(sentKeyOf(body), "204", "Rejeição: Duplicidade de MDF-e") : `<retConsSitMDFe xmlns="${MDFE_NS}" versao="3.00"><tpAmb>2</tpAmb><verAplic>RS</verAplic><cStat>999</cStat><xMotivo>Erro</xMotivo><cUF>43</cUF></retConsSitMDFe>`);
    const u = await issueMdfe(admin, d2.id);
    expect(u.status).toBe("unknown");
    await expect(discardMdfeDraft(admin, d2.id)).rejects.toThrow(/descartados/);
    await expect(issueMdfe(admin, d2.id)).rejects.toThrow(/Consultar/);
  });

  it("consulta monta o mdfeProc com o XML exatamente como foi enviado (mesmo se o cadastro mudar depois)", async () => {
    const { v, d1 } = await fleet();
    const a = await nfeDoc(911, { env: "homologacao" });
    const draft = await createMdfeDraft(admin, { vehicleId: v.id, driverIds: [d1.id], fiscalDocumentIds: [a.id] });
    let sent = "";
    const { SoapTransportError } = await import("@/domain/fiscal/sefaz/soap");
    setMdfeDepsForTests({ now: () => clock, credentials: cred, transport: { post: async (_u, body) => { sent = gunzipSync(Buffer.from(body.match(/<mdfeDadosMsg[^>]*>([^<]+)</)![1], "base64")).toString("utf8"); throw new SoapTransportError("Tempo esgotado", true, false); } } });
    const u = await issueMdfe(admin, draft.id);
    expect(u.status).toBe("unknown");
    clock = new Date(clock.getTime() + 3600000); // outro horário: um XML remontado teria outra assinatura
    setMdfeDepsForTests({ now: () => clock, credentials: cred, transport });
    reply = () => consOk(u.accessKey);
    const c = await consultMdfe(admin, draft.id);
    expect(c.status).toBe("authorized");
    const xml = (await readFile(admin, c.xmlFileId))!.data.toString("utf8");
    expect(xml).toContain(sent.match(/<dhEmi>([^<]+)</)![0]);
    expect(xml).toContain(sent.match(/<SignatureValue>([^<]+)</)![1]);
  });

  it("certificado recusado (HTTP 403) não fica preso em “sem resposta”: pode corrigir e reenviar", async () => {
    const { v, d1 } = await fleet();
    const a = await nfeDoc(921, { env: "homologacao" });
    const draft = await createMdfeDraft(admin, { vehicleId: v.id, driverIds: [d1.id], fiscalDocumentIds: [a.id] });
    setMdfeDepsForTests({ now: () => clock, credentials: cred, transport: { post: async () => ({ status: 403, text: "Forbidden" }) } });
    await expect(issueMdfe(admin, draft.id)).rejects.toThrow(/403/);
    const { doc } = await (await import("@/domain/transport/mdfe")).getMdfe(admin, draft.id);
    expect(doc.status).toBe("rejected");
    setMdfeDepsForTests({ now: () => clock, credentials: cred, transport });
    reply = (_u, body) => prot(sentKeyOf(body));
    expect((await issueMdfe(admin, draft.id)).status).toBe("authorized");
  });

  it("evento sem resposta: repetição só com o MESMO motorista; órgão e CNPJ do evento vêm da chave", async () => {
    const { v, d1, d2 } = await fleet();
    const d3 = await saveDriver(admin, null, { name: "Pedro Braga", cpf: "39053344705" });
    const a = await nfeDoc(931, { env: "homologacao" });
    const draft = await createMdfeDraft(admin, { vehicleId: v.id, driverIds: [d1.id], fiscalDocumentIds: [a.id] });
    reply = (_u, body) => prot(sentKeyOf(body));
    const m = await issueMdfe(admin, draft.id);
    const { SoapTransportError } = await import("@/domain/fiscal/sefaz/soap");
    setMdfeDepsForTests({ now: () => clock, credentials: cred, transport: { post: async () => { throw new SoapTransportError("Tempo esgotado", true, false); } } });
    await expect(addMdfeDriver(admin, m.id, d2.id)).rejects.toThrow(/Tempo esgotado/);
    // outro motorista enquanto o primeiro está pendente: recusado (o 631 seria do pedido anterior)
    await expect(addMdfeDriver(admin, m.id, d3.id)).rejects.toThrow(/evento anterior sem resposta/);
    await expect(closeMdfe(admin, m.id)).rejects.toThrow(/evento anterior sem resposta/);
    setMdfeDepsForTests({ now: () => clock, credentials: cred, transport });
    let evBody = "";
    reply = (_u, body) => {
      evBody = body;
      return `<retEventoMDFe xmlns="${MDFE_NS}" versao="3.00"><infEvento Id="ID1"><tpAmb>2</tpAmb><verAplic>RS</verAplic><cOrgao>35</cOrgao><cStat>631</cStat><xMotivo>Rejeição: Duplicidade de evento [nProt:943260000000777]</xMotivo><chMDFe>${m.accessKey}</chMDFe><tpEvento>110114</tpEvento><nSeqEvento>1</nSeqEvento></infEvento></retEventoMDFe>`;
    };
    const ok = await addMdfeDriver(admin, m.id, d2.id);
    expect(ok.drivers.map((d: any) => d.name)).toEqual(["José da Silva", "Maria Souza"]);
    expect(ok.pendingEvent).toBeNull();
    expect(evBody).toContain(`<cOrgao>${m.accessKey.slice(0, 2)}</cOrgao>`);
    expect(evBody).toContain(`<CNPJ>${m.accessKey.slice(6, 20)}</CNPJ>`);
    // sem pendência, 631 NÃO é tomado como sucesso (seria outro pedido com o mesmo número)
    await expect(addMdfeDriver(admin, m.id, d3.id)).rejects.toThrow(/631/);
    expect((await (await import("@/domain/transport/mdfe")).getMdfe(admin, m.id)).doc.drivers).toHaveLength(2);
  });

  it("SEFAZ direto não aceita NF-e de simulação; configurar SEFAZ exige certificado", async () => {
    const { v, d1 } = await fleet();
    const a = await nfeDoc(701, { env: "simulacao" });
    await expect(createMdfeDraft(admin, { vehicleId: v.id, driverIds: [d1.id], fiscalDocumentIds: [a.id] })).rejects.toThrow(/homologação/);
    await expect(saveMdfeSettings(admin, { provider: "sefaz", series: 1 })).rejects.toThrow(/certificado A1/);
    expect((await saveMdfeSettings(admin, { provider: "simulated", series: 2 })).series).toBe(2);
  });
});
