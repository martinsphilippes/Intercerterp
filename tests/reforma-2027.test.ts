import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import "@/domain/jobs-registry";
import { detId, listAll } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { setSetting } from "@/lib/core/settings";
import { DEFAULT_ROLES, FIRM_ROLES, PARTNER_ROLES, PLATFORM_ACTIONS, SPECIAL_ACTIONS } from "@/lib/permissions";
import { buildItems, createNfse, getFiscalConfig, toProviderPayload, transmitDocument, updateNfse, type NfseInput } from "@/domain/fiscal/service";
import { buildDpsXml, type DpsInput } from "@/domain/fiscal/nfse-nacional/dps";
import { nfseReadiness, nfseReformIssues } from "@/domain/fiscal/nfse-reform";
import { DEFAULT_RATES, deleteReformRate, nfse2027NoticeOn, pickRate, rateExpiring, reformRateFor, reformRates, saveReformRate, setNfse2027Notice } from "@/domain/fiscal/reform-rates";
import { buildEfdContribuicoes } from "@/domain/fiscal/files/efd-contribuicoes";
import { computeItemReform, fiscalDate, TEST_RATES_2026, withDatedRate } from "@/domain/fiscal/reform";
import { saveServiceReform } from "@/domain/products";

/** §88 — IBS/CBS de 2027 por data, nota de serviço e fim do PIS/COFINS. */

let store: Store;
let refs: DemoRefs;
let sku: Doc;
let n = 0;
const at = (d: string) => vi.setSystemTime(new Date(`${d}T15:00:00Z`));
const matriz = () => refs.branches.matriz.id;
let adm: Awaited<ReturnType<DemoRefs["ctxFor"]>>;
let manager: Awaited<ReturnType<DemoRefs["ctxFor"]>>;
const admin = () => adm;
const cfg = () => getFiscalConfig(store, refs.company.id, matriz());
const reform = async (on: boolean, from = "2026-01-01") => {
  await setSetting(store, refs.company.id, null, "feature.reformaTributaria", on);
  await store.update("fiscal_configs", detId("fiscalcfg", `${refs.company.id}|${matriz()}`), { reformAdherence: on, reformAdherenceFrom: on ? from : null });
};
const regime = (r: "normal" | "simples") => store.update("companies", refs.company.id, { regime: r, crt: r === "normal" ? "3" : "1" });
const RATE_2027 = DEFAULT_RATES[0];

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at("2026-12-22");
  store = freshStore();
  refs = await seedBase(store);
  adm = await refs.ctxFor("admin", "matriz");
  adm = { ...adm, user: { ...adm.user, isAdmin: true } };
  manager = { ...adm, user: { ...adm.user, isAdmin: false } };
  const tg = await store.create("tax_groups", { companyId: refs.company.id, name: "Normal 2027", regime: "normal", cfopInternal: "5102", cfopInterstate: "6102", cfopReturn: "1202", cstCsosn: "00", icmsRateBps: 1800, pisCst: "01", pisRateBps: 165, cofinsCst: "01", cofinsRateBps: 760, active: true, ibsCbsCst: "000", cClassTrib: "000001", ...TEST_RATES_2026 });
  const prod = await store.create("products", { companyId: refs.company.id, code: "R27", name: "Produto 2027", type: "product", ncm: "61091000", origin: "0", taxGroupId: tg.id, active: true, unitCode: "UN" });
  sku = await store.create("skus", { companyId: refs.company.id, productId: prod.id, sku: "R27", name: "Produto 2027", unitCode: "UN", active: true });
}, 120000);
afterAll(() => { vi.useRealTimers(); });
beforeEach(async () => { at("2026-12-22"); await regime("normal"); await reform(true); });

const items = () => buildItems(admin(), [{ skuId: sku.id, qty: 1000, unitPrice: 100000, discount: 0 }], { branchId: matriz(), kind: "sale" });

