import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { listAll } from "@/lib/db";
import type { Ctx } from "@/lib/core/ctx";
import type { MemoryStore } from "@/lib/db/memory-store";
import { openSession } from "@/domain/cash";
import { saveFiscalConfig } from "@/domain/fiscal/service";
import {
  NFCE_BRANCH, OFFLINE_HARD_BLOCKS, REVOKED_NFCE, buildOfflinePackage, offlinePackageStatus, offlinePendingCount, realNfceBranch, resolveOfflineSale, savePdvOfflineSettings, syncOfflineSale,
} from "@/domain/pdv-offline";
import { findInPackage, newOfflineIdemKey, offlineTotals, type OfflinePackage, type OfflineSale } from "@/domain/pdv-offline-calc";

/**
 * Etapa 9, item 2.1 — caixa preparado × NFC-e. Ao habilitar a NFC-e numa filial, o preparo dos caixas dela é revogado
 * (o aparelho descarta no próximo contato e avisa o operador) e a venda feita sem internet que chegar de filial que já
 * emite NFC-e nunca entra calada: vira pendência para o gerente, com o motivo.
 */
let store: MemoryStore;
let refs: DemoRefs;
let admin: Ctx;
let cashier: Ctx;
let manager: Ctx;
let terminalId: string;
let matriz: string;

