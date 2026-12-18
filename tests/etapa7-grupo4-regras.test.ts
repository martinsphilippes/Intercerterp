import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/bootstrap", () => ({ ensureBootstrap: async () => undefined }));
import { freshStore } from "./helpers";
import "@/domain/jobs-registry";
import type { Store } from "@/lib/db/types";
import type { Ctx } from "@/lib/core/ctx";
import { detId, listAll } from "@/lib/db";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { currentIssues, loadOrigin, saveNfe, type NfeInput } from "@/domain/fiscal/nfe";
import { queryDocument, submitDraft, toProviderPayload } from "@/domain/fiscal/service";
import { createDerivedNfeDraft } from "@/domain/fiscal/derived-nfe";
import { listShipments, registerShipmentReturn } from "@/domain/fiscal/shipments";
import { syncDfe, manifestDfe, listDfe } from "@/domain/fiscal/dfe";
import { contingencySnapshot, CONTINGENCY_ALERT_HOURS } from "@/domain/fiscal/contingency-monitor";

/**
 * Etapa 7, grupo 4 — uma regra principal por item (04.15, 04.16, 04.08, 03.03, 03.04, 04.06, 04.07, 04.13),
 * com a emissão pelo provedor de simulação quando a regra depende da nota autorizada.
 */

function validKey(seed: string) {
  const base = ("35261200000000000000550010000" + seed).padEnd(43, "3").slice(0, 43);
  let sum = 0;
  let w = 2;
  for (let i = 42; i >= 0; i--) {
    sum += Number(base[i]) * w;
    w = w === 9 ? 2 : w + 1;
  }
  const r = sum % 11;
  return base + String(r < 2 ? 0 : 11 - r);
}

