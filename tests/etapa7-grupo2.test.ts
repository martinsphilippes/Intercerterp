import { describe, it, expect, beforeEach, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/bootstrap", () => ({ ensureBootstrap: async () => undefined }));
import fs from "node:fs";
import path from "node:path";
import { freshStore } from "./helpers";
import type { Store } from "@/lib/db/types";
import type { Ctx } from "@/lib/core/ctx";
import { listAll } from "@/lib/db";
import "@/domain/jobs-registry";
import { runDueJobs } from "@/lib/core/jobs";
import { setSetting } from "@/lib/core/settings";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { openSession } from "@/domain/cash";
import { finalizeSale } from "@/domain/sales";
import { listParkedCarts, createCounterPresale } from "@/domain/carts";
import { variantGrid, gridSelections, cellKey } from "@/domain/variant-grid";
import { saveCommercialPolicy, setCustomerPolicy, policyViolations, policyForCustomer, describePolicy } from "@/domain/commercial-policies";
import { orderConfirmationText } from "@/domain/order-confirmation";
import { createDocLink, docLinkHash, docLinkState, openDocLink, revokeDocLink, listDocLinks } from "@/domain/fiscal-doc-links";
import { terminalHealth, deviceHealth, equipmentOverview } from "@/domain/equipment-monitor";
import { receiptText, leftRight, wrap, receiptColumns } from "@/domain/receipt-text";
import { updateTerminal } from "@/domain/terminals";
import { FEATURE_DEFAULTS } from "@/lib/core/settings";
import { PARAM_MAP } from "@/app/(app)/administracao/parametros/catalog";
import { SPECIAL_ACTIONS } from "@/lib/permissions";
import { MODULES_CATALOG } from "@/lib/modules/catalog";
import { modulesForPath } from "@/lib/modules/surfaces";
import { NAV } from "@/components/shell/nav";
import { COLLECTION_MAP } from "@/lib/db/schema";

/**
 * Etapa 7, grupo 2 (PDV): venda por grade (47.05), balcão (14.04), políticas comerciais (06.23), confirmação de pedido
 * (13.07), envio da nota por link (13.09), monitoramento de equipamentos (23.16) e recibo pelo conector (23.01).
 * Tudo atrás de recurso desligado ou de opção por terminal: sem ligar, as lojas trabalham exatamente como antes.
 */

const ROOT = path.resolve(__dirname, "..");
const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/MODULE_CATALOG/catalogo-modulos-erp-v2.json"), "utf8"));
const node = (code: string) => catalog.items.find((n: any) => n.code === code);

const NEW_FEATURES = ["vendaGrade", "balcao", "politicasComerciais", "confirmacaoPedido", "envioDocumentos"] as const;

describe("puros", () => {
  it("grade: cor × tamanho, seleção na ordem da grade; ambígua ou de uma só variação não monta", () => {
    const g = variantGrid([
      { skuId: "pm", attributes: { Cor: "Preta", Tamanho: "M" } },
      { skuId: "pg", attributes: { Cor: "Preta", Tamanho: "G" } },
      { skuId: "bm", attributes: { Cor: "Branca", Tamanho: "M" } },
    ])!;
    expect(g.rowAxis).toBe("Cor");
    expect(g.colAxis).toBe("Tamanho");
    expect(g.rows).toEqual(["Preta", "Branca"]);
    expect(g.cols).toEqual(["M", "G"]);
    expect(g.cells[cellKey("Branca", "G")]).toBeUndefined();
    expect(gridSelections(g, { [cellKey("Branca", "M")]: 2000, [cellKey("Preta", "M")]: 1000, [cellKey("Preta", "G")]: 0 })).toEqual([
      { skuId: "pm", qty: 1000 },
      { skuId: "bm", qty: 2000 },
    ]);
    expect(variantGrid([{ skuId: "a", attributes: { Cor: "X" } }])).toBeNull();
    expect(variantGrid([{ skuId: "a", attributes: { Cor: "X" } }, { skuId: "b", attributes: { Cor: "X" } }])).toBeNull();
    expect(variantGrid([{ skuId: "a" }, { skuId: "b" }])).toBeNull();
  });

  it("política comercial: desconto, forma de pagamento e mínimo; autorização libera só o desconto", () => {
    const p = { name: "Atacado", maxDiscountBps: 500, allowedMethodKinds: ["pix", "cash"], minTotal: 10000 };
    expect(policyViolations(p, { subtotal: 20000, manualDiscount: 1000, total: 19000, methodKinds: ["pix"] })).toEqual([]);
    const v = policyViolations(p, { subtotal: 20000, manualDiscount: 2000, total: 8000, methodKinds: ["credit", "pix"] });
    expect(v).toHaveLength(3);
    expect(v[0]).toContain("10,00%");
    expect(v[1]).toContain("Cartão de crédito");
    expect(policyViolations(p, { subtotal: 20000, manualDiscount: 2000, total: 18000, methodKinds: ["pix"] }, { discountOverride: true })).toEqual([]);
    expect(describePolicy({})).toBe("sem restrições");
    expect(describePolicy(p)).toContain("desconto até 5,00%");
  });

  it("confirmação do pedido: itens, total, pagamento, entrega e link", () => {
    const t = orderConfirmationText(
      { code: "L-000123", customerName: "Ana Souza", items: [{ title: "Boné", variant: "Azul", qty: 2000, total: 5980 }], total: 6980, paymentLabel: "Pix", paid: true, deliveryLabel: "PAC", trackUrl: "https://loja.test/pedido/abc" },
      "Loja Demo",
    );
    expect(t).toContain("Olá, Ana!");
    expect(t).toContain("*L-000123*");
    expect(t).toContain("Boné (Azul)");
    expect(t).toContain("Pix (aprovado)");
    expect(t).toContain("https://loja.test/pedido/abc");
    const many = orderConfirmationText({ code: "X", items: Array.from({ length: 18 }, (_, i) => ({ title: `P${i}`, qty: 1000, total: 100 })), total: 1800 }, "L");
    expect(many).toContain("+ 3 item(ns)");
  });

  it("link da nota: situação ativa, vencida e revogada; hash não é o token", () => {
    const now = new Date("2026-12-17T12:00:00Z");
    expect(docLinkState({ expiresAt: "2026-12-18T00:00:00Z" }, now)).toBe("active");
    expect(docLinkState({ expiresAt: "2026-12-17T11:00:00Z" }, now)).toBe("expired");
    expect(docLinkState({ expiresAt: "2026-12-18T00:00:00Z", revokedAt: "2026-12-17T10:00:00Z" }, now)).toBe("revoked");
    const tok = "0123456789abcdef0123456789abcdef";
    expect(docLinkHash(tok)).toMatch(/^[0-9a-f]{64}$/);
    expect(docLinkHash(tok)).not.toContain(tok);
  });

  it("monitoramento: conector com falha é problema; caixa aberto há mais de 24 h e pendência offline pedem atenção", () => {
    const now = new Date("2026-12-17T12:00:00Z");
    expect(terminalHealth({ status: "inactive", printerMode: "browser", offlinePending: 0 }, now).health).toBe("idle");
    expect(terminalHealth({ status: "active", printerMode: "browser", offlinePending: 0, lastSaleAt: "2026-12-17T11:00:00Z" }, now)).toEqual({ health: "ok", issues: [] });
    expect(terminalHealth({ status: "active", printerMode: "browser", offlinePending: 0 }, now).health).toBe("idle");
    const fail = terminalHealth({ status: "active", printerMode: "connector", lastPrinterTestAt: "2026-12-17T08:00:00Z", lastPrinterTestResult: "Conector com falha (verificado pelo navegador): timeout", offlinePending: 2, sessionOpenedAt: "2026-12-15T08:00:00Z" }, now);
    expect(fail.health).toBe("bad");
    expect(fail.issues).toHaveLength(3);
    expect(terminalHealth({ status: "active", printerMode: "connector", offlinePending: 0, sessionOpenedAt: "2026-12-17T08:00:00Z" }, now).issues).toEqual(["Conector da impressora nunca testado"]);
    expect(deviceHealth({ status: "active", lastSeenAt: "2026-12-17T11:55:00Z" }, now).health).toBe("ok");
    expect(deviceHealth({ status: "active", lastSeenAt: "2026-12-17T08:00:00Z" }, now).health).toBe("warn");
    expect(deviceHealth({ status: "active", lastSeenAt: "2026-12-10T08:00:00Z" }, now).health).toBe("bad");
    expect(deviceHealth({ status: "revoked" }, now).label).toBe("Revogado");
  });

  it("recibo em texto: 48 colunas em 80 mm, 32 em 58 mm; nenhuma linha passa da largura", () => {
    expect(receiptColumns(80)).toBe(48);
    expect(receiptColumns(58)).toBe(32);
    expect(leftRight("Total", "R$ 10,00", 20)).toEqual(["Total       R$ 10,00"]);
    expect(wrap("palavra ".repeat(10).trim(), 16).every((l) => l.length <= 16)).toBe(true);
    const data = {
      companyName: "Loja Demonstração Comércio de Roupas Ltda", cnpj: "12345678000195", address: "Rua Augusta, 100 - Consolação - São Paulo/SP", saleNumber: 42, when: "17/12/2026 10:00",
      branchName: "Matriz", terminalName: "Caixa 01", operatorName: "Carla", customer: null,
      items: [{ seq: 1, description: "Camiseta Algodão Básica Preta M com descrição bem comprida para quebrar", qty: 2000, unitCode: "UN", unitPrice: 4990, discount: 0, total: 9980 }],
      subtotal: 9980, discountTotal: 0, surchargeTotal: 0, total: 9980, payments: [{ label: "Dinheiro", amount: 10000 }], change: 20, fiscalLine: "NFC-e n 10 serie 1 - autorizada",
    };
    for (const w of [80, 58]) {
      const txt = receiptText(data, w);
      const lines = txt.trimEnd().split("\n");
      expect(lines.every((l) => l.length <= receiptColumns(w))).toBe(true);
      expect(txt).toContain("TOTAL");
      expect(txt).toContain("Troco");
    }
  });
});

describe("com banco", () => {
  let store: Store;
  let refs: DemoRefs;
  let admin: Ctx;
  let cashier: Ctx;
  let terminalId: string;

  beforeEach(async () => {
    store = freshStore();
    refs = await seedBase(store);
    admin = await refs.ctxFor("admin", "matriz");
    cashier = await refs.ctxFor("cashier", "matriz");
    terminalId = refs.terminals.cx1.id;
    await openSession(cashier, { terminalId, openingFund: 10000 });
  });

  it("recursos novos começam desligados (nada muda para quem não liga)", () => {
    for (const k of NEW_FEATURES) {
      expect((FEATURE_DEFAULTS as Record<string, boolean>)[k]).toBe(false);
      expect(PARAM_MAP[`feature.${k}`]?.default).toBe(false);
    }
  });

  it("balcão: pré-venda sem caixa entra nas vendas em espera da filial; sem a permissão é recusada", async () => {
    const items = [{ skuId: refs.skus["meia-u"].id, qty: 2000 }];
    await expect(createCounterPresale(cashier, { name: "Sr. João", items })).rejects.toThrow(/Balcão/);
    const cart: any = await createCounterPresale(admin, { name: "Sr. João", customerId: refs.customers.maria.id, items, notes: "levar no carro" });
    expect(cart.status).toBe("parked");
    expect(cart.origin).toBe("counter");
    expect(cart.terminalId).toBeNull();
    expect(cart.items[0].listPrice).toBeGreaterThan(0);
    const parked = await listParkedCarts(cashier);
    expect(parked.map((c: any) => c.id)).toContain(cart.id);
    const logs = await listAll(store, "audit_logs", { filters: [["eq", "entityId", cart.id]] });
    expect(logs.some((l) => l.action === "cart.counter")).toBe(true);
  });

  it("política comercial: sem o recurso não vale; ligada, bloqueia forma de pagamento e pedido mínimo, com auditoria", async () => {
    const pol = await saveCommercialPolicy(admin, null, { name: "Só Pix", allowedMethodKinds: ["pix"], minTotal: 3000 });
    const maria = refs.customers.maria.id;
    await setCustomerPolicy(admin, maria, pol.id);
    const meia = { skuId: refs.skus["meia-u"].id, qty: 1000 }; // 29,90
    // recurso desligado: venda segue como antes
    await finalizeSale(cashier, { idemKey: "pol-off", terminalId, customerId: maria, items: [meia], payments: [{ methodId: refs.methods.dinheiro.id, amount: 2990, received: 3000 }] });
    await setSetting(store, refs.company.id, null, "feature.politicasComerciais", true);
    expect(await policyForCustomer(store, refs.company.id, await store.get("customers", maria))).toBeTruthy();
    await expect(finalizeSale(cashier, { idemKey: "pol-on-1", terminalId, customerId: maria, items: [meia], payments: [{ methodId: refs.methods.dinheiro.id, amount: 2990, received: 3000 }] })).rejects.toThrow(/Só Pix.*forma de pagamento.*abaixo do mínimo/);
    const ok = await finalizeSale(cashier, { idemKey: "pol-on-2", terminalId, customerId: maria, items: [{ ...meia, qty: 2000 }], payments: [{ methodId: refs.methods.pix.id, amount: 5980, reference: "E2EPOL" }] });
    expect(ok.status).toBe("completed");
    // cliente sem política não é afetado
    await finalizeSale(cashier, { idemKey: "pol-free", terminalId, items: [meia], payments: [{ methodId: refs.methods.dinheiro.id, amount: 2990, received: 3000 }] });
    // retirar a política libera o cliente
    await setCustomerPolicy(admin, maria, null);
    await finalizeSale(cashier, { idemKey: "pol-removed", terminalId, customerId: maria, items: [meia], payments: [{ methodId: refs.methods.dinheiro.id, amount: 2990, received: 3000 }] });
    const actions = (await listAll(store, "audit_logs", { filters: [["eq", "module", "customers"]] })).map((l) => l.action);
    expect(actions).toEqual(expect.arrayContaining(["customer.policy_set", "customer.policy_revoke"]));
    expect((await listAll(store, "audit_logs", { filters: [["eq", "entityId", pol.id]] })).some((l) => l.action === "policy.create")).toBe(true);
    // sem a permissão própria, não cadastra
    await expect(saveCommercialPolicy(cashier, null, { name: "X" })).rejects.toThrow();
  });

  it("link da nota: só com recurso ligado e nota autorizada; abre, conta, revoga; banco guarda só o hash", async () => {
    const s = await finalizeSale(cashier, { idemKey: "nota-1", terminalId, items: [{ skuId: refs.skus["meia-u"].id, qty: 1000 }], payments: [{ methodId: refs.methods.dinheiro.id, amount: 2990, received: 3000 }] });
    await expect(createDocLink(cashier, s.id)).rejects.toThrow(/desligado/);
    await setSetting(store, refs.company.id, null, "feature.envioDocumentos", true);
    await expect(createDocLink(cashier, s.id)).rejects.toThrow(/autorizada/);
    await runDueJobs(store, { limit: 50 });
    const link = await createDocLink(cashier, s.id);
    expect(link.token).toMatch(/^[0-9a-f]{32}$/);
    const row = await store.getOrThrow("fiscal_doc_links", link.linkId);
    expect(row.tokenHash).toBe(docLinkHash(link.token));
    expect(JSON.stringify(row)).not.toContain(link.token);
    const opened = await openDocLink(store, link.token, { count: true, what: "view" });
    expect(opened?.doc.status).toBe("authorized");
    expect((await store.getOrThrow("fiscal_doc_links", link.linkId)).views).toBe(1);
    expect(await openDocLink(store, "f".repeat(32))).toBeNull();
    expect(await openDocLink(store, "../etc")).toBeNull();
    // nada de token nem XML na auditoria
    const logs = await listAll(store, "audit_logs", { filters: [["eq", "module", "fiscal"]] });
    expect(logs.map((l) => l.action)).toEqual(expect.arrayContaining(["doc_link.create", "doc_link.view"]));
    expect(JSON.stringify(logs)).not.toContain(link.token);
    // desligar o recurso derruba o link; religar volta
    await setSetting(store, refs.company.id, null, "feature.envioDocumentos", false);
    expect(await openDocLink(store, link.token)).toBeNull();
    await setSetting(store, refs.company.id, null, "feature.envioDocumentos", true);
    await revokeDocLink(cashier, link.linkId);
    expect(await openDocLink(store, link.token)).toBeNull();
    expect((await listDocLinks(cashier, s.id))[0].revokedAt).toBeTruthy();
    expect((await listAll(store, "audit_logs", { filters: [["eq", "action", "doc_link.revoke"]] }))).toHaveLength(1);
  });

  it("monitoramento: lista terminais e aparelhos com a situação, sem alterar nada", async () => {
    const before = await listAll(store, "terminals", { filters: [["eq", "companyId", refs.company.id]] });
    const o = await equipmentOverview(admin);
    expect(o.terminals.length).toBeGreaterThan(0);
    const cx1 = o.terminals.find((t) => t.id === terminalId)!;
    expect(cx1.session).toBeTruthy();
    expect(["ok", "warn", "bad", "idle"]).toContain(cx1.health);
    const after = await listAll(store, "terminals", { filters: [["eq", "companyId", refs.company.id]] });
    expect(after.map((t) => t.updatedAt)).toEqual(before.map((t) => t.updatedAt));
  });

  it("recibo pelo conector: opção por terminal, desligada por padrão e só com conector", async () => {
    const t = await store.getOrThrow("terminals", terminalId);
    expect(t.connectorPrint ?? false).toBe(false);
    const base = { branchId: t.branchId, code: t.code, name: t.name, nfceSeries: t.nfceSeries, printerName: t.printerName, paperWidth: t.paperWidth ?? 80, scannerMode: t.scannerMode, tefProvider: t.tefProvider, tefConfig: t.tefConfig, allowNegativeStock: Boolean(t.allowNegativeStock), defaultWarehouseId: t.defaultWarehouseId, drawerOnCash: Boolean(t.drawerOnCash) };
    await updateTerminal(admin, terminalId, { ...base, printerMode: "browser", connectorUrl: null, connectorPrint: true });
    expect((await store.getOrThrow("terminals", terminalId)).connectorPrint).toBe(false);
    await updateTerminal(admin, terminalId, { ...base, printerMode: "connector", connectorUrl: "http://127.0.0.1:9100", connectorPrint: true });
    expect((await store.getOrThrow("terminals", terminalId)).connectorPrint).toBe(true);
  });
});

describe("superfícies, permissões e catálogo", () => {
  it("permissões próprias, rotas mapeadas, menu atrás do recurso e tabelas no catálogo", () => {
    const keys = SPECIAL_ACTIONS.map((a) => a.key);
    expect(keys).toEqual(expect.arrayContaining(["pdv.counter", "sales.policies"]));
    const pdv = MODULES_CATALOG.find((m) => m.key === "vendas.pdv")!;
    expect(pdv.surfaces.features).toEqual(expect.arrayContaining([...NEW_FEATURES]));
    expect(pdv.surfaces.permissions).toEqual(expect.arrayContaining(["pdv.counter", "sales.policies"]));
    for (const p of ["/pdv/balcao", "/vendas/politicas", "/nota/abc"]) expect(modulesForPath(p)?.modules).toContain("vendas.pdv");
    expect(modulesForPath("/administracao/terminais/monitor")?.modules.length).toBeGreaterThan(0);
    const items = NAV.flatMap((g: any) => g.items ?? [g]);
    expect(items.find((i: any) => i.href === "/pdv/balcao")).toMatchObject({ feature: "balcao", action: "pdv.counter" });
    expect(items.find((i: any) => i.href === "/vendas/politicas")).toMatchObject({ feature: "politicasComerciais", action: "sales.policies" });
    expect(COLLECTION_MAP.commercial_policies).toBeTruthy();
    expect(COLLECTION_MAP.fiscal_doc_links.fields.tokenHash).toBeTruthy();
    expect(COLLECTION_MAP.fiscal_doc_links.fields.token).toBeUndefined();
  });

  it("catálogo 2.8.x: itens prontos OP, impressora EXT, PDV móvel continua PARC", () => {
    expect(catalog.catalogVersion).toMatch(/^2\.8\.\d+-proposta$/);
    for (const c of ["47.05", "14.04", "06.23", "13.07", "13.09", "23.16"]) expect(node(c)?.devStatus).toBe("OP");
    expect(node("23.01")?.devStatus).toBe("EXT");
    expect(node("07.24")?.devStatus).toBe("PARC");
  });
});

describe("perfis já gravados não recebem as permissões novas do grupo 2", () => {
  it("a sincronização do modelo não grava balcão nem políticas comerciais em perfil existente", async () => {
    const { templateSyncPlan, ACTIONS_NOT_SYNCED } = await import("@/lib/auth/role-sync");
    const { ROLE_TEMPLATES } = await import("@/lib/permissions");
    expect(ACTIONS_NOT_SYNCED).toEqual(expect.arrayContaining(["pdv.counter", "sales.policies"]));
    for (const t of ROLE_TEMPLATES) {
      const old = (t.actions as string[]).filter((a) => !ACTIONS_NOT_SYNCED.includes(a));
      for (const applied of [old, []]) {
        const plan = templateSyncPlan({ id: "r", system: true, key: t.key, actions: old, templateActions: applied });
        expect(plan?.missing ?? []).not.toEqual(expect.arrayContaining(["pdv.counter"]));
        expect(plan?.missing ?? []).not.toEqual(expect.arrayContaining(["sales.policies"]));
      }
    }
  });
});