describe("alíquotas por data", () => {
  it("nada antes de 2027; em 2027, 0,05% + 0,05% e 10,4%, com os atos oficiais", async () => {
    expect(pickRate(DEFAULT_RATES, "2026-12-31")).toBeNull();
    expect(await reformRateFor(store, "2026-12-31")).toBeNull();
    expect(await reformRateFor(store, "2027-01-01")).toMatchObject({ ibsUfBps: 5, ibsMunBps: 5, cbsBps: 1040 });
    expect(RATE_2027.source).toMatch(/61\/2026/);
    expect(RATE_2027.source).toMatch(/art\. 344.*art\. 347/);
  });
  it("cálculo com IBS do município e com redução", () => {
    const p = { cst: "000", cClassTrib: "000001", ibsRateBps: 10, cbsRateBps: 90, isRateBps: 0, redBps: 0 };
    expect(computeItemReform({ total: 100000 }, withDatedRate(p, RATE_2027))).toMatchObject({ base: 100000, ibsUf: 50, ibsMun: 50, ibs: 100, cbs: 10400 });
    expect(computeItemReform({ total: 100000 }, withDatedRate({ ...p, cst: "200", redBps: 6000 }, RATE_2027))).toMatchObject({ ibsUf: 20, ibsMun: 20, cbs: 4160 });
    expect(computeItemReform({ total: 100000 }, withDatedRate(p, null))).toMatchObject({ ibsUf: 100, ibsMun: 0, cbs: 900 });
  });
  it("corrige pela tela, com ato e auditoria; só a plataforma", async () => {
    const row = { from: "2028-01-01", to: "2028-12-31", ibsUfBps: 5, ibsMunBps: 5, cbsBps: 1000, source: "Resolução do Senado de teste, art. 1º" };
    await expect(saveReformRate(manager, row)).rejects.toThrow(/administrador da plataforma/);
    await expect(saveReformRate(admin(), { ...row, from: "2026-06-01" })).rejects.toThrow(/01\/01\/2027/);
    await expect(saveReformRate(admin(), { ...row, source: "x" })).rejects.toThrow(/ato oficial/);
    await expect(saveReformRate(admin(), { ...row, from: "2028-02-31" })).rejects.toThrow();
    await saveReformRate(admin(), row);
    expect((await reformRateFor(store, "2028-01-01"))!.cbsBps).toBe(1000);
    expect((await reformRateFor(store, "2027-12-31"))!.cbsBps).toBe(1040);
    expect((await listAll(store, "audit_logs")).filter((a) => a.action === "reform.rates")).toHaveLength(1);
    await expect(deleteReformRate(admin(), "2027-01-01")).rejects.toThrow(/primeira/);
    await deleteReformRate(admin(), "2028-01-01");
    expect(await reformRates(store)).toEqual(DEFAULT_RATES);
  });
  it("avisa quando o ato está acabando e continua com a última alíquota", async () => {
    expect(rateExpiring(DEFAULT_RATES, "2027-10-01")).toBeNull();
    expect(rateExpiring(DEFAULT_RATES, "2027-11-15")).toBe("2027-12-31");
    expect(pickRate(DEFAULT_RATES, "2028-01-02")).toEqual(RATE_2027);
  });
  it("permissão só da plataforma, fora dos perfis", () => {
    expect(SPECIAL_ACTIONS.map((a) => a.key)).toContain("fiscal.reform_rates");
    expect(PLATFORM_ACTIONS).toContain("fiscal.reform_rates");
    for (const t of [...DEFAULT_ROLES, ...FIRM_ROLES, ...PARTNER_ROLES]) expect(t.actions).not.toContain("fiscal.reform_rates");
  });
});