describe("etapa 7, grupo 4 — regra principal de cada item", () => {
  let store: Store;
  let refs: DemoRefs;
  let admin: Ctx;
  let cid: string;
  let branchId: string;

  const input = (over: Partial<NfeInput> = {}): NfeInput => {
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

  /** NF-e emitida de verdade pelo provedor de simulação (autorizada, com chave). */
  async function emitted(idem: string, over: Partial<NfeInput> = {}) {
    const d = await saveNfe(admin, input(over), { idemKey: idem, transmit: true });
    return queryDocument(admin, d.id);
  }

  const counts = async () => ({
    moves: (await listAll(store, "stock_movements", { filters: [["eq", "companyId", cid]] })).length,
    titles: (await listAll(store, "titles", { filters: [["eq", "companyId", cid]] })).length,
    docs: (await listAll(store, "fiscal_documents", { filters: [["eq", "companyId", cid]] })).length,
  });

  beforeEach(async () => {
    store = freshStore();
    refs = await seedBase(store);
    admin = await refs.ctxFor("admin", "matriz");
    cid = admin.companyId;
    branchId = refs.branches.matriz.id;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.FOCUSNFE_BASE_URL;
    delete process.env.FOCUSNFE_TOKEN;
  });

  it("04.15 complementar: autorizada pelo provedor, não mexe em estoque nem financeiro, mesmo editada pedindo efeitos", async () => {
    const src = await emitted("rg-src-c", { effects: { stock: true, financial: true } });
    expect(src.status).toBe("authorized");
    const draft = await createDerivedNfeDraft(admin, src.id, "complementar");
    // edição no assistente tentando ligar estoque e financeiro: o servidor recusa os efeitos
    const edited = await saveNfe(admin, { ...input({ purpose: "complementar", referencedKeys: [src.accessKey], payments: [] }), items: [{ skuId: refs.skus["caneca-u"].id, qty: 1000, unitPrice: 300, discount: 0 }], effects: { stock: true, financial: true } }, { idemKey: "x", draftId: draft.id, transmit: false });
    expect(edited.effects).toMatchObject({ stock: false, financial: false });
    const before = await counts();
    await submitDraft(admin, draft.id);
    const doc = await queryDocument(admin, draft.id);
    expect(doc.status).toBe("authorized");
    const after = await counts();
    expect(after.moves).toBe(before.moves);
    expect(after.titles).toBe(before.titles);
    const company = await store.getOrThrow("companies", cid);
    const payload = toProviderPayload(doc, company, await store.get("branches", branchId), await store.get("fiscal_configs", detId("fiscalcfg", `${cid}|${branchId}`)));
    expect(String(payload.finalidade_emissao)).toBe("2");
    expect(JSON.stringify(payload.notas_referenciadas)).toContain(src.accessKey);
  });

  it("04.16 ajuste: finalidade 3, chave referenciada e nenhum efeito de estoque ou financeiro na autorização", async () => {
    const src = await emitted("rg-src-a");
    const draft = await createDerivedNfeDraft(admin, src.id, "ajuste");
    const before = await counts();
    await submitDraft(admin, draft.id);
    const doc = await queryDocument(admin, draft.id);
    expect(doc.status).toBe("authorized");
    expect(doc.effects).toMatchObject({ stock: false, financial: false });
    const after = await counts();
    expect([after.moves, after.titles]).toEqual([before.moves, before.titles]);
    const payload = toProviderPayload(doc, await store.getOrThrow("companies", cid), await store.get("branches", branchId), await store.get("fiscal_configs", detId("fiscalcfg", `${cid}|${branchId}`)));
    expect(String(payload.finalidade_emissao)).toBe("3");
    expect(JSON.stringify(payload.notas_referenciadas)).toContain(src.accessKey);
  });

  it("04.08 remessa: registrar o retorno não emite nota, não chama provedor e não mexe em estoque", async () => {
    const rem = await emitted("rg-rem", { nature: "Remessa para conserto ou reparo", items: [{ skuId: refs.skus["caneca-u"].id, qty: 1000, unitPrice: 5000, discount: 0, cfop: "5915" }], payments: [{ kind: "none", amount: 0 }] });
    expect(rem.status).toBe("authorized");
    expect((await listShipments(admin)).map((r) => r.doc.id)).toEqual([rem.id]);
    const spy = vi.spyOn(globalThis, "fetch");
    const before = await counts();
    const events = (await listAll(store, "fiscal_events", { filters: [["eq", "documentId", rem.id]] })).length;
    await registerShipmentReturn(admin, rem.id, { returnedAt: "2026-12-15", note: "voltou" });
    expect(await counts()).toEqual(before);
    expect((await listAll(store, "fiscal_events", { filters: [["eq", "documentId", rem.id]] })).length).toBe(events);
    expect(spy).not.toHaveBeenCalled();
  });

  async function focus() {
    await store.update("fiscal_configs", detId("fiscalcfg", `${cid}|${branchId}`), { provider: "focusnfe", tokenRef: "FOCUSNFE_TOKEN" });
    process.env.FOCUSNFE_TOKEN = "token-teste";
    process.env.FOCUSNFE_BASE_URL = "http://focus.teste";
  }

  it("03.03 notas recebidas: consultar de novo não duplica; só chama o provedor quando pedido", async () => {
    await focus();
    const k = validKey("41");
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url: any) =>
      String(url).includes("versao=0") ? new Response(JSON.stringify([{ chave_nfe: k, nome_emitente: "Fornecedor", valor_total: "50.00", situacao: "autorizada", versao: 3 }]), { status: 200 }) : new Response("[]", { status: 200 }),
    );
    expect(await listDfe(admin)).toEqual([]);
    expect(spy).not.toHaveBeenCalled(); // listar não consulta o provedor
    expect(await syncDfe(admin)).toEqual({ novas: 1, atualizadas: 0 });
    expect(await syncDfe(admin)).toEqual({ novas: 0, atualizadas: 0 }); // segunda consulta parte da versão guardada
    expect((await listDfe(admin)).map((d) => d.accessKey)).toEqual([k]);
    expect(spy.mock.calls.map((c) => String(c[0])).some((u) => u.includes("versao=3"))).toBe(true);
  });

  it("03.04 manifestação: só grava com a confirmação do provedor (falha de rede, HTTP 200 sem registro e recusa não gravam)", async () => {
    await focus();
    const k = validKey("42");
    const responses: Array<() => Response> = [
      () => new Response(JSON.stringify([{ chave_nfe: k, versao: 1, situacao: "autorizada" }]), { status: 200 }),
      () => new Response("[]", { status: 200 }),
      () => { throw new TypeError("fetch failed"); },
      () => new Response(JSON.stringify({ status: "processando" }), { status: 200 }),
      () => new Response(JSON.stringify({ status: "erro", mensagem_sefaz: "Rejeição" }), { status: 422 }),
      () => new Response(JSON.stringify({ status: "evento_registrado", status_sefaz: "135", protocolo: "P1" }), { status: 200 }),
    ];
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => responses.shift()!());
    await syncDfe(admin);
    const d = (await listDfe(admin))[0];
    await expect(manifestDfe(admin, d.id, "confirmacao")).rejects.toThrow(/Nada foi registrado/);
    expect((await store.get("dfe_documents", d.id))!.manifest ?? null).toBeNull();
    await expect(manifestDfe(admin, d.id, "confirmacao")).rejects.toThrow(/não registrou/);
    expect((await store.get("dfe_documents", d.id))!.manifest ?? null).toBeNull();
    await expect(manifestDfe(admin, d.id, "confirmacao")).rejects.toThrow(/não registrou/);
    expect((await store.get("dfe_documents", d.id))!.manifest ?? null).toBeNull();
    await manifestDfe(admin, d.id, "confirmacao");
    expect(await store.get("dfe_documents", d.id)).toMatchObject({ manifest: "confirmacao", manifestProtocol: "P1" });
    // depois da confirmação, ciência não é aceita (nem chega ao provedor)
    await expect(manifestDfe(admin, d.id, "ciencia")).rejects.toThrow(/conclusiva/);
  });

  it("04.06 devolução: exige a chave da nota de origem antes de transmitir", async () => {
    const devolucao = { nature: "Devolução de venda", purpose: "devolucao" as const, operationType: "entrada" as const, payments: [{ kind: "none", amount: 0 }] };
    const semChave = await saveNfe(admin, input(devolucao), { idemKey: "rg-dev-1", transmit: false });
    expect((await currentIssues(admin, semChave)).join(" ")).toMatch(/devolução sem chave/);
    // a validação antes do envio barra: o documento não chega a ser autorizado
    const sent = await submitDraft(admin, semChave.id);
    expect(sent.status).not.toBe("authorized");
    expect(String(sent.statusMessage ?? "")).toMatch(/devolução sem chave/);
    const src = await emitted("rg-dev-src");
    const comChave = await saveNfe(admin, input({ ...devolucao, referencedKeys: [src.accessKey] }), { idemKey: "rg-dev-2", transmit: false });
    expect((await currentIssues(admin, comChave)).join(" ")).not.toMatch(/devolução sem chave/);
  });

  it("04.07 transferência: NF-e autorizada não movimenta estoque (quem movimenta é a transferência) e usa CFOP de transferência", async () => {
    const t = await store.create("transfers", { companyId: cid, branchId, number: 991, fromBranchId: branchId, toBranchId: refs.branches.shopping.id, status: "shipped", items: [{ skuId: refs.skus["caneca-u"].id, qty: 2000, shippedQty: 2000, unitCost: 1500, name: "Caneca" }] });
    const pre = await loadOrigin(admin, "transfer", t.id, branchId);
    expect(pre.effectsLocked).toBe(true);
    const before = await counts();
    const d = await saveNfe(admin, { ...pre.input, effects: { stock: true, financial: true } }, { idemKey: "rg-tr", transmit: true });
    const doc = await queryDocument(admin, d.id);
    expect(doc.status).toBe("authorized");
    expect(doc.items[0].cfop).toBe("5152");
    const after = await counts();
    expect([after.moves, after.titles]).toEqual([before.moves, before.titles]);
  });

  it("04.13 contingência: destaca a partir de 20 horas (19 h não), só NFC-e em contingência da filial", async () => {
    const mk = (n: number, hoursAgo: number, over: Record<string, any> = {}) =>
      store.create("fiscal_documents", { companyId: cid, branchId, model: "nfce", ref: `rg-c-${n}`, status: "queued", contingency: true, number: n, total: 100, issuedAt: new Date(Date.now() - hoursAgo * 3600000 - 60000).toISOString(), ...over }, detId("fiscaldoc", `rg-c-${n}`));
    expect(CONTINGENCY_ALERT_HOURS).toBe(20);
    await mk(1, 19);
    await mk(2, 20);
    await mk(3, 21, { status: "processing" });
    await mk(4, 30, { branchId: refs.branches.shopping.id });
    await mk(5, 30, { model: "nfe" });
    const snap = await contingencySnapshot(admin);
    expect(snap.total).toBe(3);
    expect(snap.overdue).toBe(2);
    expect(snap.rows.filter((r) => r.hours >= snap.alertHours).map((r) => r.doc.number).sort()).toEqual([2, 3]);
  });
});
