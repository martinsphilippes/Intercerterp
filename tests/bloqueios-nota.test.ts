import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import "@/domain/jobs-registry";
import { listAll } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { getFiscalConfig, saveFiscalConfig } from "@/domain/fiscal/service";
import { nfceValueRule, nfeBuyerMissing } from "@/domain/fiscal/nfce-rules";
import { nfeInsteadReadiness, saleNoteRule } from "@/domain/fiscal/nfce-limit";
import { createNfeForSale } from "@/domain/fiscal/nfe";
import { cancelSale, finalizeSale, lateSaleNote, processReturn, refreshSaleFiscal, returnableItems, saleHasActiveNfce, type FinalizeSaleInput } from "@/domain/sales";
import { openSession } from "@/domain/cash";
import { runDueJobs } from "@/lib/core/jobs";
import { cartToSaleInput } from "@/domain/carts";

/** Parte 2: venda com o prazo de cancelamento da nota encerrado e limite de valor da NFC-e no Ceará (regras-assumidas §89). */

let store: Store;
let refs: DemoRefs;
let buyer: Doc;
const matriz = () => refs.branches.matriz.id;
const admin = () => refs.ctxFor("admin", "matriz");
const ceAddress = { type: "principal", street: "Rua São Pedro", number: "10", district: "Centro", cityName: "Juazeiro do Norte", cityCode: "2307304", uf: "CE", zip: "63010010" };
const run = async () => { for (let i = 0; i < 3; i++) await runDueJobs(store, { limit: 50 }); };

async function sell(key: string, total: number, extra: Partial<FinalizeSaleInput> = {}) {
  const s = await finalizeSale(await admin(), {
    idemKey: key, terminalId: refs.terminals.cx1.id, items: [{ skuId: refs.skus["bone-u"].id, qty: 1000, unitPrice: total }],
    payments: [{ methodId: refs.methods.dinheiro.id, amount: total, received: total }], ...extra,
  });
  await run();
  // NF-e responde em duas etapas: a consulta da tela de conclusão traz a autorização
  if ((await store.get("sales", s.id))!.fiscalStatus === "processing") await refreshSaleFiscal(await admin(), s.id);
  const sale = (await store.get("sales", s.id))!;
  return { sale, doc: sale.fiscalDocumentId ? (await store.get("fiscal_documents", sale.fiscalDocumentId))! : null };
}
const age = (id: string, minutes: number) => store.update("fiscal_documents", id, { authorizedAt: new Date(Date.now() - minutes * 60000).toISOString() });
const docsOf = (saleId: string) => listAll(store, "fiscal_documents", { filters: [["eq", "originId", saleId]] });

beforeAll(async () => {
  store = freshStore();
  refs = await seedBase(store);
  await openSession(await admin(), { terminalId: refs.terminals.cx1.id, openingFund: 100000 });
  buyer = await store.update("customers", refs.customers.ana.id, { addresses: [ceAddress] });
});