describe("NF-e e NFC-e pela data", () => {
  it("2026: grupo com 0,1% e 0,9% e PIS/COFINS como sempre", async () => {
    at("2026-12-31");
    const [i] = await items();
    expect(i).toMatchObject({ pisCst: "01", pis: 1650, cofins: 7600 });
    expect(i.ibsCbs).toMatchObject({ ibsUfRateBps: 10, ibsMunRateBps: 0, cbsRateBps: 90, base: 100000 - 18000 - 1650 - 7600 });
  });
  it("2027: alíquotas da tabela, base sem descontar PIS/COFINS e CST 08 sem valores", async () => {
    at("2027-01-01");
    const [i] = await items();
    expect(i).toMatchObject({ pisCst: "08", pis: 0, pisBase: 0, cofinsCst: "08", cofins: 0, icms: 18000 });
    expect(i.ibsCbs).toMatchObject({ ibsUfRateBps: 5, ibsMunRateBps: 5, cbsRateBps: 1040, base: 82000, ibsUf: 41, ibsMun: 41, ibs: 82, cbs: 8528 });
  });
  it("2027 sem adesão: nada muda", async () => {
    await reform(false);
    at("2026-12-31");
    const before = await items();
    at("2027-01-02");
    expect(await items()).toEqual(before);
  });
  it("2027 no Simples: sem o grupo, e PIS/COFINS do grupo intactos", async () => {
    await regime("simples");
    at("2027-01-02");
    const [i] = await items();
    expect(i.ibsCbs).toBeUndefined();
    expect(i.pisCst).toBe("01");
  });
  it("nota montada em 2026 e enviada em 2027 passa para a regra de 2027; o total não muda", async () => {
    const its = await items();
    const doc = await store.create("fiscal_documents", {
      companyId: refs.company.id, branchId: matriz(), model: "nfe", ref: `r27-${++n}`, status: "queued", operationType: "saida", purpose: "normal", nature: "Venda", series: "1", provider: "simulated", environment: "homologacao", originType: "manual",
      issuedAt: "2027-01-02T15:00:00.000Z", items: its, totals: { products: 100000, discount: 0, freight: 0, insurance: 0, other: 0, icmsBase: 100000, icms: 18000, pis: 1650, cofins: 7600, approxTax: 0, total: 100000 }, total: 100000, payments: [{ kind: "none", amount: 0 }],
      recipient: { name: "Cliente Teste", doc: "06990590000123", ie: "111111111111", address: { uf: "SP", cityCode: "3550308", cityName: "São Paulo", street: "Rua A", number: "1", district: "Centro", zip: "01001000" } }, recipientName: "Cliente Teste", recipientDoc: "06990590000123", attempts: 0,
    });
    at("2027-01-02");
    const r = await transmitDocument(admin(), doc.id);
    expect(r.statusMessage ?? "").not.toMatch(/PIS/);
    const after = await store.getOrThrow("fiscal_documents", doc.id);
    expect(after.attempts).toBe(1);
    expect(after.items[0]).toMatchObject({ pisCst: "08", pis: 0 });
    expect(after.items[0].ibsCbs).toMatchObject({ cbsRateBps: 1040, base: 82000 });
    expect(after.totals).toMatchObject({ pis: 0, cofins: 0, total: 100000 });
    expect((await listAll(store, "fiscal_events", { filters: [["eq", "documentId", doc.id]] })).filter((e) => e.type === "reform_date")).toHaveLength(1);
    const p = toProviderPayload(after, refs.company, refs.branches.matriz, await cfg(), { reform: true });
    expect(p.items[0]).toMatchObject({ pis_situacao_tributaria: "08", cbs_aliquota: 10.4, ibs_uf_aliquota: 0.05, ibs_mun_aliquota: 0.05 });
    expect(p.items[0]).not.toHaveProperty("pis_valor");
  });
});

const CODES = { nbs: "1.1301.10.00", indOp: "100301", ibsCbsCst: "000", cClassTrib: "000001" };
const nfse = (o: Partial<NfseInput> = {}): NfseInput => ({
  branchId: matriz(), recipient: { name: "Tomador", doc: "06990590000123", address: { uf: "SP", cityCode: "3550308", cityName: "São Paulo", street: "Rua A", number: "1", district: "Centro", zip: "01001000" } },
  competence: "2027-01-05", description: "Serviço de teste", serviceListItem: "17.01", municipalCode: "031",
  calc: { amount: 100000, issRateBps: 500, issWithheld: false, pisBps: 65, cofinsBps: 300, csllBps: 100, withhold: { pis: true, cofins: true, csll: true } },
  asDraft: true, idemKey: `r27s-${++n}`, ...o,
});
const send = async (id: string) => { await store.update("fiscal_documents", id, { status: "queued" }); await transmitDocument(admin(), id); return store.getOrThrow("fiscal_documents", id); };

