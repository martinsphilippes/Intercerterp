import { describe, it, expect, beforeEach, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/bootstrap", () => ({ ensureBootstrap: async () => undefined }));
import fs from "node:fs";
import path from "node:path";
import { freshStore } from "./helpers";
import "@/domain/jobs-registry";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { listAll } from "@/lib/db";
import type { Ctx } from "@/lib/core/ctx";
import type { MemoryStore } from "@/lib/db/memory-store";
import { setSetting } from "@/lib/core/settings";
import { openSession } from "@/domain/cash";
import { createTerminal, updateTerminal, type TerminalInput } from "@/domain/terminals";
import { HELP_ARTICLES } from "@/domain/help-content";
import { OFFLINE_HARD_BLOCKS, buildOfflinePackage, resolveOfflineSale, savePdvOfflinePix, savePdvOfflineSettings, syncOfflineSale } from "@/domain/pdv-offline";
import { findInPackage, newOfflineIdemKey, offlineTotals, type OfflinePackage, type OfflineSale } from "@/domain/pdv-offline-calc";

/**
 * Etapa 8 — PR de catálogo (itens 1, 2, 8 e 12 do titular) e ajustes da revisão independente do "Pix a conferir".
 * Um teste por regra.
 */
const ROOT = path.resolve(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");
const catalog = JSON.parse(read("docs/MODULE_CATALOG/catalogo-modulos-erp-v2.json"));
const node = (code: string) => catalog.items.find((n: any) => n.code === code);

describe("etapa 8 — catálogo: maquininha, WhatsApp, impressora e unidades novas", () => {
  it("item 1: 07.24 é o PDV no celular ou tablet com maquininha avulsa; a maquininha integrada é item novo, PLAN, sem unidade", () => {
    const pdvMovel = node("07.24");
    expect(pdvMovel.notes).toContain("PDV no celular ou tablet, pelo navegador, com cartão em maquininha avulsa (NSU digitado)");
    expect(pdvMovel.includedIn).toBe("07.01");
    const tef = node("07.29");
    expect(tef).toMatchObject({ devStatus: "PLAN", commercialUnit: null, includedIn: null, availability: "indisponivel" });
    expect(tef.name).toMatch(/Maquininha integrada/);
    // a mesma tela do PDV serve o celular: os itens viram cartões na tela pequena; o cartão avulso pede o NSU
    expect(read("src/app/(app)/pdv/pdv-app.tsx")).toContain('aria-label="Itens (celular)"');
    expect(read("src/app/(app)/pdv/pagamento/payment-app.tsx")).toMatch(/NSU/);
  });

  it("item 2: 38.01 é régua por e-mail e aviso na tela (OP); o WhatsApp automático é item novo, PLAN, sem unidade; 18.41 segue manual", () => {
    expect(node("38.01")).toMatchObject({ devStatus: "OP", includedIn: "18.02" });
    expect(node("38.01").notes).toMatch(/e-mail \(com consentimento\) e aviso na tela/);
    expect(node("38.01").notes).toContain("18.47");
    const wa = node("18.47");
    expect(wa).toMatchObject({ devStatus: "PLAN", commercialUnit: null, includedIn: null });
    expect(wa.name).toMatch(/WhatsApp/);
    expect(node("18.41").devStatus).toBe("OP");
  });

  it("item 8: 23.01 é impressão pelo navegador; o conector local é item novo, PLAN, sem unidade", () => {
    expect(node("23.01").notes).toMatch(/^Impressão pelo navegador/);
    expect(node("23.01").includedIn).toBe("07.01");
    const con = node("23.17");
    expect(con).toMatchObject({ devStatus: "PLAN", commercialUnit: null, includedIn: null });
    expect(con.name).toMatch(/Conector local/);
  });

  it("item 12: 36.04 e 37.05 ainda não são unidade; a forma de entrada está escrita; seguem 73 unidades e 63 vendáveis", () => {
    expect(node("36.04").commercialUnit).toBeNull();
    expect(node("37.05").commercialUnit).toBeNull();
    const units = catalog.items.filter((n: any) => n.commercialUnit);
    expect(units).toHaveLength(73);
    expect(units.filter((n: any) => ["OP", "PARC", "FALHA"].includes(n.devStatus))).toHaveLength(63);
    const rules = read("docs/regras-assumidas.md");
    expect(rules).toMatch(/36\.04 — “Pix integrado”/);
    expect(rules).toMatch(/37\.05 — “App do gestor no celular”/);
    expect(String(catalog.status)).toMatch(/^Proposta 2\.8\.\d+ /);
  });
});

describe("etapa 8, item 8 — impressão direta e DANFE da NFC-e sozinho", () => {
  let store: MemoryStore;
  let refs: DemoRefs;
  let admin: Ctx;

  beforeEach(async () => {
    store = freshStore();
    refs = await seedBase(store);
    admin = await refs.ctxFor("admin", "matriz");
  });

  it("a ajuda ensina o Chrome com impressão direta e diz que o programa do conector ainda não existe", () => {
    const a = HELP_ARTICLES.find((x) => x.slug === "terminais-impressoras-e-perifericos")!;
    expect(a.body).toContain("--kiosk-printing");
    expect(a.body).toMatch(/impressora padrão/);
    expect(a.body).toMatch(/ainda não é distribuído/);
    expect(a.body).toMatch(/DANFE da NFC-e/);
  });

  it("recibo e DANFE da NFC-e saem em 80 mm; o DANFE aceita ?print=1 para abrir a impressão sozinho", () => {
    expect(read("src/app/(app)/vendas/[id]/recibo/page.tsx")).toContain('<PrintStyles paper="80mm" />');
    expect(read("src/app/(app)/fiscal/_components/print-page.tsx")).toContain("@page { size: 80mm auto; margin: 2mm; }");
    expect(read("src/app/(app)/fiscal/nfce/[id]/imprimir/page.tsx")).toContain('autoPrint={print === "1"}');
    expect(read("src/app/(app)/fiscal/_components/print-toolbar.tsx")).toContain("window.print()");
  });

  it("opção por terminal, desligada: o DANFE só sai sozinho em quem ligar; sem impressora não liga", async () => {
    const base: TerminalInput = { branchId: refs.branches.matriz.id, code: "CX90", name: "Caixa 90", printerMode: "browser", paperWidth: 80, scannerMode: "keyboard_wedge", tefProvider: "manual_pos", allowNegativeStock: false };
    const t = await createTerminal(admin, base);
    expect(Boolean(t.autoPrintDanfce)).toBe(false);
    // terminais que já existiam continuam como estavam (campo vazio = desligado)
    for (const old of await listAll(store, "terminals", { filters: [["eq", "companyId", admin.companyId]] })) expect(Boolean(old.autoPrintDanfce)).toBe(false);
    const on = await updateTerminal(admin, t.id, { ...base, autoPrintDanfce: true });
    expect(on.autoPrintDanfce).toBe(true);
    const none = await updateTerminal(admin, t.id, { ...base, printerMode: "none", autoPrintDanfce: true });
    expect(none.autoPrintDanfce).toBe(false);
    // a conclusão da venda só manda imprimir com a opção do terminal e na venda recém-concluída
    const page = read("src/app/(app)/vendas/[id]/conclusao/page.tsx");
    expect(page).toContain("saleTerminal?.autoPrintDanfce");
    expect(page).toContain("DANFCE_AUTO_PRINT_WINDOW_MS");
    expect(read("src/app/(app)/vendas/sale-widgets.tsx")).toContain("/imprimir?print=1");
    expect(read("src/app/(app)/administracao/terminais/terminal-form.tsx")).toContain('name="autoPrintDanfce"');
  });
});

describe("etapa 8 — ajustes da revisão do Pix a conferir", () => {
  const MEIA = "7891000400012"; // R$ 29,90
  const withActions = (c: Ctx, ...actions: string[]): Ctx => ({ ...c, user: { ...c.user, actions: [...(c.user.actions ?? []), ...actions] } as Ctx["user"] });
  let store: MemoryStore;
  let refs: DemoRefs;
  let admin: Ctx;
  let cashier: Ctx;
  let terminalId: string;

  const pixFeature = (v = true) => setSetting(store, refs.company.id, null, "feature.pixIntegrado", v);
  function sale(p: OfflinePackage, qty: number, methodId: string): OfflineSale {
    const f = findInPackage(p, MEIA);
    if (!f.ok) throw new Error(f.error);
    const items = [{ skuId: f.item.skuId, qty, scale: null }];
    const at = new Date();
    const total = offlineTotals(p, items, at).total;
    return { idemKey: newOfflineIdemKey(), packageId: p.id, terminalId: p.terminalId, occurredAt: at.toISOString(), items, expectedTotal: total, cpfOnInvoice: null, payments: [{ methodId, amount: total }] };
  }
  const record = async (idemKey: string) => (await listAll(store, "pdv_offline_sales", {})).find((d) => d.idemKey === idemKey)!;

  beforeEach(async () => {
    store = freshStore();
    refs = await seedBase(store);
    admin = await refs.ctxFor("admin", "matriz");
    cashier = withActions(await refs.ctxFor("cashier", "matriz"), "pdv.offline");
    terminalId = refs.terminals.cx1.id;
    await openSession(cashier, { terminalId, openingFund: 10000 });
    await savePdvOfflineSettings(admin, refs.branches.matriz.id, { enabled: true });
    await pixFeature();
    await savePdvOfflinePix(admin, refs.branches.matriz.id, { enabled: true, maxPerSale: 5000 });
  });

  it("“Aceitar o valor cobrado” não fura o valor máximo do Pix sem internet", async () => {
    const p = await buildOfflinePackage(cashier, terminalId);
    const over = sale(p, 2000, refs.methods.pix.id); // R$ 59,80 > R$ 50,00
    expect((await syncOfflineSale(cashier, over)).status).toBe("pending");
    const rec = await record(over.idemKey);
    expect(rec.problem).toBe("pix_over_limit");
    expect(OFFLINE_HARD_BLOCKS.has("pix_over_limit")).toBe(true);
    const r = await resolveOfflineSale(admin, rec.id, { action: "accept_charged", reason: "gerente quis aceitar" });
    expect(r).toMatchObject({ status: "pending", saleId: null });
    expect((await record(over.idemKey)).problem).toBe("pix_over_limit");
    expect(await listAll(store, "sales", { filters: [["eq", "idemKey", over.idemKey]] })).toHaveLength(0);
    // a tela não oferece o botão para esse caso
    expect(read("src/app/(app)/pdv/sem-internet/page.tsx")).toContain("canAccept={!OFFLINE_HARD_BLOCKS.has(");
  });

  it("Pix integrado desligado depois de preparar o caixa: a venda espera na pendência e conclui quando religam", async () => {
    const p = await buildOfflinePackage(cashier, terminalId);
    await pixFeature(false);
    const s = sale(p, 1000, refs.methods.pix.id);
    const r = await syncOfflineSale(cashier, s);
    expect(r).toMatchObject({ status: "pending", saleId: null });
    const rec = await record(s.idemKey);
    expect(rec.problem).toBe("pix_feature_off");
    expect(rec.message).toMatch(/Pix integrado foi desligado/);
    // aceitar o valor cobrado não resolve: sem o Pix integrado não há conferência de 24 horas
    expect((await resolveOfflineSale(admin, rec.id, { action: "accept_charged", reason: "tentativa" })).status).toBe("pending");
    await pixFeature(true);
    const done = await resolveOfflineSale(admin, rec.id, { action: "retry" });
    expect(done.status).toBe("synced");
    const checks = await listAll(store, "pix_offline_checks", { filters: [["eq", "saleId", done.saleId!]] });
    expect(checks).toHaveLength(1);
  });
});
