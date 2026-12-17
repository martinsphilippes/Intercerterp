import { describe, it, expect, beforeAll } from "vitest";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import type { Doc, Store } from "@/lib/db/types";
import { buildItems, computeTotals, ipiPayloadItem, validateDocument, type BuildRecipient } from "@/domain/fiscal/service";
import { computeItemIpi, isValidIpiCst } from "@/domain/fiscal/ipi";
import { computeItemComplete, type CompleteSettings } from "@/domain/fiscal/tax-complete";
import { buildNfeXml, type Emitter } from "@/domain/fiscal/sefaz/xml-nfe";
import { saveTaxGroup } from "@/domain/products";

/**
 * IPI na emissão (02.07): o CST/alíquota do grupo tributário passa a ir para a NF-e do regime normal.
 * Valores em centavos; item de R$ 1.000,00 (qty 1, preço 100000).
 */

let store: Store;
let refs: DemoRefs;
let skuIpi: string;
let skuSemIpi: string;
const CONTRIB = (uf: string): BuildRecipient => ({ uf, ie: "110042490114", ieIndicator: "1", finalConsumer: false });
const CONSUMER = (uf: string): BuildRecipient => ({ uf, ie: null, ieIndicator: "9", finalConsumer: true });

beforeAll(async () => {
  store = freshStore();
  refs = await seedBase(store);
  const sd = refs.seeder;
  const ctx = await refs.ctxFor("admin", "matriz");
  const g = await saveTaxGroup(ctx, { name: "Indústria — IPI 10%", regime: "normal", cstCsosn: "00", cfopInternal: "5101", cfopInterstate: "6101", icmsRateBps: 1800, pisCst: "01", pisRateBps: 165, cofinsCst: "01", cofinsRateBps: 760, ipiCst: "50", ipiRateBps: 1000, ipiEnq: "" });
  const gSem = await saveTaxGroup(ctx, { name: "Regime normal sem IPI", regime: "normal", cstCsosn: "00", cfopInternal: "5102", icmsRateBps: 1800, pisCst: "01", pisRateBps: 165, cofinsCst: "01", cofinsRateBps: 760 });
  for (const [key, tg] of [["ipi", g], ["semipi", gSem]] as const) {
    const p = await sd.put("products", `prod-${key}`, { companyId: refs.company.id, type: "product", code: `P-${key}`, name: `Produto ${key}`, unitCode: "UN", ncm: "84713012", origin: "0", taxGroupId: (tg as Doc).id, status: "active", active: true });
    const k = await sd.put("skus", `sku-${key}`, { companyId: refs.company.id, productId: p.id, sku: `P-${key}`, name: p.name, unitCode: "UN", active: true, costTotal: 1000 });
    if (key === "ipi") skuIpi = k.id;
    else skuSemIpi = k.id;
  }
  await store.update("companies", refs.company.id, { regime: "normal", crt: "3" });
}, 240000);

async function items(sku: string, o: { model?: "nfe" | "nfce"; recipient?: BuildRecipient | null; kind?: "sale" | "sale_return" } = {}) {
  const ctx = await refs.ctxFor("admin", "matriz");
  const its = await buildItems(ctx, [{ skuId: sku, qty: 1000, unitPrice: 100000, discount: 0 }], { branchId: refs.branches.matriz.id, kind: o.kind ?? "sale", model: o.model ?? "nfe", recipient: o.recipient === undefined ? CONTRIB("SP") : o.recipient });
  return { item: its[0], totals: computeTotals(its) };
}

describe("IPI — regra pura", () => {
  it("só NF-e do regime normal com CST do IPI; CST tributado calcula, isento/suspenso não", () => {
    expect(computeItemIpi({ model: "nfce", simples: false, cst: "50", rateBps: 1000, net: 100000 })).toBeNull();
    expect(computeItemIpi({ model: "nfe", simples: true, cst: "50", rateBps: 1000, net: 100000 })).toBeNull();
    expect(computeItemIpi({ model: "nfe", simples: false, cst: "", rateBps: 1000, net: 100000 })).toBeNull();
    expect(computeItemIpi({ model: "nfe", simples: false, cst: "50", rateBps: 1000, net: 100000 })).toEqual({ cst: "50", enq: "999", base: 100000, rateBps: 1000, value: 10000 });
    expect(computeItemIpi({ model: "nfe", simples: false, cst: "53", rateBps: 1000, enq: "301", net: 100000 })).toEqual({ cst: "53", enq: "301", base: 0, rateBps: 0, value: 0 });
    expect(isValidIpiCst("50")).toBe(true);
    expect(isValidIpiCst("7")).toBe(false);
  });

  it("tributação completa: IPI entra na base da ST e, para consumidor final, na base do ICMS próprio", () => {
    const s: CompleteSettings = { taxOn: true, creditOn: false, pisCofinsExcludeIcms: false, difalDefaultMode: "fora", difalModeByUf: {}, ufRates: {}, simplesCreditBps: null };
    const base = { net: 100000, cst: "10", simples: false, model: "nfe" as const, saida: true, interstate: false, emitUf: "SP", destUf: "SP", origin: "0", nonContributor: false, finalConsumer: false, group: { stMvaBps: 4000, stRateBps: 1800 } as unknown as Doc, icmsRateBps: 1800, icmsBaseReductionBps: 0, pisRateBps: 0, cofinsRateBps: 0 };
    const sem = computeItemComplete(base, s);
    const com = computeItemComplete({ ...base, ipi: 10000 }, s);
    expect(sem.tc?.st?.base).toBe(140000); // 1.000 × 1,40
    expect(com.tc?.st?.base).toBe(154000); // (1.000 + 100) × 1,40
    expect(com.icmsBase).toBe(100000); // contribuinte: IPI fora da base do ICMS próprio
    const cf = computeItemComplete({ ...base, cst: "00", ipi: 10000, finalConsumer: true }, s);
    expect(cf.icmsBase).toBe(110000);
  });
});