describe("cancelar a venda depois do prazo da nota", () => {
  it("dentro do prazo cancela como sempre", async () => {
    const { sale } = await sell("bl-ok", 4490);
    expect(await lateSaleNote(store, sale)).toBeNull();
    expect((await cancelSale(await admin(), sale.id, "Desistiu", { goodsLeft: false })).status).toBe("cancelled");
  });

  it("fora do prazo recusa, não muda nada e a devolução resolve com a nota de entrada", async () => {
    const ctx = await admin();
    const { sale, doc } = await sell("bl-late", 4490);
    await age(doc!.id, 31);
    expect((await lateSaleNote(store, sale))!.label).toBe(`NFC-e nº ${doc!.number}`);
    await expect(cancelSale(ctx, sale.id, "Desistiu", { goodsLeft: false })).rejects.toMatchObject({ code: "cancel_deadline" });
    expect((await store.get("sales", sale.id))!.status).toBe("completed");
    expect((await store.get("fiscal_documents", doc!.id))!.status).toBe("authorized");
    const items = await returnableItems(store, sale.id);
    const ret = await processReturn(ctx, { saleId: sale.id, idemKey: "bl-ret", reason: "Arrependimento da compra", items: items.map((i) => ({ saleItemId: i.id, qty: i.returnable, condition: "resellable" as const, reason: "Arrependimento da compra" })), compensation: "refund", refundMethod: "cash", terminalId: refs.terminals.cx1.id });
    await run();
    const nfe = (await docsOf(ret.id))[0];
    expect(nfe).toMatchObject({ model: "nfe", purpose: "devolucao", operationType: "entrada" });
    expect(nfe.service.referencedKeys).toEqual([doc!.accessKey]);
  });

  it("venda já cancelada pode ser repetida, mesmo com o prazo encerrado", async () => {
    const ctx = await admin();
    const { sale, doc } = await sell("bl-rep", 4490);
    await cancelSale(ctx, sale.id, "Desistiu", { goodsLeft: false });
    await store.update("fiscal_documents", doc!.id, { status: "authorized" });
    await age(doc!.id, 90);
    expect((await cancelSale(ctx, sale.id, "Desistiu", { goodsLeft: false })).status).toBe("cancelled");
  });

  it("sem nota autorizada ou sem a unidade de devoluções, o operador não fica sem saída", async () => {
    const ctx = await admin();
    const semNota = await sell("bl-sem", 4490, { emitFiscal: false });
    expect((await cancelSale(ctx, semNota.sale.id, "Desistiu")).status).toBe("cancelled");
    const { sale, doc } = await sell("bl-unid", 4490);
    await age(doc!.id, 31);
    expect((await cancelSale(ctx, sale.id, "Desistiu", { goodsLeft: false, allowLateNote: true })).status).toBe("cancelled");
  });

  it("respeita o prazo configurado pela empresa", async () => {
    const ctx = await admin();
    const cfg = (await getFiscalConfig(store, ctx.companyId, matriz()))!;
    const { sale, doc } = await sell("bl-cfg", 4490);
    await age(doc!.id, 45);
    await store.update("fiscal_configs", cfg.id, { nfceCancelMinutes: 60 });
    expect(await lateSaleNote(store, sale)).toBeNull();
    await store.update("fiscal_configs", cfg.id, { nfceCancelMinutes: cfg.nfceCancelMinutes ?? null });
    expect(await lateSaleNote(store, sale)).not.toBeNull();
  });
});

