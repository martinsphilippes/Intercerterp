import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/bootstrap", () => ({ ensureBootstrap: async () => undefined }));
import fs from "node:fs";
import path from "node:path";
import { freshStore } from "./helpers";
import type { Store } from "@/lib/db/types";
import type { Ctx } from "@/lib/core/ctx";
import { detId, listAll } from "@/lib/db";
import { FEATURE_DEFAULTS } from "@/lib/core/settings";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { saveNfe, type NfeInput } from "@/domain/fiscal/nfe";
import { createDerivedNfeDraft, derivedOf, derivedInput } from "@/domain/fiscal/derived-nfe";
import { listShipments, registerShipmentReturn, revokeShipmentReturn, shipmentKindOf } from "@/domain/fiscal/shipments";
import { syncDfe, manifestDfe, listDfe, dfeAccess } from "@/domain/fiscal/dfe";
import { contingencySnapshot } from "@/domain/fiscal/contingency-monitor";
import { PARAM_MAP } from "@/app/(app)/administracao/parametros/catalog";
import { SPECIAL_ACTIONS, ROLE_TEMPLATES } from "@/lib/permissions";
import { ACTIONS_NOT_SYNCED, templateSyncPlan } from "@/lib/auth/role-sync";
import { MODULES_CATALOG } from "@/lib/modules/catalog";
import { modulesForPath } from "@/lib/modules/surfaces";
import { NAV } from "@/components/shell/nav";
import { COLLECTION_MAP } from "@/lib/db/schema";

/**
 * Etapa 7, grupo 4 (fiscal): NF-e complementar (04.15) e de ajuste (04.16), remessas (04.08), consulta DF-e (03.03) e
 * manifestação (03.04) dentro do recebimento (05.06) e monitor de contingência (04.13) dentro da NFC-e (04.02).
 * Tudo atrás de recurso desligado; a emissão de hoje não muda.
 */

const ROOT = path.resolve(__dirname, "..");
const NEW_FEATURES = ["notasDerivadas", "controleRemessas", "consultaDfe", "monitorContingencia"];
const NEW_ACTIONS = ["fiscal.derived_nfe", "fiscal.shipments", "fiscal.dfe", "fiscal.dfe_manifest", "fiscal.contingency_monitor"];

/** Chave de acesso com dígito verificador válido (módulo 11). */
function validKey(seed: string) {
  const base = ("35261200000000000000550010000" + seed).padEnd(43, "7").slice(0, 43);
  let sum = 0;
  let w = 2;
  for (let i = 42; i >= 0; i--) {
    sum += Number(base[i]) * w;
    w = w === 9 ? 2 : w + 1;
  }
  const r = sum % 11;
  return base + String(r < 2 ? 0 : 11 - r);
}