describe("IPI — itens e totais da NF-e", () => {
  it("venda a contribuinte: IPI de 10% soma no total e fica fora da base do ICMS", async () => {
    const { item, totals } = await items(skuIpi);
    expect(item.ipi).toEqual({ cst: "50", enq: "999", base: 100000, rateBps: 1000, value: 10000 });
    expect(item.icmsBase).toBe(100000);
    expect(item.icms).toBe(18000);
    expect(item.pis).toBe(1650); // PIS/COFINS sem mudança
    expect(totals.ipi).toBe(10000);
    expect(totals.total).toBe(110000);
  });

  it("consumidor final não contribuinte: IPI também na base do ICMS", async () => {
    const { item, totals } = await items(skuIpi, { recipient: CONSUMER("SP") });
    expect(item.icmsBase).toBe(110000);
    expect(item.icms).toBe(19800);
    expect(totals.total).toBe(110000);
  });

  it("NFC-e, devolução e grupo sem IPI ficam como antes (sem IPI e sem chave nova nos totais)", async () => {
    const nfce = await items(skuIpi, { model: "nfce", recipient: null });
    expect(nfce.item.ipi).toBeUndefined();
    expect(nfce.totals.total).toBe(100000);
    expect("ipi" in nfce.totals).toBe(false);
    const dev = await items(skuIpi, { kind: "sale_return" });
    expect(dev.item.ipi).toBeUndefined();
    const sem = await items(skuSemIpi);
    expect(sem.item.ipi).toBeUndefined();
    expect("ipi" in sem.totals).toBe(false);
    expect(sem.totals.total).toBe(100000);
  });

  it("Simples Nacional não destaca IPI", async () => {
    await store.update("companies", refs.company.id, { regime: "simples", crt: "1" });
    try {
      const { item, totals } = await items(skuIpi);
      expect(item.ipi).toBeUndefined();
      expect(totals.total).toBe(100000);
    } finally {
      await store.update("companies", refs.company.id, { regime: "normal", crt: "3" });
    }
  });

  it("pagamento sem o IPI: a pendência explica o motivo", async () => {
    const { item, totals } = await items(skuIpi);
    const company = await store.getOrThrow("companies", refs.company.id);
    const doc = { model: "nfe", items: [item], totals, payments: [{ kind: "pix", amount: 100000 }], recipient: { doc: "06990590000123", name: "Cliente", address: { uf: "SP", cityCode: "3550308", street: "Rua A" } } } as unknown as Doc;
    const issues = validateDocument(doc, { ...company, cnpj: "11222333000181", ie: "110042490114" }, null);
    expect(issues.some((i) => /IPI destacado \(R\$\s100,00\)/.test(i))).toBe(true);
  });
});