const ROOT = path.resolve(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");
const withActions = (c: Ctx, ...actions: string[]): Ctx => ({ ...c, user: { ...c.user, actions: [...(c.user.actions ?? []), ...actions] } as Ctx["user"] });
const MEIA = "7891000400012";

function sale(p: OfflinePackage, at = new Date()): OfflineSale {
  const f = findInPackage(p, MEIA);
  if (!f.ok) throw new Error(f.error);
  const items = [{ skuId: f.item.skuId, qty: f.qty, scale: f.scale }];
  const total = offlineTotals(p, items, at).total;
  return { idemKey: newOfflineIdemKey(), packageId: p.id, terminalId: p.terminalId, occurredAt: at.toISOString(), items, expectedTotal: total, cpfOnInvoice: null, payments: [{ methodId: refs.methods.dinheiro.id, amount: total, received: total }] };
}

/** Liga a NFC-e de verdade na filial (o seed nasce com o provedor simulado). */
const enableRealNfce = (branchId: string | null = matriz) => saveFiscalConfig(admin, branchId, { provider: "sefaz", nfceEnabled: true });
const audits = (action: string) => listAll(store, "audit_logs", { filters: [["eq", "companyId", refs.company.id], ["eq", "action", action]] });

beforeEach(async () => {
  store = freshStore();
  refs = await seedBase(store);
  admin = await refs.ctxFor("admin", "matriz");
  cashier = withActions(await refs.ctxFor("cashier", "matriz"), "pdv.offline");
  manager = withActions(await refs.ctxFor("manager", "matriz"), "pdv.offline_manage");
  terminalId = refs.terminals.cx1.id;
  matriz = refs.branches.matriz.id;
  await openSession(cashier, { terminalId, openingFund: 10000 });
  await savePdvOfflineSettings(admin, matriz, { enabled: true });
});

describe("habilitar a NFC-e revoga o preparo dos caixas da filial", () => {
  it("o pacote preparado antes fica revogado, com motivo e auditoria; o aparelho recebe “revogado” e o aviso", async () => {
    const p = await buildOfflinePackage(cashier, terminalId);
    expect(await offlinePackageStatus(cashier, terminalId, p.id)).toEqual({ status: "valid", message: null });
    await enableRealNfce();
    const doc = await store.getOrThrow("pdv_offline_packages", p.id);
    expect(doc.revokedAt).toBeTruthy();
    expect(doc.revokedReason).toBe(REVOKED_NFCE);
    const log = await audits("pdv_offline.revoke");
    expect(log).toHaveLength(1);
    expect(log[0].summary).toMatch(/1 caixa\(s\).*NFC-e/);
    const st = await offlinePackageStatus(cashier, terminalId, p.id);
    expect(st.status).toBe("revoked");
    expect(st.message).toMatch(/passou a emitir NFC-e/);
    expect(st.message).toMatch(/PDV on-line/);
    // não dá para preparar de novo enquanto a filial emitir NFC-e
    await expect(buildOfflinePackage(cashier, terminalId)).rejects.toThrow(/NFC-e/);
  });

  it("mudança fiscal que não liga a NFC-e de verdade não revoga nada", async () => {
    const p = await buildOfflinePackage(cashier, terminalId);
    // configuração da empresa: a matriz tem configuração própria (simulada) e continua sem NFC-e de verdade
    await saveFiscalConfig(admin, null, { provider: "sefaz", nfceEnabled: true });
    // outra filial passa a emitir NFC-e: o caixa da matriz não é tocado
    await enableRealNfce(refs.branches.shopping.id);
    // a própria matriz no provedor de verdade, mas com a NFC-e desligada
    await saveFiscalConfig(admin, matriz, { provider: "sefaz", nfceEnabled: false });
    expect((await store.getOrThrow("pdv_offline_packages", p.id)).revokedAt ?? null).toBeNull();
    expect(await audits("pdv_offline.revoke")).toHaveLength(0);
    expect((await offlinePackageStatus(cashier, terminalId, p.id)).status).toBe("valid");
  });

  it("a situação do preparo exige a permissão do PDV sem internet e não revela pacote de outro caixa", async () => {
    const p = await buildOfflinePackage(cashier, terminalId);
    await expect(offlinePackageStatus(await refs.ctxFor("cashier", "matriz"), terminalId, p.id)).rejects.toThrow();
    expect((await offlinePackageStatus(cashier, refs.terminals.cx2?.id ?? "outro-terminal", p.id)).status).toBe("unknown");
    expect((await offlinePackageStatus(cashier, terminalId, "nao-existe")).status).toBe("unknown");
  });
});

describe("venda sem internet que chega de filial que já emite NFC-e", () => {
  it("não entra calada: vira pendência com o motivo, visível para o gerente", async () => {
    const p = await buildOfflinePackage(cashier, terminalId);
    const s = sale(p);
    await enableRealNfce();
    const r = await syncOfflineSale(cashier, s);
    expect(r.status).toBe("pending");
    expect(r.saleId).toBeNull();
    expect(r.message).toMatch(/emite NFC-e/);
    expect(r.message).toMatch(/não entrou sozinha/);
    const rec = (await listAll(store, "pdv_offline_sales", { filters: [["eq", "companyId", refs.company.id]] }))[0];
    expect(rec.problem).toBe(NFCE_BRANCH);
    expect(await offlinePendingCount(store, refs.company.id, matriz)).toBe(1);
    expect(await listAll(store, "sales", { filters: [["eq", "companyId", refs.company.id]] })).toHaveLength(0);
    expect((await audits("pdv_offline.pending"))[0].summary).toMatch(/NFC-e/);
  });

  it("“Tentar de novo” e “Aceitar valor cobrado” não furam a regra; só a decisão do gerente, com motivo, conclui", async () => {
    const p = await buildOfflinePackage(cashier, terminalId);
    const s = sale(p);
    await enableRealNfce();
    await syncOfflineSale(cashier, s);
    const rec = (await listAll(store, "pdv_offline_sales", { filters: [["eq", "companyId", refs.company.id]] }))[0];
    expect(OFFLINE_HARD_BLOCKS.has(NFCE_BRANCH)).toBe(true);
    expect((await resolveOfflineSale(manager, rec.id, { action: "retry" })).status).toBe("pending");
    expect((await resolveOfflineSale(manager, rec.id, { action: "accept_charged", reason: "tentativa" })).status).toBe("pending");
    expect((await store.getOrThrow("pdv_offline_sales", rec.id)).problem).toBe(NFCE_BRANCH);
    await expect(resolveOfflineSale(manager, rec.id, { action: "conclude_nfce" })).rejects.toThrow(/motivo/);
    // o caixa (sem a permissão de gerenciar) não decide
    await expect(resolveOfflineSale(cashier, rec.id, { action: "conclude_nfce", reason: "x" })).rejects.toThrow();
    const done = await resolveOfflineSale(manager, rec.id, { action: "conclude_nfce", reason: "Contador orientou emitir a nota hoje" });
    expect(done.status).toBe("synced");
    expect(done.saleId).toBeTruthy();
    const after = await store.getOrThrow("pdv_offline_sales", rec.id);
    expect(after.nfceAckBy).toBe(manager.user.id);
    expect(after.nfceAckAt).toBeTruthy();
    expect(after.resolution).toBe("conclude_nfce");
    const ack = await audits("pdv_offline.nfce_ack");
    expect(ack).toHaveLength(1);
    expect(ack[0].summary).toMatch(/Contador orientou/);
    expect(await offlinePendingCount(store, refs.company.id, matriz)).toBe(0);
  });

  it("venda feita depois da revogação fica pendente mesmo que a filial tenha desligado a NFC-e; a de antes entra normal", async () => {
    const p = await buildOfflinePackage(cashier, terminalId);
    const before = sale(p, new Date(Date.now() - 60_000));
    await enableRealNfce();
    await saveFiscalConfig(admin, matriz, { nfceEnabled: false });
    const late = sale(p, new Date(Date.now() + 1_000));
    expect((await syncOfflineSale(cashier, before)).status).toBe("synced");
    const r = await syncOfflineSale(cashier, late);
    expect(r.status).toBe("pending");
    expect(r.message).toMatch(/NFC-e/);
  });

  it("filial sem NFC-e de verdade: nada muda, a venda sem internet entra como antes", async () => {
    const p = await buildOfflinePackage(cashier, terminalId);
    const r = await syncOfflineSale(cashier, sale(p));
    expect(r.status).toBe("synced");
    expect(await audits("pdv_offline.revoke")).toHaveLength(0);
  });
});

describe("ajustes da revisão independente", () => {
  it("ação desconhecida vinda do navegador não conclui nada (nem a pendência de NFC-e, nem as outras)", async () => {
    const p = await buildOfflinePackage(cashier, terminalId);
    const s = sale(p);
    await enableRealNfce();
    await syncOfflineSale(cashier, s);
    const rec = (await listAll(store, "pdv_offline_sales", { filters: [["eq", "companyId", refs.company.id]] }))[0];
    await expect(resolveOfflineSale(manager, rec.id, { action: "qualquer" as never })).rejects.toThrow(/Ação inválida/);
    expect((await store.getOrThrow("pdv_offline_sales", rec.id)).status).toBe("pending");
    expect(await listAll(store, "sales", { filters: [["eq", "companyId", refs.company.id]] })).toHaveLength(0);
    expect(read("src/app/(app)/pdv/sem-internet/actions.ts")).toContain("RESOLVE_ACTIONS");
  });

  it("NFC-e não desmarcada conta como filial com NFC-e (a mesma regra da emissão): campo vazio não abre brecha", async () => {
    const cfg = (await listAll(store, "fiscal_configs", {})).find((c) => c.branchId === matriz)!;
    // estado de empresa nova: provedor de verdade e a aba de documentos nunca salva
    await store.update("fiscal_configs", cfg.id, { provider: "sefaz", nfceEnabled: null });
    expect(await realNfceBranch(store, refs.company.id, matriz)).toBe(true);
    await expect(buildOfflinePackage(cashier, terminalId)).rejects.toThrow(/NFC-e/);
    // desmarcada de propósito: aí sim a filial vende sem internet
    await store.update("fiscal_configs", cfg.id, { nfceEnabled: false });
    expect(await realNfceBranch(store, refs.company.id, matriz)).toBe(false);
    await expect(buildOfflinePackage(cashier, terminalId)).resolves.toBeTruthy();
  });

  it("o gerente decide na filial da pendência: no consolidado é recusado e a pendência não some nem muda de filial", async () => {
    const p = await buildOfflinePackage(cashier, terminalId);
    const s = sale(p);
    await enableRealNfce();
    await syncOfflineSale(cashier, s);
    const rec = (await listAll(store, "pdv_offline_sales", { filters: [["eq", "companyId", refs.company.id]] }))[0];
    const consolidated: Ctx = { ...manager, branchId: null };
    await expect(resolveOfflineSale(consolidated, rec.id, { action: "conclude_nfce", reason: "teste" })).rejects.toThrow(/filial/);
    const still = await store.getOrThrow("pdv_offline_sales", rec.id);
    expect(still.branchId).toBe(matriz);
    expect(still.nfceAckAt ?? null).toBeNull();
    expect(await offlinePendingCount(store, refs.company.id, matriz)).toBe(1);
    // envio sem filial: a venda não vira pendência invisível (fica no aparelho)
    await expect(syncOfflineSale({ ...cashier, branchId: null }, sale(p))).rejects.toThrow(/filial/);
  });

  it("“Concluir e emitir a NFC-e agora” só vale para pendência de filial com NFC-e", async () => {
    const p = await buildOfflinePackage(cashier, terminalId);
    const s = { ...sale(p), packageId: "pacote-que-nao-existe" };
    const r = await syncOfflineSale(cashier, s);
    expect(r.status).toBe("pending");
    const rec = (await listAll(store, "pdv_offline_sales", { filters: [["eq", "companyId", refs.company.id]] }))[0];
    expect(rec.problem).toBe("package_unknown");
    await expect(resolveOfflineSale(manager, rec.id, { action: "conclude_nfce", reason: "antecipar" })).rejects.toThrow(/não é de filial com NFC-e/);
    expect((await store.getOrThrow("pdv_offline_sales", rec.id)).nfceAckAt ?? null).toBeNull();
    expect(await audits("pdv_offline.nfce_ack")).toHaveLength(0);
  });

  it("o aparelho só decide baixar outro preparo depois de ler o que está guardado, e descarta o preparo se o servidor recusar por NFC-e", () => {
    const app = read("src/app/pdv-offline/offline-app.tsx");
    expect(app).toContain("if (ready && online && terminalId && !pkg && !revoked) void download();");
    expect(app).toContain('body.code === "offline_blocked_nfce"');
    expect(app).toMatch(/void checkPackage\(\);\s+void sync\(\);/);
  });
});

describe("aparelho do caixa e tela do gerente", () => {
  it("o PDV sem internet confere a situação a cada contato, descarta o preparo revogado e avisa o operador", () => {
    const app = read("src/app/pdv-offline/offline-app.tsx");
    expect(app).toContain("/api/pdv-offline/situacao");
    expect(app).toContain("idb.deletePackage(terminalId)");
    expect(app).toContain("Este caixa não pode mais vender sem internet");
    // sem baixar outro preparo sozinho depois da revogação
    expect(app).toContain("!pkg && !revoked");
    expect(app).toContain("ready &&");
    expect(read("src/app/pdv-offline/idb.ts")).toContain("deletePackage");
    const route = read("src/app/api/pdv-offline/situacao/route.ts");
    expect(route).toContain("offlineSession()");
    expect(route).toContain("offlinePackageStatus");
  });

  it("a pendência de filial com NFC-e mostra a decisão própria do gerente, com motivo obrigatório", () => {
    const forms = read("src/app/(app)/pdv/sem-internet/forms.tsx");
    expect(forms).toContain("Concluir e emitir a NFC-e agora");
    expect(forms).toContain('"conclude_nfce"');
    expect(read("src/app/(app)/pdv/sem-internet/page.tsx")).toContain("nfceBranch={r.problem === NFCE_BRANCH}");
  });
});