describe("limite da NFC-e", () => {
  it("regra pura: NF-e só no Ceará, acima de R$ 10.000,00; a partir desse valor, CPF ou CNPJ em todos os estados", () => {
    expect(nfceValueRule("CE", 1_000_001)).toBe("nfe");
    expect(nfceValueRule("ce", 1_000_000)).toBe("buyer");
    expect(nfceValueRule("CE", 999_999)).toBeNull();
    for (const uf of ["SP", "BA", "", null]) expect(nfceValueRule(uf, 5_000_000)).toBe("buyer");
  });

  it("o que falta no cliente", () => {
    expect(nfeBuyerMissing(null)).toHaveLength(1);
    expect(nfeBuyerMissing({ doc: "", addresses: [] })).toEqual(["CPF ou CNPJ", "rua", "cidade", "estado"]);
    expect(nfeBuyerMissing(buyer)).toEqual([]);
  });

  it("fora do Ceará a NFC-e acima do valor sai com o CPF do cliente", async () => {
    const { doc } = await sell("bl-sp", 1_200_000, { cpfOnInvoice: "52998224725" });
    expect(doc).toMatchObject({ model: "nfce", status: "authorized" });
  });

  describe("loja no Ceará", () => {
    beforeAll(async () => {
      const b = (await store.get("branches", matriz()))!;
      await store.update("branches", matriz(), { uf: "CE", cityCode: "2307304", cityName: "Juazeiro do Norte", address: { ...b.address, ...ceAddress } });
    });

    it("sem escolher a NF-e recusa antes de gravar venda ou pagamento", async () => {
      const before = (await store.list("sales", { limit: 1 })).total;
      await expect(sell("bl-ce-1", 1_000_001, { customerId: buyer.id })).rejects.toMatchObject({ code: "nfce_limit" });
      await expect(sell("bl-ce-2", 1_000_001, { noteModel: "nfe" })).rejects.toMatchObject({ code: "nfe_buyer" });
      await store.update("customers", buyer.id, { addresses: [] });
      await expect(sell("bl-ce-3", 1_000_001, { noteModel: "nfe", customerId: buyer.id })).rejects.toThrow(/rua, cidade, estado/);
      await store.update("customers", buyer.id, { addresses: [ceAddress] });
      expect((await store.list("sales", { limit: 1 })).total).toBe(before);
    });

    it("com a NF-e escolhida emite uma só nota, modelo 55, e a venda acompanha a situação dela", async () => {
      const ctx = await admin();
      const { sale, doc } = await sell("bl-ce-nfe", 1_200_000, { noteModel: "nfe", customerId: buyer.id });
      expect(sale).toMatchObject({ noteModel: "nfe", fiscalStatus: "authorized" });
      expect(doc).toMatchObject({ model: "nfe", ref: `nfe-sale-${sale.id}`, status: "authorized", total: 1_200_000, purpose: "normal", operationType: "saida" });
      expect(doc!.items[0].cfop).toMatch(/^5/);
      expect(await docsOf(sale.id)).toHaveLength(1);
      await finalizeSale(ctx, { idemKey: "bl-ce-nfe", terminalId: refs.terminals.cx1.id, items: [], payments: [] });
      expect(await docsOf(sale.id)).toHaveLength(1);
      // cancelamento: também pergunta se a mercadoria saiu; dentro das 24 horas cancela a venda e a nota
      expect(await saleHasActiveNfce(store, sale)).toBe(true);
      await expect(cancelSale(ctx, sale.id, "Desistiu", { goodsLeft: true })).rejects.toThrow(/a NF-e não pode ser cancelada/);
      await cancelSale(ctx, sale.id, "Desistiu", { goodsLeft: false });
      await run();
      expect((await store.get("fiscal_documents", doc!.id))!.status).toBe("cancelled");
      expect((await store.get("sales", sale.id))!.fiscalStatus).toBe("cancelled");
    });

    it("a NF-e da venda tem o prazo de cancelamento dela (24 horas)", async () => {
      const { sale, doc } = await sell("bl-ce-24", 1_200_000, { noteModel: "nfe", customerId: buyer.id });
      await age(doc!.id, 23 * 60);
      expect(await lateSaleNote(store, sale)).toBeNull();
      await age(doc!.id, 25 * 60);
      expect((await lateSaleNote(store, sale))!.label).toBe(`NF-e nº ${doc!.number}`);
    });

    it("valor exato: exige CPF ou CNPJ e segue com NFC-e; abaixo, a escolha de NF-e não vale", async () => {
      await expect(sell("bl-ce-10a", 1_000_000)).rejects.toMatchObject({ code: "nfce_buyer" });
      const exact = await sell("bl-ce-10b", 1_000_000, { cpfOnInvoice: "52998224725" });
      expect(exact.doc).toMatchObject({ model: "nfce", recipientDoc: "52998224725" });
      const below = await sell("bl-ce-9", 900_000, { noteModel: "nfe", customerId: buyer.id });
      expect(below.doc!.model).toBe("nfce");
      expect(below.sale.noteModel ?? null).toBeNull();
    });

    it("cliente de outro estado: a NF-e fica em rascunho para conferência", async () => {
      await store.update("customers", buyer.id, { addresses: [{ ...ceAddress, uf: "PE", cityCode: "2611606", cityName: "Recife" }] });
      const { sale, doc } = await sell("bl-ce-pe", 1_200_000, { noteModel: "nfe", customerId: buyer.id });
      await store.update("customers", buyer.id, { addresses: [ceAddress] });
      expect(doc).toMatchObject({ model: "nfe", status: "draft" });
      expect(sale.fiscalStatus).toBe("draft");
      expect((await listAll(store, "notifications", { filters: [["eq", "originId", doc!.id]] })).length).toBeGreaterThan(0);
    });

    it("nota que soma mais que a venda (IPI, ST) não é transmitida sozinha", async () => {
      const sale = (await sell("bl-ce-ipi", 1_200_000, { noteModel: "nfe", customerId: buyer.id, alreadyDelivered: true })).sale;
      await store.update("fiscal_documents", sale.fiscalDocumentId, { status: "discarded" });
      await store.update("sales", sale.id, { total: 1_190_000 });
      const doc = await createNfeForSale(await admin(), sale.id);
      expect(doc).toMatchObject({ status: "draft", ref: `nfe-sale-${sale.id}-r2` });
    });

    it("devolução de venda com NF-e: entrada referencia a NF-e, com CFOP do mesmo tipo (interna ou interestadual)", async () => {
      const ctx = await admin();
      for (const [key, out, back] of [["bl-ce-d1", "5102", "1"], ["bl-ce-d2", "6102", "2"]] as const) {
        const { sale, doc } = await sell(key, 1_200_000, { noteModel: "nfe", customerId: buyer.id });
        await store.update("fiscal_documents", doc!.id, { items: doc!.items.map((i: any) => ({ ...i, cfop: out })) });
        const [item] = await returnableItems(store, sale.id);
        const ret = await processReturn(ctx, { saleId: sale.id, idemKey: `ret-${key}`, reason: "Outro", items: [{ saleItemId: item.id, qty: item.returnable, condition: "resellable", reason: "Outro" }], compensation: "store_credit" });
        await run();
        const nfe = (await docsOf(ret.id))[0];
        expect(nfe.service.referencedKeys).toEqual([doc!.accessKey]);
        expect(nfe.items[0].cfop[0]).toBe(back);
      }
    });

    it("venda que já aconteceu sem internet entra e sai com NF-e pendente, nunca NFC-e", async () => {
      const { sale } = await sell("bl-ce-off", 1_200_000, { alreadyDelivered: true });
      const docs = await docsOf(sale.id);
      expect(docs.map((d) => d.model)).toEqual(["nfe"]);
      expect(docs[0].status).not.toBe("authorized");
    });

    it("sem emissão de nota ou com a NFC-e desligada a regra não entra", async () => {
      const ctx = await admin();
      const free = await sell("bl-ce-sem", 1_200_000, { emitFiscal: false });
      expect(free.sale.fiscalStatus).toBe("not_required");
      const cfg = (await getFiscalConfig(store, ctx.companyId, matriz()))!;
      await store.update("fiscal_configs", cfg.id, { nfceEnabled: false });
      expect(await saleNoteRule(store, ctx.companyId, matriz(), 2_000_000)).toBeNull();
      await store.update("fiscal_configs", cfg.id, { nfceEnabled: true });
      expect(await saleNoteRule(store, ctx.companyId, matriz(), 2_000_000)).toBe("nfe");
    });

    it("NF-e indisponível: desligada bloqueia; sem liberação de produção, só bloqueia se a NFC-e já estiver liberada", async () => {
      const ctx = await admin();
      const cfg = (await getFiscalConfig(store, ctx.companyId, matriz()))!;
      expect(await nfeInsteadReadiness(store, ctx.companyId, matriz())).toEqual({ blocked: null, warning: null });
      await store.update("fiscal_configs", cfg.id, { nfeEnabled: false });
      expect((await nfeInsteadReadiness(store, ctx.companyId, matriz())).blocked).toMatch(/desligada/);
      await store.update("fiscal_configs", cfg.id, { nfeEnabled: true, provider: "focusnfe", environment: "producao" });
      expect(await nfeInsteadReadiness(store, ctx.companyId, matriz())).toMatchObject({ blocked: null, warning: expect.stringMatching(/pendente/) });
      await store.update("fiscal_configs", cfg.id, { provider: cfg.provider, environment: cfg.environment });
    });
  });

  it("a escolha do atendimento chega à venda", () => {
    const cart = { id: "c", terminalId: "t", items: [] } as any;
    expect(cartToSaleInput({ ...cart, noteModel: "nfe" }, []).noteModel).toBe("nfe");
    expect("noteModel" in cartToSaleInput(cart, [])).toBe(false);
  });
});

describe("telas", () => {
  const read = (f: string) => fs.readFileSync(path.resolve(__dirname, "..", f), "utf8");
  it("o cancelamento fora do prazo leva à devolução com tudo marcado", () => {
    expect(read("src/app/(app)/vendas/actions.ts")).toMatch(/redirect: `\/vendas\/\$\{saleId\}\/devolucoes\?prazo=1`/);
    expect(read("src/app/(app)/vendas/[id]/page.tsx")).toMatch(/Cancelar por devolução/);
    expect(read("src/app/(app)/vendas/[id]/devolucoes/page.tsx")).toMatch(/full=\{fromCancel\}/);
  });
});
