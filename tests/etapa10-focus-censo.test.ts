import { describe, it, expect, vi } from "vitest";
import { freshStore } from "./helpers";
import { seedBase } from "@/domain/seed/base";
import { listAll } from "@/lib/db";
import { saveFiscalConfig } from "@/domain/fiscal/service";
import { focusProductionCensus, logFocusProductionCensus } from "@/domain/maintenance/focus-production-census";

/** Etapa 10 — conferência só de leitura: existe empresa ou filial com a Focus em produção? Só números, nada gravado. */

const snapshot = async (store: any) => {
  const out: Record<string, string> = {};
  for (const c of ["companies", "branches", "fiscal_configs", "fiscal_documents", "maintenance_markers", "audit_logs"]) out[c] = JSON.stringify(await listAll(store, c));
  return out;
};

describe("conferência da Focus em produção", () => {
  it("conta configuração efetiva por filial (própria ou da empresa), separa demonstração e não grava nada", async () => {
    const store = freshStore();
    const refs = await seedBase(store);
    await store.update("companies", refs.company.id, { isDemo: false });
    const ctx = await refs.ctxFor("admin", "matriz");
    let r = await focusProductionCensus(store);
    expect(r.filiaisReaisAtivasComFocusProducao).toBe(0);
    expect(r.empresasReaisComFocusProducao).toBe(0);
    // empresa em Focus produção: as filiais sem configuração própria herdam
    await saveFiscalConfig(ctx, null, { provider: "focusnfe", environment: "producao", nfceEnabled: true });
    await saveFiscalConfig(ctx, refs.branches.shopping.id, { provider: "sefaz", environment: "homologacao" });
    // filial com configuração própria em Focus produção; e uma filial sem configuração própria herda a da empresa
    await saveFiscalConfig(ctx, refs.branches.matriz.id, { provider: "focusnfe", environment: "producao", nfceEnabled: false });
    await store.create("branches", { companyId: refs.company.id, name: "Filial sem configuração", status: "active" }, "filial-herda");
    await store.create("fiscal_documents", { companyId: refs.company.id, branchId: refs.branches.matriz.id, model: "nfe", environment: "producao", provider: "focusnfe", ref: "x1", status: "authorized", authorizedAt: new Date().toISOString(), isSimulated: false });
    await store.create("fiscal_documents", { companyId: refs.company.id, branchId: refs.branches.matriz.id, model: "nfe", environment: "homologacao", provider: "focusnfe", ref: "x2", status: "authorized", isSimulated: false });
    const before = await snapshot(store);
    const spy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    r = await logFocusProductionCensus(store);
    const line = String(spy.mock.calls[0][0]);
    spy.mockRestore();
    expect(await snapshot(store)).toEqual(before);
    expect(r.configsFocusProducao.empresa).toBe(1);
    expect(r.empresasReaisComFocusProducao).toBe(1);
    expect(r.configsFocusProducao.filial).toBe(1);
    expect(r.filiaisReaisAtivasComFocusProducao).toBe(2);
    expect(r.filiaisReaisAtivasComFocusProducaoPorModelo).toEqual({ nfe: 2, nfce: 1 });
    expect(r.notasFocusProducaoAutorizadas).toMatchObject({ total: 1, ultimos30dias: 1, empresas: 1 });
    // a linha do registro só tem números
    expect(line.startsWith("[focus_producao] ")).toBe(true);
    expect(line).not.toContain(refs.company.id);
    const leaves: unknown[] = [];
    const walk = (v: unknown) => (v && typeof v === "object" ? Object.values(v).forEach(walk) : leaves.push(v));
    walk(JSON.parse(line.slice("[focus_producao] ".length)));
    expect(leaves.every((v) => typeof v === "number")).toBe(true);
    expect(line).not.toContain(String(refs.company.name));
  });

  it("empresa de demonstração não conta como real", async () => {
    const store = freshStore();
    const refs = await seedBase(store);
    await store.update("companies", refs.company.id, { isDemo: true });
    const ctx = await refs.ctxFor("admin", "matriz");
    await saveFiscalConfig(ctx, null, { provider: "focusnfe", environment: "producao" });
    const r = await focusProductionCensus(store);
    expect(r.empresasReaisComFocusProducao).toBe(0);
    expect(r.filiaisReaisAtivasComFocusProducao).toBe(0);
    expect(r.empresasDemonstracaoComFocusProducao).toBe(1);
  });
});
