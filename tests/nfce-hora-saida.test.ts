import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import "@/domain/jobs-registry";
import { listAll } from "@/lib/db";
import type { Store } from "@/lib/db/types";
import { cancelDocument, issueHeldOffline, saveFiscalConfig } from "@/domain/fiscal/service";
import { disableEnded, heldWithoutNote, offlineIssued, offlineQrOn } from "@/domain/fiscal/nfce-rules";
import { cancelSale, finalizeSale } from "@/domain/sales";
import { openSession } from "@/domain/cash";
import { runDueJobs } from "@/lib/core/jobs";

/** Hora da NFC-e guardada na fila, aviso de cliente sem nota, pergunta da mercadoria e estados sem inutilização. */

let store: Store;
let refs: DemoRefs;
const matriz = () => refs.branches.matriz.id;
const admin = () => refs.ctxFor("admin", "matriz");

beforeAll(async () => {
  store = freshStore();
  refs = await seedBase(store);
  await openSession(await admin(), { terminalId: refs.terminals.cx1.id, openingFund: 100000 });
});

async function sell(key: string) {
  const ctx = await admin();
  const s = await finalizeSale(ctx, { idemKey: key, terminalId: refs.terminals.cx1.id, items: [{ skuId: refs.skus["bone-u"].id, qty: 1000 }], payments: [{ methodId: refs.methods.dinheiro.id, amount: 4490, received: 4490 }] });
  await runDueJobs(store, { limit: 50 });
  await runDueJobs(store, { limit: 50 });
  const sale = (await store.get("sales", s.id))!;
  return { sale, doc: (await store.get("fiscal_documents", sale.fiscalDocumentId))! };
}
const events = (id: string) => listAll(store, "fiscal_events", { filters: [["eq", "documentId", id]] });

describe("NFC-e guardada na fila", () => {
  it("avisa que o cliente está sem nota e, ao sair, leva a hora do envio; a venda não muda", async () => {
    const ctx = await admin();
    await saveFiscalConfig(ctx, matriz(), { contingency: true, contingencyReason: "SEFAZ indisponível (teste)" });
    const { sale, doc } = await sell("hs-fila");
    expect(heldWithoutNote(doc)).toBe(true);
    expect(doc.statusMessage).toMatch(/Cliente SEM nota válida/);
    const old = new Date(Date.now() - 40 * 60000).toISOString();
    await store.update("fiscal_documents", doc.id, { issuedAt: old });
    await saveFiscalConfig(ctx, matriz(), { contingency: false });
    await runDueJobs(store, { limit: 50 });
    const after = (await store.get("fiscal_documents", doc.id))!;
    expect(after.status).toBe("authorized");
    expect(Date.now() - new Date(after.issuedAt).getTime()).toBeLessThan(60000);
    expect((await store.get("sales", sale.id))!.completedAt).toBe(sale.completedAt);
    expect((await events(doc.id)).some((e) => e.type === "issue_time" && e.message.includes(old))).toBe(true);
  });

  it("nota enviada na hora não tem a hora mexida", async () => {
    const { doc } = await sell("hs-normal");
    expect(doc.status).toBe("authorized");
    expect((await events(doc.id)).some((e) => e.type === "issue_time")).toBe(false);
  });

  it("fora do SEFAZ direto não há QR Code em contingência: a nota continua na fila", async () => {
    const ctx = await admin();
    await saveFiscalConfig(ctx, matriz(), { contingency: true, contingencyQr: true, contingencyReason: "SEFAZ indisponível (teste)" });
    const { doc } = await sell("hs-sim-qr");
    expect(heldWithoutNote(doc)).toBe(true);
    await expect(issueHeldOffline(ctx, doc.id)).rejects.toThrow(/SEFAZ direto/);
    expect((await store.get("fiscal_documents", doc.id))!.status).toBe("queued");
    await saveFiscalConfig(ctx, matriz(), { contingency: false });
    await runDueJobs(store, { limit: 50 });
  });
});

describe("a mercadoria já saiu?", () => {
  it("nota: se saiu, recusa e orienta a devolução; se não saiu, cancela e registra quem declarou", async () => {
    const ctx = await admin();
    const { doc } = await sell("hs-canc");
    await expect(cancelDocument(ctx, doc.id, "Cliente desistiu da compra na loja", { goodsLeft: true })).rejects.toThrow(/devolução/);
    expect((await store.get("fiscal_documents", doc.id))!.status).toBe("authorized");
    const c = await cancelDocument(ctx, doc.id, "Cliente desistiu da compra na loja", { goodsLeft: false });
    expect(c.status).toBe("cancelled");
    expect((await events(doc.id)).some((e) => e.type === "goods_check")).toBe(true);
  });

  it("venda: se saiu, nada é cancelado (venda, caixa e nota)", async () => {
    const ctx = await admin();
    const { sale, doc } = await sell("hs-venda");
    await expect(cancelSale(ctx, sale.id, "Cliente desistiu", { goodsLeft: true })).rejects.toThrow(/devolução/);
    expect((await store.get("sales", sale.id))!.status).toBe("completed");
    expect((await store.get("fiscal_documents", doc.id))!.status).toBe("authorized");
    await cancelSale(ctx, sale.id, "Cliente desistiu", { goodsLeft: false });
    expect((await store.get("sales", sale.id))!.status).toBe("cancelled");
  });

  it("as ações das telas exigem a resposta", () => {
    const read = (f: string) => fs.readFileSync(path.resolve(__dirname, "..", f), "utf8");
    for (const f of ["src/app/(app)/fiscal/actions.ts", "src/app/(app)/vendas/actions.ts"]) expect(read(f)).toMatch(/assert\(\["sim", "nao"\]\.includes\(answer\)/);
  });
});

describe("regras de apoio", () => {
  it("inutilização: aviso só na BA, em SP e no AC", () => {
    expect(["BA", "SP", "AC", "ba"].every(disableEnded)).toBe(true);
    expect(["CE", "RS", "", null].some((u) => disableEnded(u))).toBe(false);
  });
  it("QR Code em contingência só com SEFAZ direto e contingência ativa", () => {
    expect(offlineQrOn({ id: "x", provider: "sefaz", contingency: true, contingencyQr: true } as any)).toBe(true);
    for (const c of [{ provider: "sefaz", contingency: true }, { provider: "sefaz", contingencyQr: true }, { provider: "focusnfe", contingency: true, contingencyQr: true }]) expect(offlineQrOn(c as any)).toBe(false);
    expect(offlineIssued({ id: "x", model: "nfce", provider: "sefaz", contingency: true, status: "processing", qrCodeUrl: "u" } as any)).toBe(true);
  });
});