describe("IPI — envio (Focus e XML da SEFAZ)", () => {
  const emitter: Emitter = { cnpj: "11222333000181", name: "Indústria Teste Ltda", tradeName: "Teste", ie: "110042490114", crt: "3", address: { street: "Rua das Flores", number: "100", district: "Centro", cityCode: "3550308", cityName: "São Paulo", uf: "SP", zip: "01001000" } };
  const payload = (item: Record<string, any>, total: number) => ({
    natureza_operacao: "Venda de produção", data_emissao: "2026-12-17T13:00:00.000Z", tipo_documento: 1, finalidade_emissao: 1, cnpj_emitente: emitter.cnpj, presenca_comprador: 1, consumidor_final: 0, local_destino: 1, modalidade_frete: 9,
    valor_frete: 0, valor_seguro: 0, valor_outras_despesas: 0, valor_desconto: 0, valor_produtos: 1000, valor_total: total, numero: 1, serie: "1",
    cnpj_destinatario: "06990590000123", nome_destinatario: "Cliente", indicador_inscricao_estadual_destinatario: 1, inscricao_estadual_destinatario: "110042490301",
    logradouro_destinatario: "Rua Augusta", numero_destinatario: "110", bairro_destinatario: "Consolação", municipio_destinatario: "São Paulo", uf_destinatario: "SP", cep_destinatario: "01305000", codigo_municipio_destinatario: "3550308",
    items: [{ numero_item: 1, codigo_produto: "P-ipi", descricao: "Produto", cfop: "5101", codigo_ncm: "84713012", unidade_comercial: "UN", quantidade_comercial: 1, valor_unitario_comercial: 1000, unidade_tributavel: "UN", quantidade_tributavel: 1, valor_unitario_tributavel: 1000, valor_bruto: 1000, icms_origem: 0, icms_situacao_tributaria: "00", icms_modalidade_base_calculo: 3, icms_base_calculo: 1000, icms_aliquota: 18, icms_valor: 180, pis_situacao_tributaria: "07", cofins_situacao_tributaria: "07", inclui_no_total: 1, ...item }],
    formas_pagamento: [{ forma_pagamento: "17", valor_pagamento: total }],
  });

  it("campos do item para o provedor e grupo IPI no XML (entre ICMS e PIS), com vIPI no total", () => {
    const f = ipiPayloadItem({ cst: "50", enq: "999", base: 100000, rateBps: 1000, value: 10000 });
    expect(f).toEqual({ ipi_situacao_tributaria: "50", ipi_codigo_enquadramento_legal: "999", ipi_base_calculo: 1000, ipi_aliquota: 10, ipi_valor: 100 });
    expect(ipiPayloadItem({ cst: "52", enq: "999", base: 0, rateBps: 0, value: 0 })).toEqual({ ipi_situacao_tributaria: "52", ipi_codigo_enquadramento_legal: "999" });
    expect(ipiPayloadItem(null)).toEqual({});
    const xml = buildNfeXml(payload(f, 1100), { model: "nfe", environment: "homologacao", emitter, cNF: "87654320" }).xml;
    expect(xml).toContain("<IPI><cEnq>999</cEnq><IPITrib><CST>50</CST><vBC>1000.00</vBC><pIPI>10.0000</pIPI><vIPI>100.00</vIPI></IPITrib></IPI>");
    expect(xml.indexOf("</ICMS><IPI>")).toBeGreaterThan(0);
    expect(xml.indexOf("</IPI><PIS>")).toBeGreaterThan(0);
    expect(xml).toContain("<vIPI>100.00</vIPI><vIPIDevol>0.00</vIPIDevol>");
    expect(xml).toContain("<vNF>1100.00</vNF>");
    const nt = buildNfeXml(payload(ipiPayloadItem({ cst: "52", enq: "999", base: 0, rateBps: 0, value: 0 }), 1000), { model: "nfe", environment: "homologacao", emitter, cNF: "87654320" }).xml;
    expect(nt).toContain("<IPI><cEnq>999</cEnq><IPINT><CST>52</CST></IPINT></IPI>");
  });

  it("sem IPI o XML fica igual ao de antes (sem grupo e vIPI zerado)", () => {
    const xml = buildNfeXml(payload({}, 1000), { model: "nfe", environment: "homologacao", emitter, cNF: "87654320" }).xml;
    expect(xml).not.toContain("<IPI>");
    expect(xml).toContain("<vIPI>0.00</vIPI>");
  });
});

describe("IPI — ajustes da revisão", () => {
  it("nota de entrada (ou natureza de entrada) não leva IPI", async () => {
    const ctx = await refs.ctxFor("admin", "matriz");
    const its = await buildItems(ctx, [{ skuId: skuIpi, qty: 1000, unitPrice: 100000, discount: 0 }], { branchId: refs.branches.matriz.id, kind: "other", model: "nfe", recipient: CONTRIB("SP"), operationType: "entrada" });
    expect(its[0].ipi).toBeUndefined();
    expect(computeTotals(its).total).toBe(100000);
  });

  it("CST do IPI conferido pelo tipo da nota", () => {
    expect(isValidIpiCst("50", "saida")).toBe(true);
    expect(isValidIpiCst("00", "saida")).toBe(false);
    expect(isValidIpiCst("49", "entrada")).toBe(true);
    expect(isValidIpiCst("99", "entrada")).toBe(false);
  });

  it("consumidor final: o item marca que o IPI entrou na base do ICMS (redução de base do SPED)", async () => {
    const { item } = await items(skuIpi, { recipient: CONSUMER("SP") });
    expect(item.ipi?.inIcmsBase).toBe(true);
    const contrib = await items(skuIpi);
    expect(contrib.item.ipi?.inIcmsBase).toBeUndefined();
  });
});