describe("nota de serviço", () => {
  it("2027 com adesão: sem PIS/COFINS no cálculo nem na retenção; a CSLL continua", async () => {
    at("2027-01-05");
    const d = await createNfse(admin(), nfse({ reform: CODES }));
    expect(d.service).toMatchObject({ pis: 0, cofins: 0, csll: 1000, net: 99000, nbs: "113011000", indOp: "100301" });
  });
  it("competência de 2026 emitida em 2027 continua com a regra de 2026", async () => {
    at("2027-01-05");
    const d = await createNfse(admin(), nfse({ competence: "2026-12-30", reform: CODES }));
    expect(d.service).toMatchObject({ pis: 650, cofins: 3000, net: 95350 });
    const a = await send(d.id);
    expect(a.service.ibsCbs).toMatchObject({ cbsRateBps: 90, ibsMunRateBps: 0, base: 100000 - 5000 - 650 - 3000 });
  });
  it("sem adesão: nada muda e nada segura", async () => {
    await reform(false);
    at("2027-01-05");
    const d = await createNfse(admin(), nfse());
    expect(d.service).toMatchObject({ pis: 650, cofins: 3000 });
    expect(d.service).not.toHaveProperty("nbs");
    expect(await nfseReformIssues(store, d, await cfg())).toEqual([]);
    const a = await send(d.id);
    expect(a.attempts).toBe(1);
    expect(a.service).not.toHaveProperty("ibsCbs");
  });
  it("falta de código: em 2026 não segura; em 2027 segura e diz o que falta", async () => {
    const old = await createNfse(admin(), nfse({ competence: "2026-12-22" }));
    expect((await send(old.id)).attempts).toBe(1);
    at("2027-01-05");
    const d = await createNfse(admin(), nfse());
    const a = await send(d.id);
    expect(a.status).toBe("pending");
    expect(a.statusMessage).toMatch(/falta NBS, CST do IBS\/CBS, cClassTrib, indicador da operação/);
    await updateNfse(admin(), d.id, nfse({ reform: CODES }));
    expect((await send(d.id)).service.ibsCbs).toMatchObject({ cbs: 9880, base: 95000 });
  });
  it("editar sem o bloco da reforma mantém os códigos", async () => {
    const d = await createNfse(admin(), nfse({ reform: CODES }));
    expect((await updateNfse(admin(), d.id, nfse())).service.nbs).toBe("113011000");
  });
  it("rascunho com PIS retido feito antes da adesão pede para salvar de novo", async () => {
    await reform(false);
    const d = await createNfse(admin(), nfse({ reform: CODES }));
    await reform(true);
    expect((await nfseReformIssues(store, d, await cfg())).join()).toMatch(/salve de novo/);
  });
  it("envio nacional leva só a classificação; municipal leva base, alíquotas e valores", async () => {
    at("2027-01-05");
    const d = await send((await createNfse(admin(), nfse({ reform: CODES }))).id);
    const c = await cfg();
    const nac = toProviderPayload({ ...d, service: { ...d.service, standard: "nacional" } }, refs.company, refs.branches.matriz, c, { reform: true });
    expect(nac).toMatchObject({ codigo_nbs: "113011000", codigo_indicador_operacao: "100301", ibs_cbs_situacao_tributaria: "000", ibs_cbs_classificacao_tributaria: "000001", indicador_destinatario: 0, consumidor_final: 0 });
    expect(nac).not.toHaveProperty("cbs_aliquota");
    expect(nac).not.toHaveProperty("valor_pis");
    const mun = toProviderPayload({ ...d, service: { ...d.service, standard: "municipal" } }, refs.company, refs.branches.matriz, c, { reform: true });
    expect(mun.servico).toMatchObject({ ibs_cbs_base_calculo: 950, cbs_aliquota: 10.4, cbs_valor: 98.8, ibs_uf_valor: 0.48, ibs_mun_valor: 0.48 });
    expect(toProviderPayload(d, refs.company, refs.branches.matriz, c)).not.toHaveProperty("codigo_nbs");
  });
  it("cadastro do serviço guarda os códigos, confere o formato e a prontidão", async () => {
    const s = await store.create("products", { companyId: refs.company.id, code: "SV27", name: "Serviço 27", type: "service", active: true });
    await expect(saveServiceReform(admin(), s.id, { nbs: "123" })).rejects.toThrow(/9 dígitos/);
    const c = await cfg();
    const get = async (on: boolean) => nfseReadiness(store, refs.company.id, c, on, [await store.getOrThrow("products", s.id)]);
    expect((await get(false)).missing).toHaveLength(2);
    await saveServiceReform(admin(), s.id, CODES);
    expect(await store.get("products", s.id)).toMatchObject({ nbsCode: "113011000", serviceIndOp: "100301", ibsCbsCst: "000", cClassTrib: "000001" });
    expect((await get(true)).ready).toBe(true);
  });
  it("o aviso nasce desligado e só a plataforma liga", async () => {
    expect(await nfse2027NoticeOn(store)).toBe(false);
    await expect(setNfse2027Notice(manager, true)).rejects.toThrow();
    await setNfse2027Notice(admin(), true);
    expect(await nfse2027NoticeOn(store)).toBe(true);
    await setNfse2027Notice(admin(), false);
  });
});

