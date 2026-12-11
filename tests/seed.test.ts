import { describe, it, expect } from "vitest";
import { freshStore } from "./helpers";
import { seedDemo } from "@/domain/seed";
import { listAll } from "@/lib/db";

describe("seed de demonstração", () => {
  it("carrega e é repetível sem duplicar", async () => {
    const store = freshStore();
    const r1 = await seedDemo(store, { historyDays: 5 });
    const sales1 = await listAll(store, "sales");
    expect(sales1.length).toBeGreaterThan(5);
    const r2 = await seedDemo(store, { historyDays: 5 });
    expect(r2.companyId).toBe(r1.companyId);
    const sales2 = await listAll(store, "sales");
    expect(sales2.length).toBe(sales1.length);
    // compras sem pedido (COM-03/04/09): nota manual concluída e XML em conferência, sem duplicar na repetição
    const noOrder = (await listAll(store, "receipts")).filter((r) => r.orderLink === "without_order" && r.status !== "cancelled");
    expect(noOrder.map((r) => `${r.origin}:${r.status}`).sort()).toEqual(["manual:confirmed", "xml:draft"]);
    const xmlDraft = noOrder.find((r) => r.origin === "xml")!;
    expect(xmlDraft.items.filter((i: any) => !i.skuId)).toHaveLength(2);
    expect(xmlDraft.items[0].entryCfop).toBe("1403");
    // estoque físico nunca negativo na demonstração
    const bals = await listAll(store, "stock_balances");
    expect(bals.every((b) => b.physical >= 0)).toBe(true);
    // documentos fiscais simulados autorizados
    const docs = await listAll(store, "fiscal_documents");
    expect(docs.length).toBeGreaterThan(0);
    expect(docs.every((d) => d.isSimulated)).toBe(true);
  });

  // `npm run seed` carrega 45 dias de histórico, e o histórico consome o estoque inicial (dos 60 cadernos da Matriz,
  // sobravam 5). Os outros testes carregam de 1 a 7 dias e não pegavam: a carga parava em "Estoque insuficiente —
  // CADERNO" no pedido da Escola, e a venda do kit e a transferência recebida com avaria só saíam numa segunda carga.
  // Só em memória: no Postgres a carga longa leva minutos e não testa nada a mais.
  it.skipIf(process.env.TEST_STORE === "postgres")("a carga padrão do npm run seed (45 dias) sai completa na primeira vez", async () => {
    const store = freshStore();
    const r: any = await seedDemo(store, { historyDays: 45 });
    expect(r.done).toBe(true);
    const m = r.modules;
    expect(m.salesDocuments.partialSale).toBeTruthy();
    expect(typeof m.kits.kitSale).toBe("number");
    expect(m.stock.partial).toBeTruthy();
    // pedido da Escola: 8 cadernos faturados no PDV, o restante continua reservado para o pedido
    const order = (await listAll(store, "sales_documents")).find((d) => d.type === "order" && d.status === "partial");
    expect(order?.invoicedQtyTotal).toBe(8000);
    const reserved = await listAll(store, "stock_reservations", { filters: [["eq", "originId", order!.id], ["eq", "status", "active"]] });
    expect(reserved.reduce((s, x) => s + x.qty, 0)).toBeGreaterThan(0);
    expect((await listAll(store, "stock_balances")).every((b) => b.physical >= 0)).toBe(true);
    // a segunda carga não cria venda, transferência nem entrada de estoque
    const counts = async () => Promise.all((["sales", "transfers", "stock_movements"] as const).map(async (t) => (await listAll(store, t)).length));
    const before = await counts();
    expect((await seedDemo(store, { historyDays: 45 })).done).toBe(true);
    expect(await counts()).toEqual(before);
  }, 120_000);

  it("retoma uma carga interrompida pelo prazo sem duplicar caixas nem vendas", async () => {
    const store = freshStore();
    // prazo já esgotado: grava a base e para antes do primeiro dia de histórico
    const r1 = await seedDemo(store, { historyDays: 3, deadline: 0 });
    expect(r1.done).toBe(false);
    expect((await listAll(store, "sales")).length).toBe(0);
    const r2 = await seedDemo(store, { historyDays: 3 });
    expect(r2.done).toBe(true);
    const sessions = await listAll(store, "cash_sessions");
    // 3 dias × 2 terminais fechados + o caixa aberto de hoje
    expect(sessions.filter((s) => s.status === "open").length).toBe(1);
    const sales = await listAll(store, "sales");
    const r3 = await seedDemo(store, { historyDays: 3 });
    expect(r3.done).toBe(true);
    expect((await listAll(store, "sales")).length).toBe(sales.length);
    expect((await listAll(store, "cash_sessions")).length).toBe(sessions.length);
  });
});