describe("etapa 7, grupo 4 — fiscal", () => {
  let store: Store;
  let refs: DemoRefs;
  let admin: Ctx;
  let cashier: Ctx;
  let cid: string;
  let branchId: string;

  const nfeInput = (over: Partial<NfeInput> = {}): NfeInput => {
    const c = refs.customers.mercado;
    return {
      branchId,
      origin: { type: "manual" },
      nature: "Venda de mercadoria",
      purpose: "normal",
      operationType: "saida",
      presence: "1",
      recipient: { partyType: "customer", partyId: c.id, name: c.name, doc: c.doc, ie: c.ie, ieIndicator: "1", email: c.email, address: c.addresses[0] },
      items: [{ skuId: refs.skus["caneca-u"].id, qty: 2000, unitPrice: 5000, discount: 0 }],
      freight: 0,
      insurance: 0,
      other: 0,
      transport: { mode: "9" },
      payments: [{ kind: "boleto", amount: 10000 }],
      referencedKeys: [],
      effects: { stock: false, financial: false },
      ...over,
    };
  };

  /** NF-e autorizada de teste: rascunho pelo caminho normal e situação gravada direto (sem provedor). */
  async function authorizedNfe(seed: string, over: Partial<NfeInput> = {}, extra: Record<string, any> = {}) {
    const d = await saveNfe(admin, nfeInput(over), { idemKey: `g4-${seed}`, transmit: false });
    return store.update("fiscal_documents", d.id, { status: "authorized", accessKey: validKey(seed), number: 900 + Number(seed.replace(/\D/g, "").slice(-2) || 1), authorizedAt: new Date(Date.now() - 90 * 86400000).toISOString(), ...extra });
  }

  beforeEach(async () => {
    store = freshStore();
    refs = await seedBase(store);
    admin = await refs.ctxFor("admin", "matriz");
    cashier = await refs.ctxFor("cashier", "matriz");
    cid = admin.companyId;
    branchId = refs.branches.matriz.id;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.FOCUSNFE_BASE_URL;
    delete process.env.FOCUSNFE_TOKEN;
  });

  it("recursos desligados, permissões próprias fora dos perfis gravados, telas e tabelas no catálogo", () => {
    for (const k of NEW_FEATURES) {
      expect((FEATURE_DEFAULTS as Record<string, boolean>)[k]).toBe(false);
      expect(PARAM_MAP[`feature.${k}`]?.default).toBe(false);
    }
    const keys = SPECIAL_ACTIONS.map((a) => a.key as string);
    for (const a of NEW_ACTIONS) {
      expect(keys).toContain(a);
      expect(ACTIONS_NOT_SYNCED).toContain(a);
    }
    for (const t of ROLE_TEMPLATES) {
      const old = (t.actions as string[]).filter((a) => !ACTIONS_NOT_SYNCED.includes(a));
      const plan = templateSyncPlan({ id: "r", system: true, key: t.key, actions: old, templateActions: old });
      for (const a of NEW_ACTIONS) expect(plan?.missing ?? []).not.toContain(a);
    }
    for (const c of ["dfe_documents", "shipment_returns"]) expect(COLLECTION_MAP[c]).toBeTruthy();
    const nav = NAV.flatMap((g) => g.items.map((i) => `${i.href}|${i.feature ?? ""}|${i.action ?? ""}`));
    expect(nav).toContain("/compras/recebimentos/dfe|consultaDfe|fiscal.dfe");
    expect(nav).toContain("/fiscal/remessas|controleRemessas|fiscal.shipments");
    expect(modulesForPath("/compras/recebimentos/dfe")?.modules).toContain("compras.recebimento");
    expect(modulesForPath("/fiscal/remessas")?.modules).toContain("fiscal.nfe");
    expect(MODULES_CATALOG.find((m) => m.key === "fiscal.nfce")?.surfaces.features).toContain("monitorContingencia");
    // telas novas ficam atrás do recurso e da permissão própria
    for (const f of ["src/app/(app)/compras/recebimentos/dfe/page.tsx", "src/app/(app)/fiscal/remessas/page.tsx"]) {
      const src = fs.readFileSync(path.join(ROOT, f), "utf8");
      expect(src).toContain("requireFeaturePage");
      expect(src).toMatch(/canDo\(s\.user, "fiscal\./);
    }
  });

  it("04.15/04.16: complementar e ajuste viram rascunho avulso com a chave referenciada; a nota de origem não muda", async () => {
    const src = await authorizedNfe("11");
    const before = JSON.stringify(await store.get("fiscal_documents", src.id));
    const input = derivedInput(src, "complementar");
    expect(input).toMatchObject({ origin: { type: "manual" }, purpose: "complementar", referencedKeys: [src.accessKey], payments: [], effects: { stock: false, financial: false } });
    const c1 = await createDerivedNfeDraft(admin, src.id, "complementar");
    expect(c1).toMatchObject({ status: "draft", purpose: "complementar", originType: "manual" });
    expect(c1.service.referencedKeys).toEqual([src.accessKey]);
    expect(c1.effects).toMatchObject({ stock: false, financial: false });
    // duplo clique devolve o mesmo rascunho aberto
    expect((await createDerivedNfeDraft(admin, src.id, "complementar")).id).toBe(c1.id);
    const a1 = await createDerivedNfeDraft(admin, src.id, "ajuste");
    expect(a1.purpose).toBe("ajuste");
    expect((await derivedOf(admin, src.id)).map((d) => d.id).sort()).toEqual([c1.id, a1.id].sort());
    // encerrado o primeiro, o próximo é outro documento (nova referência)
    await store.update("fiscal_documents", c1.id, { status: "discarded" });
    const c2 = await createDerivedNfeDraft(admin, src.id, "complementar");
    expect(c2.id).not.toBe(c1.id);
    expect(JSON.stringify(await store.get("fiscal_documents", src.id))).toBe(before);
    const audits = await listAll(store, "audit_logs", { filters: [["eq", "companyId", cid]] });
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["nfe.complementary_create", "nfe.adjustment_create"]));
    // sem permissão, nota não autorizada ou de outra filial: recusado
    await expect(createDerivedNfeDraft(cashier, src.id, "complementar")).rejects.toThrow();
    const draft = await saveNfe(admin, nfeInput(), { idemKey: "g4-draft", transmit: false });
    await expect(createDerivedNfeDraft(admin, draft.id, "ajuste")).rejects.toThrow(/autorizada/);
    const other = await refs.ctxFor("admin", "shopping");
    await expect(createDerivedNfeDraft(other, src.id, "ajuste")).rejects.toThrow(/outra filial/);
  });

  it("04.08: remessas autorizadas aparecem com dias; retorno registra, desfaz sem apagar e registra de novo", async () => {
    const conserto = await authorizedNfe("21", { nature: "Remessa para conserto ou reparo", items: [{ skuId: refs.skus["caneca-u"].id, qty: 1000, unitPrice: 5000, discount: 0, cfop: "5915" }], payments: [] });
    const venda = await authorizedNfe("22");
    expect(shipmentKindOf(conserto)).toBe("remessa_conserto");
    expect(shipmentKindOf(venda)).toBeNull();
    let rows = await listShipments(admin);
    expect(rows.map((r) => r.doc.id)).toEqual([conserto.id]);
    expect(rows[0]).toMatchObject({ kind: "remessa_conserto", expectsReturn: true, ret: null });
    expect(rows[0].days).toBeGreaterThanOrEqual(89);
    const stockBefore = JSON.stringify(await listAll(store, "stock_movements", { filters: [["eq", "companyId", cid]] }));
    await registerShipmentReturn(admin, conserto.id, { returnedAt: "2026-12-10", returnKey: validKey("23"), note: "voltou do conserto" });
    await expect(registerShipmentReturn(admin, conserto.id, { returnedAt: "2026-12-10" })).rejects.toThrow(/já foi registrado/);
    rows = await listShipments(admin);
    expect(rows[0].ret?.note).toBe("voltou do conserto");
    await revokeShipmentReturn(admin, conserto.id, "digitei errado");
    expect((await listShipments(admin))[0].ret).toBeNull();
    expect(await store.get("shipment_returns", detId("shipret", cid, conserto.id))).toMatchObject({ revokeReason: "digitei errado" });
    await registerShipmentReturn(admin, conserto.id, { returnedAt: "2026-12-11" });
    expect((await listShipments(admin))[0].ret?.revokedAt ?? null).toBeNull();
    expect(JSON.stringify(await listAll(store, "stock_movements", { filters: [["eq", "companyId", cid]] }))).toBe(stockBefore);
    await expect(registerShipmentReturn(admin, venda.id, { returnedAt: "2026-12-10" })).rejects.toThrow(/não encontrada/);
    await expect(registerShipmentReturn(cashier, conserto.id, { returnedAt: "2026-12-10" })).rejects.toThrow();
    const audits = await listAll(store, "audit_logs", { filters: [["eq", "entityId", conserto.id]] });
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["shipment.return", "shipment.return_revoke"]));
  });

  it("03.03/03.04: sem Focus não chama ninguém; com Focus consulta sob demanda e manifesta só com confirmação do provedor", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    expect(await dfeAccess(admin)).toMatchObject({ ok: false });
    await expect(syncDfe(admin)).rejects.toThrow(/Focus/);
    expect(spy).not.toHaveBeenCalled();
    await store.update("fiscal_configs", detId("fiscalcfg", `${cid}|${branchId}`), { provider: "focusnfe", tokenRef: "FOCUSNFE_TOKEN" });
    process.env.FOCUSNFE_TOKEN = "token-de-teste";
    process.env.FOCUSNFE_BASE_URL = "http://focus.teste";
    const k1 = validKey("31");
    const k2 = validKey("32");
    const calls: string[] = [];
    spy.mockImplementation(async (url: any, init?: any) => {
      const u = String(url);
      calls.push(`${init?.method ?? "GET"} ${u}`);
      if (u.includes("/manifesto")) {
        const body = JSON.parse(init.body);
        if (body.tipo === "desconhecimento") return new Response(JSON.stringify({ status: "erro", mensagem_sefaz: "Rejeição de teste" }), { status: 422 });
        return new Response(JSON.stringify({ status: "evento_registrado", status_sefaz: "135", protocolo: "135260000000001" }), { status: 200 });
      }
      if (u.includes("versao=0"))
        return new Response(JSON.stringify([
          { chave_nfe: k1, nome_emitente: "Fornecedor A", documento_emitente: "11222333000181", valor_total: "123.45", data_emissao: "2026-12-15T10:00:00-03:00", situacao: "autorizada", versao: 5 },
          { chave_nfe: k2, nome_emitente: "Fornecedor B", documento_emitente: "11222333000262", valor_total: "10", data_emissao: "2026-12-16T10:00:00-03:00", situacao: "cancelada", versao: 6 },
          { chave_nfe: "123", versao: 7 },
        ]), { status: 200 });
      return new Response("[]", { status: 200 });
    });
    expect(await syncDfe(admin)).toEqual({ novas: 2, atualizadas: 0 });
    expect(calls[0]).toContain("/v2/nfes_recebidas?cnpj=");
    expect(calls.some((c) => c.includes("versao=7"))).toBe(true);
    const rows = await listDfe(admin);
    expect(rows.map((r) => r.accessKey).sort()).toEqual([k1, k2].sort());
    const a = rows.find((r) => r.accessKey === k1)!;
    expect(a.total).toBe(12345);
    expect(JSON.stringify(a)).not.toContain("token-de-teste");
    await manifestDfe(admin, a.id, "ciencia");
    expect((await store.get("dfe_documents", a.id))).toMatchObject({ manifest: "ciencia", manifestProtocol: "135260000000001" });
    await expect(manifestDfe(admin, a.id, "nao_realizada", "curta")).rejects.toThrow(/justificativa/);
    await expect(manifestDfe(admin, a.id, "desconhecimento")).rejects.toThrow(/não registrou/);
    expect((await store.get("dfe_documents", a.id))).toMatchObject({ manifest: "ciencia", manifestError: "Rejeição de teste" });
    await expect(manifestDfe(cashier, a.id, "confirmacao")).rejects.toThrow();
    const audits = await listAll(store, "audit_logs", { filters: [["eq", "companyId", cid]] });
    expect(audits.map((x) => x.action)).toEqual(expect.arrayContaining(["dfe.query", "dfe.manifest", "dfe.manifest_rejected"]));
    for (const x of audits.filter((y) => String(y.action).startsWith("dfe."))) expect(JSON.stringify(x)).not.toContain("token-de-teste");
  });

  it("04.13: monitor só lê as NFC-e em contingência da filial e destaca as antigas", async () => {
    const mk = async (n: number, status: string, hoursAgo: number, contingency = true) =>
      store.create("fiscal_documents", { companyId: cid, branchId, model: "nfce", ref: `g4-nfce-${n}`, status, contingency, number: n, total: 1000, issuedAt: new Date(Date.now() - hoursAgo * 3600000).toISOString() }, detId("fiscaldoc", `g4-nfce-${n}`));
    await mk(1, "queued", 30);
    await mk(2, "processing", 2);
    await mk(3, "authorized", 50);
    await mk(4, "queued", 5, false);
    const before = JSON.stringify(await listAll(store, "fiscal_documents", { filters: [["eq", "model", "nfce"]] }));
    const snap = await contingencySnapshot(admin);
    expect(snap).toMatchObject({ total: 2, overdue: 1, oldestHours: 30 });
    expect(snap.rows.map((r) => r.where)).toEqual(["fila", "provedor"]);
    expect(JSON.stringify(await listAll(store, "fiscal_documents", { filters: [["eq", "model", "nfce"]] }))).toBe(before);
    await expect(contingencySnapshot(cashier)).rejects.toThrow();
  });
});
