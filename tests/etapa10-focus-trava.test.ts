import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import "@/domain/jobs-registry";
import { detId, listAll } from "@/lib/db";
import type { Store } from "@/lib/db/types";
import type { Ctx } from "@/lib/core/ctx";
import { cancelDocument, disableNumbers, retransmit, saveFiscalConfig } from "@/domain/fiscal/service";
import { saveNfe, type NfeInput } from "@/domain/fiscal/nfe";
import { emissionRefusal, focusProductionRefusal, proofNotes, releaseConditions, releaseId, releaseProduction, revokeProductionRelease } from "@/domain/fiscal/production-release";

/**
 * Etapa 10, item c — trava de produção na Focus NFe: a mesma regra de liberação do SEFAZ direto. Sem liberação da
 * filial e do modelo, a produção pela Focus é recusada antes de qualquer chamada à Focus. A prova (nota autorizada em
 * homologação) vale por filial e modelo, qualquer que seja o provedor do teste. A homologação da Focus não muda.
 * A Focus é falsa (fetch interceptado): nenhuma chamada sai do teste.
 */

const ROOT = path.resolve(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");

let store: Store;
let refs: DemoRefs;
const CNPJ = { matriz: "11222333000181", shopping: "11222333000262" } as const;
const calls: string[] = [];
const posts = (p: string) => calls.filter((c) => c.startsWith("POST ") && c.includes(p)).length;
let nextNumber = 100;
/** NF-e autorizada em homologação pela Focus (falsa) no primeiro teste: é prova real da filial */
let homologDocId = "";

function key(cnpj: string, model: "nfe" | "nfce", n: number) {
  return `352612${cnpj}${model === "nfce" ? "65" : "55"}001${String(n).padStart(9, "0")}1123456789`.slice(0, 44);
}

beforeAll(async () => {
  store = freshStore();
  refs = await seedBase(store);
  await store.create("users", { name: "Paula Plataforma", email: "paula@plataforma.local", status: "active", isAdmin: true, companyIds: [], branchIds: [] }, "paula-plataforma");
  process.env.FOCUSNFE_TOKEN = "token-de-teste";
  process.env.FOCUSNFE_BASE_URL = "http://focus.teste";
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url: any, init?: any) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${u}`);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (method === "GET" && u.includes("/v2/nfe/teste-conexao")) return json({ codigo: "nao_encontrado", mensagem: "Nota fiscal não encontrada" }, 404);
    if (method === "POST" && u.includes("/inutilizacao")) return json({ status: "autorizado", protocolo: "135260000700001" });
    if (method === "POST" && /\/v2\/(nfe|nfce)\?ref=/.test(u)) {
      const n = nextNumber++;
      return json({ status: "autorizado", status_sefaz: "100", mensagem_sefaz: "Autorizado o uso da NF-e", chave_nfe: `NFe${key(CNPJ.matriz, u.includes("/nfce") ? "nfce" : "nfe", n)}`, numero: String(n), serie: "1", protocolo: `13526000090${String(n).padStart(4, "0")}` });
    }
    if (method === "DELETE") return json({ status: "cancelado", status_sefaz: "135", mensagem_sefaz: "Evento registrado" });
    if (method === "GET" && /\/v2\/(nfe|nfce)\//.test(u)) return json({ codigo: "nao_encontrado", mensagem: "Nota fiscal não encontrada" }, 404);
    return json({ codigo: "nao_encontrado" }, 404);
  });
});

afterAll(() => {
  vi.restoreAllMocks();
  delete process.env.FOCUSNFE_TOKEN;
  delete process.env.FOCUSNFE_BASE_URL;
});

const nfeInput = (branchId: string): NfeInput => {
  const c = refs.customers.mercado;
  const sku = refs.skus["caneca-u"];
  return {
    branchId,
    origin: { type: "manual" },
    nature: "Venda de mercadoria",
    purpose: "normal",
    operationType: "saida",
    presence: "1",
    recipient: { partyType: "customer", partyId: c.id, name: c.name, doc: c.doc, ie: c.ie, ieIndicator: "1", email: c.email, address: c.addresses[0] },
    items: [{ skuId: sku.id, qty: 2000, unitPrice: 5000, discount: 0 }],
    freight: 0,
    insurance: 0,
    other: 0,
    transport: { mode: "9" },
    payments: [{ kind: "pix", amount: 10000 }],
    referencedKeys: [],
    effects: { stock: false, financial: false },
  } as NfeInput;
};

async function platformCtx(branchKey: "matriz" | "shopping" = "matriz"): Promise<Ctx> {
  const ctx = await refs.ctxFor("admin", branchKey);
  return { ...ctx, user: { ...ctx.user, isAdmin: true, name: "Paula Plataforma" } };
}

async function useFocus(branchKey: "matriz" | "shopping", environment: "homologacao" | "producao") {
  const ctx = await refs.ctxFor("admin", branchKey);
  const branchId = refs.branches[branchKey].id;
  await store.update("fiscal_configs", detId("fiscalcfg", `${refs.company.id}|${branchId}`), { provider: "focusnfe", tokenRef: "FOCUSNFE_TOKEN", environment, nfeEnabled: true, contingency: false, checkAvailability: false });
  return { ctx, branchId };
}

/** Nota de prova gravada direto: autorizada em homologação pela filial (chave com UF, CNPJ e modelo certos). */
async function proofDoc(branchKey: "matriz" | "shopping", model: "nfe" | "nfce", over: Record<string, any> = {}) {
  const n = nextNumber++;
  const ref = `prova-focus-${model}-${branchKey}-${n}`;
  return store.create("fiscal_documents", {
    companyId: refs.company.id, branchId: refs.branches[branchKey].id, model, environment: "homologacao", provider: "focusnfe", ref, series: "1", number: n,
    accessKey: key(CNPJ[branchKey], model, n), status: "authorized", protocol: "135260000099999", authorizedAt: "2026-12-18T12:00:00.000Z", isSimulated: false, total: 1000, sentEnvironment: "homologacao", ...over,
  });
}

const audits = async (action: string) => (await listAll(store, "audit_logs")).filter((a) => a.action === action);

describe("trava de produção na Focus NFe (padrão fechado)", () => {
  it("homologação pela Focus não muda: a NF-e sai normalmente", async () => {
    const { ctx, branchId } = await useFocus("matriz", "homologacao");
    const before = posts("/v2/nfe?ref=");
    const d = await saveNfe(ctx, nfeInput(branchId), { idemKey: "focus-hom-1", transmit: true });
    expect(posts("/v2/nfe?ref=")).toBe(before + 1);
    expect(d.status).toBe("authorized");
    expect(d.environment).toBe("homologacao");
    expect(d.sentEnvironment).toBe("homologacao");
    homologDocId = d.id;
  });

  it("produção sem liberação: NF-e recusada antes de chamar a Focus, com mensagem clara e auditoria", async () => {
    const { ctx, branchId } = await useFocus("matriz", "producao");
    const before = posts("/v2/nfe?ref=");
    const d = await saveNfe(ctx, nfeInput(branchId), { idemKey: "focus-prod-fechado", transmit: true });
    expect(posts("/v2/nfe?ref=")).toBe(before); // nada chegou à Focus
    expect(d.status).not.toBe("authorized");
    expect(d.statusMessage).toMatch(/Focus NFe em produção ainda não liberado para esta filial \(NF-e\)/);
    expect(d.statusMessage).toMatch(/administrador da plataforma/);
    const a = (await audits("document.production_refused")).at(-1)!;
    expect(a.result).toBe("failure");
    expect(a.summary).toMatch(/Focus NFe recusada/);
    expect(JSON.stringify(a)).not.toMatch(/token-de-teste/);
  });

  it("rascunho criado em homologação e transmitido com a filial em produção: também recusado", async () => {
    const { ctx, branchId } = await useFocus("matriz", "homologacao");
    const draft = await saveNfe(ctx, nfeInput(branchId), { idemKey: "focus-rascunho", transmit: false });
    await useFocus("matriz", "producao");
    const before = posts("/v2/nfe?ref=");
    const sent = await retransmit(ctx, draft.id);
    expect(posts("/v2/nfe?ref=")).toBe(before);
    expect(sent.status).not.toBe("authorized");
    expect(sent.statusMessage).toMatch(/Focus NFe em produção ainda não liberado/);
  });

  it("inutilização em produção pela Focus: recusada sem chamar a Focus, com auditoria", async () => {
    const { ctx, branchId } = await useFocus("matriz", "producao");
    const e = await disableNumbers(ctx, { branchId, model: "nfe", series: "1", from: 900, to: 901, justification: "Teste de inutilização sem liberação" }).catch((x) => x);
    expect(String(e?.message)).toMatch(/Focus NFe em produção ainda não liberado/);
    expect(posts("/inutilizacao")).toBe(0);
    expect((await audits("numbers.disable_refused")).at(-1)!.result).toBe("failure");
  });

  it("a função da trava: só produção, só NF-e e NFC-e; sem filial identificada recusa", async () => {
    const base = { companyId: refs.company.id, branchId: refs.branches.matriz.id, cnpj: CNPJ.matriz };
    expect(await focusProductionRefusal(store, { ...base, model: "nfe", environment: "homologacao" })).toBeNull();
    expect(await focusProductionRefusal(store, { ...base, model: "nfse", environment: "producao" })).toBeNull();
    expect((await focusProductionRefusal(store, { ...base, model: "nfce", environment: "producao" }))?.message).toMatch(/\(NFC-e\)/);
    const none = await focusProductionRefusal(store, { companyId: refs.company.id, branchId: null, model: "nfe", environment: "producao", cnpj: "99888777000166" });
    expect(none?.message).toMatch(/Focus NFe em produção: não foi possível identificar a filial/);
  });

  it("inutilização pela Focus com modelo inválido: recusada sem chamar a Focus", async () => {
    const { ctx, branchId } = await useFocus("matriz", "producao");
    const e = await disableNumbers(ctx, { branchId, model: "nfse" as any, series: "1", from: 950, to: 951, justification: "Teste de inutilização com modelo inválido" }).catch((x) => x);
    expect(String(e?.message)).toMatch(/Modelo inválido/);
    expect(posts("/inutilizacao")).toBe(0);
  });

  it("endereço da Focus trocado por variável do servidor: o ambiente é o do endereço (produção conta como produção)", async () => {
    const { FocusNfeProvider } = await import("@/domain/fiscal/providers");
    expect(new FocusNfeProvider("t", "homologacao", "https://api.focusnfe.com.br").environment).toBe("producao");
    expect(new FocusNfeProvider("t", "producao", "https://homologacao.focusnfe.com.br").environment).toBe("homologacao");
    expect(new FocusNfeProvider("t", "homologacao", "http://focus.teste").environment).toBe("homologacao");
    expect(new FocusNfeProvider("t", "producao").environment).toBe("producao");
  });

  it("o texto do SEFAZ direto continua o mesmo (o nome da Focus só aparece no caminho da Focus)", async () => {
    const r = await emissionRefusal(store, { companyId: refs.company.id, branchId: refs.branches.matriz.id, model: "nfe", uf: "SP", environment: "producao" });
    expect(r?.message).toMatch(/^SEFAZ direto em produção ainda não liberado para esta filial \(NF-e\)/);
  });
});

describe("liberação da Focus: a mesma regra, a prova vale qualquer que seja o provedor", () => {
  it("condições: a Focus é aceita, o teste exige a credencial aceita pela Focus, e a primeira filial da UF precisa de prova", async () => {
    await useFocus("matriz", "homologacao");
    const ctx = await platformCtx();
    const c = await releaseConditions(ctx, refs.branches.matriz.id, "nfe");
    expect(c.conditions.find((x) => x.key === "provider")).toMatchObject({ ok: true, text: "A filial usa a Focus NFe." });
    expect(c.conditions.find((x) => x.key === "connection")?.text).toMatch(/Focus NFe aceite a credencial/);
    const bad = await releaseConditions(ctx, refs.branches.matriz.id, "nfe", { ok: false, message: "Credencial recusada pelo provedor (HTTP 401)" });
    expect(bad.conditions.find((x) => x.key === "connection")).toMatchObject({ ok: false });
    // teste "107" do SEFAZ direto não vale para a filial que usa a Focus
    const sefazTest = await releaseConditions(ctx, refs.branches.matriz.id, "nfe", { ok: true, message: "ok", detail: { provider: "sefaz", environment: "homologacao", uf: "SP", nfe: "107", nfce: null } });
    expect(sefazTest.conditions.find((x) => x.key === "connection")?.ok).toBe(false);
  });

  it("nota de simulação ou de produção não vale como prova; a liberação é recusada e registrada", async () => {
    await useFocus("matriz", "homologacao");
    await store.update("fiscal_configs", detId("fiscalcfg", `${refs.company.id}|${refs.branches.matriz.id}`), { nfceEnabled: true });
    await proofDoc("matriz", "nfce", { isSimulated: true });
    await proofDoc("matriz", "nfce", { environment: "producao" });
    await proofDoc("matriz", "nfce", { provider: "simulated" });
    // nota antiga da Focus, sem o ambiente do envio gravado (podia dizer homologação e ter saído em produção)
    await proofDoc("matriz", "nfce", { sentEnvironment: undefined });
    await proofDoc("matriz", "nfce", { sentEnvironment: "producao" });
    const e = await releaseProduction(await platformCtx(), { branchId: refs.branches.matriz.id, model: "nfce", accountantName: "Carlos Contador", accountantOkDate: "2026-12-18" }).catch((x) => x);
    await store.update("fiscal_configs", detId("fiscalcfg", `${refs.company.id}|${refs.branches.matriz.id}`), { nfceEnabled: false });
    expect(e.message).toMatch(/Não liberado/);
    expect(e.message).toMatch(/falta uma NFC-e autorizada em homologação por esta filial, pela Focus NFe ou pelo SEFAZ direto/);
    expect((await audits("production.release_refused")).length).toBeGreaterThan(0);
  });

  it("administrador da empresa não libera (só o administrador da plataforma)", async () => {
    const ctx = await refs.ctxFor("admin", "matriz");
    await expect(releaseProduction(ctx, { branchId: refs.branches.matriz.id, model: "nfe" })).rejects.toThrow(/administrador da plataforma/);
  });

  it("com a nota autorizada em homologação pela Focus e a credencial aceita: libera e registra o caminho", async () => {
    await useFocus("matriz", "homologacao");
    const proof = await proofDoc("matriz", "nfe");
    const rel = await releaseProduction(await platformCtx(), { branchId: refs.branches.matriz.id, model: "nfe" });
    expect(rel.status).toBe("released");
    expect(rel.provider).toBe("focusnfe");
    expect(rel.testCStat).toBeNull();
    expect(rel.firstOfUf).toBe(true);
    // a NF-e que saiu pela Focus em homologação no primeiro teste é prova de verdade
    expect(homologDocId).not.toBe("");
    expect(rel.proofs.map((p: any) => p.id)).toEqual(expect.arrayContaining([homologDocId, proof.id]));
    expect(JSON.stringify(rel)).not.toMatch(/token-de-teste|<NFe/);
    const a = (await audits("production.release")).at(-1)!;
    expect(a.summary).toMatch(/^Produção liberada na Focus NFe: NF-e/);
    expect(a.summary).toMatch(/credencial aceita pela Focus NFe/);
  });

  it("liberada a NF-e: a produção pela Focus sai, o documento diz produção e a primeira nota fica registrada", async () => {
    const { ctx, branchId } = await useFocus("matriz", "producao");
    const before = posts("/v2/nfe?ref=");
    const d = await saveNfe(ctx, nfeInput(branchId), { idemKey: "focus-prod-liberado", transmit: true });
    expect(posts("/v2/nfe?ref=")).toBe(before + 1);
    expect(d.status).toBe("authorized");
    expect(d.environment).toBe("producao");
    const rel = await store.get("fiscal_production_releases", releaseId(refs.company.id, branchId, "nfe"));
    expect(rel?.firstProdStatus).toBe("authorized");
    expect(rel?.firstProdDocId).toBe(d.id);
    // nota de produção não vale como prova
    expect((await proofNotes(store, refs.company.id, refs.company, refs.branches.matriz, "nfe", "SP")).find((p) => p.id === d.id)).toBeUndefined();
  });

  it("os modelos são separados: a NFC-e da mesma filial continua recusada", async () => {
    const r = await focusProductionRefusal(store, { companyId: refs.company.id, branchId: refs.branches.matriz.id, model: "nfce", environment: "producao", cnpj: CNPJ.matriz });
    expect(r?.message).toMatch(/Focus NFe em produção ainda não liberado para esta filial \(NFC-e\)/);
  });

  it("a prova vale por filial e modelo, qualquer que seja o provedor: nota da Focus serve para a filial do SEFAZ direto", async () => {
    const doc = await proofDoc("shopping", "nfe");
    const proofs = await proofNotes(store, refs.company.id, refs.company, refs.branches.shopping, "nfe", "SP");
    expect(proofs.map((p) => p.id)).toContain(doc.id);
    // de outra filial não serve
    expect((await proofNotes(store, refs.company.id, refs.company, refs.branches.matriz, "nfe", "SP")).map((p) => p.id)).not.toContain(doc.id);
  });

  it("revogar: a produção pela Focus volta a ser recusada; cancelar nota já autorizada continua possível", async () => {
    const { ctx, branchId } = await useFocus("matriz", "producao");
    const d = await saveNfe(ctx, nfeInput(branchId), { idemKey: "focus-prod-antes-revogar", transmit: true });
    expect(d.status).toBe("authorized");
    await revokeProductionRelease(await platformCtx(), { branchId, model: "nfe", reason: "Teste de revogação" });
    const before = posts("/v2/nfe?ref=");
    const refused = await saveNfe(ctx, nfeInput(branchId), { idemKey: "focus-prod-revogado", transmit: true });
    expect(posts("/v2/nfe?ref=")).toBe(before);
    expect(refused.statusMessage).toMatch(/Focus NFe em produção ainda não liberado/);
    const cancelled = await cancelDocument(ctx, d.id, "Cancelamento de teste depois da revogação");
    expect(cancelled.status).toBe("cancelled");
    await useFocus("matriz", "homologacao");
  });

  it("a tela diz que a liberação vale para a Focus; a regra está registrada", () => {
    const page = read("src/app/(app)/administracao/liberacao-fiscal/page.tsx");
    expect(page).toContain("no SEFAZ direto e na Focus NFe");
    expect(page).toContain("credencial aceita pela Focus NFe");
    expect(read("docs/regras-assumidas.md")).toMatch(/trava de produção na Focus/i);
  });
});