describe("casos da revisão", () => {
  const nfeDoc = (its: any[], o: Record<string, any> = {}) => store.create("fiscal_documents", {
    companyId: refs.company.id, branchId: matriz(), model: "nfe", ref: `r27-${++n}`, status: "queued", operationType: "saida", purpose: "normal", nature: "Venda", series: "1", provider: "simulated", environment: "homologacao", originType: "manual",
    issuedAt: "2027-01-02T15:00:00.000Z", items: its, totals: { products: 100000, discount: 0, freight: 0, insurance: 0, other: 0, icmsBase: 100000, icms: 18000, pis: 1650, cofins: 7600, approxTax: 0, total: 100000 }, total: 100000, payments: [{ kind: "none", amount: 0 }],
    recipient: { name: "Cliente Teste", doc: "06990590000123", ie: "111111111111", address: { uf: "SP", cityCode: "3550308", cityName: "São Paulo", street: "Rua A", number: "1", district: "Centro", zip: "01001000" } }, attempts: 0, ...o,
  });
  it("montada antes do início da adesão: busca a classificação e leva IBS/CBS no lugar do PIS/COFINS", async () => {
    await reform(true, "2027-01-01");
    const its = await items();
    expect(its[0].ibsCbs).toBeUndefined();
    at("2027-01-02");
    const d = await nfeDoc(its);
    await transmitDocument(admin(), d.id);
    expect((await store.getOrThrow("fiscal_documents", d.id)).items[0]).toMatchObject({ pisCst: "08", pis: 0, ibsCbs: { cst: "000", cbs: 8528, ibs: 82 } });
  });
  it("produto sem classificação não perde PIS/COFINS sem levar IBS/CBS", async () => {
    const tg = await store.create("tax_groups", { companyId: refs.company.id, name: "Sem reforma", regime: "normal", cfopInternal: "5102", cfopInterstate: "6102", cfopReturn: "1202", cstCsosn: "00", icmsRateBps: 1800, pisCst: "01", pisRateBps: 165, cofinsCst: "01", cofinsRateBps: 760, active: true });
    at("2027-01-02");
    const [i] = await buildItems(admin(), [{ skuId: sku.id, qty: 1000, unitPrice: 100000, discount: 0, taxGroupId: tg.id }], { branchId: matriz(), kind: "sale" });
    expect(i).toMatchObject({ pisCst: "01", pis: 1650, cofins: 7600 });
    expect(i.ibsCbs).toBeUndefined();
  });
  it("cópia assinada guardada: a nota não muda mesmo com a alíquota corrigida", async () => {
    at("2027-01-02");
    const its = (await items()).map((i) => ({ ...i, ibsCbs: { ...i.ibsCbs!, cbsRateBps: 999 } }));
    const d = await nfeDoc(its);
    await store.create("fiscal_sefaz_state", { companyId: refs.company.id, branchId: matriz(), ref: d.ref, model: "nfe", environment: "homologacao", status: "sent", data: {} }, detId("sefazstate", d.ref));
    await transmitDocument(admin(), d.id);
    expect((await store.getOrThrow("fiscal_documents", d.id)).items[0].ibsCbs.cbsRateBps).toBe(999);
  });
  it("virada do ano no fuso da UF da filial", async () => {
    const mt = await store.create("branches", { companyId: refs.company.id, name: "Filial MT", code: "MT1", uf: "MT", status: "active" });
    expect(await fiscalDate(store, mt.id, "2027-01-01T03:30:00.000Z")).toBe("2026-12-31");
    expect(await fiscalDate(store, matriz(), "2027-01-01T03:30:00.000Z")).toBe("2027-01-01");
  });
  it("nota de serviço pendente: preencher o cadastro e transmitir de novo resolve", async () => {
    at("2027-01-05");
    const p = await store.create("products", { companyId: refs.company.id, code: `SV${++n}`, name: "Serviço R", type: "service", active: true });
    const d = await createNfse(admin(), nfse({ serviceProductId: p.id }));
    expect((await send(d.id)).status).toBe("pending");
    await saveServiceReform(admin(), p.id, CODES);
    const a = await send(d.id);
    expect(a.attempts).toBe(1);
    expect(a.service.ibsCbs).toMatchObject({ cst: "000" });
  });
  it("envio direto: nota de dezembro reenviada em janeiro sem códigos fica pendente", async () => {
    const d = await createNfse(admin(), nfse({ competence: "2026-12-22" }));
    at("2027-01-05");
    const doc = { ...d, issuedAt: "2026-12-22T15:00:00.000Z" } as Doc;
    expect(await nfseReformIssues(store, { ...doc, provider: "focusnfe" } as Doc, await cfg())).toEqual([]);
    expect(await nfseReformIssues(store, { ...doc, provider: "nfse_nacional" } as Doc, await cfg())).toHaveLength(1);
  });
  it("EFD-Contribuições: nota de serviço de 2027 entra com CST 08, sem valores", () => {
    const svc = { id: "1", href: "/x", branchId: "b", partCode: null, sit: "00", series: "1", number: "1", accessKey: "", issueDate: "2027-01-05", competence: "2027-01-05", amount: 100000, discount: 0, iss: 5000, pisWithheld: 0, cofinsWithheld: 0, itemCode: "S", description: "Serviço" };
    const run = (extra: object) => {
      const est: any = { cnpj: "11222333000181", name: "Empresa", uf: "SP", cityCode: "3550308", ie: "", im: "", suframa: "" };
      const r = buildEfdContribuicoes({ period: { from: "2027-01-01", to: "2027-01-31", year: 2027, month: 1 } as any, finality: "0", previousReceipt: "", regime: "cumulative", activity: "1", company: est, accountant: { name: "C", cpf: "", crc: "" } as any, establishments: [{ branchId: "b", establishment: est, participants: [], units: [], items: [], docs: [], services: [{ ...svc, ...extra } as any] }] });
      return r.lines.filter((l) => /^\|A170\|/.test(l));
    };
    expect(run({ noPisCofins: true }).find((l) => l.startsWith("|A170|"))).toMatch(/\|08\|0,00\|/);
    expect(run({}).find((l) => l.startsWith("|A170|"))).toMatch(/\|01\|1000,00\|/);
  });
});

describe("DPS nacional no esquema oficial 1.01", () => {
  it("com IBS/CBS passa no esquema; sem, fica igual à de antes", () => {
    const base: DpsInput = {
      environment: "homologacao", issuedAt: "2027-01-05T10:00:00-03:00", competence: "2027-01-05", series: "1", number: 7, cityCode: "3550308", provider: { doc: "11222333000181", opSimpNac: 1 },
      service: { placeCityCode: "3550308", nationalCode: "170101", description: "Serviço" }, values: { amount: 36000, tribISSQN: 1, issWithheld: false, issRateBps: null, approxTaxes: { federal: 0, state: 0, municipal: 0 } },
    };
    expect(buildDpsXml(base).xml).not.toContain("IBSCBS");
    const ibsCbs = { cst: "000", cClassTrib: "000001", indOp: "100301", finalConsumer: false };
    expect(() => buildDpsXml({ ...base, ibsCbs })).toThrow(/NBS/);
    const { xml } = buildDpsXml({ ...base, service: { ...base.service, nbs: "113011000" }, ibsCbs });
    expect(xml).toMatch(/<\/valores><IBSCBS><finNFSe>0<\/finNFSe>/);
    try { execFileSync("xmllint", ["--version"], { stdio: "ignore" }); } catch { return; }
    const dir = mkdtempSync(path.join(tmpdir(), "dps27-"));
    cpSync(path.join(__dirname, "fixtures/nfse-nacional/xsd-1.01"), dir, { recursive: true });
    const f = path.join(dir, "tiposSimples_v1.01.xsd");
    writeFileSync(f, readFileSync(f, "utf8").replace('value="^0{0,4}\\d{1,5}$"', 'value="0{0,4}\\d{1,5}"'));
    writeFileSync(path.join(dir, "d.xml"), xml);
    let err = "";
    try { execFileSync("xmllint", ["--noout", "--schema", path.join(dir, "DPS_v1.01.xsd"), path.join(dir, "d.xml")], { stdio: "pipe" }); } catch (e: any) { err = String(e.stderr); }
    rmSync(dir, { recursive: true, force: true });
    expect(err.split("\n").filter((l) => l.includes("error") && !/Signature/.test(l))).toEqual([]);
  });
});
