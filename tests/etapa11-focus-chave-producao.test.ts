import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import "@/domain/jobs-registry";
import { detId, listAll } from "@/lib/db";
import type { Store } from "@/lib/db/types";
import type { Ctx } from "@/lib/core/ctx";
import { saveFiscalConfig } from "@/domain/fiscal/service";
import { saveNfe, type NfeInput } from "@/domain/fiscal/nfe";
import { focusTokenRefFor } from "@/domain/fiscal/providers";
import { releaseConditions, releaseProduction } from "@/domain/fiscal/production-release";

/**
 * Etapa 11 — na liberação da produção pela Focus NFe, o sistema testa a chave de homologação E a de produção da filial.
 * Faltou ou foi recusada a de produção: a liberação não é concluída e a tela diz o motivo. O resultado fica gravado na
 * liberação. O teste é só a conferência da chave: nenhuma nota é emitida. A Focus é falsa (fetch interceptado).
 */

const ROOT = path.resolve(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");

let store: Store;
let refs: DemoRefs;
const CNPJ = "11222333000181";
const calls: Array<{ method: string; url: string; token: string }> = [];
let nextNumber = 500;

const HOM = "chave-homologacao-teste";
const PROD = "chave-producao-teste";
const RECUSADA = "chave-recusada-teste";

function key(n: number) {
  return `352612${CNPJ}55001${String(n).padStart(9, "0")}1123456789`.slice(0, 44);
}

beforeAll(async () => {
  store = freshStore();
  refs = await seedBase(store);
  await store.create("users", { name: "Paula Plataforma", email: "paula@plataforma.local", status: "active", isAdmin: true, companyIds: [], branchIds: [] }, "paula-plataforma");
  delete process.env.FOCUSNFE_BASE_URL; // endereços de verdade (interceptados): homologação e produção separados
  process.env.FOCUSNFE_TOKEN = HOM;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url: any, init?: any) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    const auth = String(init?.headers?.Authorization ?? "");
    const token = Buffer.from(auth.replace(/^Basic /, ""), "base64").toString().replace(/:$/, "");
    calls.push({ method, url: u, token });
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    // a Focus de verdade só aceita a chave do próprio ambiente
    const prodHost = u.startsWith("https://api.focusnfe.com.br");
    const accepted = token !== RECUSADA && (prodHost ? token === PROD : token === HOM);
    if (!accepted) return json({ codigo: "nao_autorizado", mensagem: "Token inválido" }, 401);
    if (method === "GET" && u.includes("/v2/nfe/teste-conexao")) return json({ codigo: "nao_encontrado", mensagem: "Nota fiscal não encontrada" }, 404);
    if (method === "POST" && /\/v2\/nfe\?ref=/.test(u)) {
      const n = nextNumber++;
      return json({ status: "autorizado", status_sefaz: "100", mensagem_sefaz: "Autorizado o uso da NF-e", chave_nfe: `NFe${key(n)}`, numero: String(n), serie: "1", protocolo: `13526000090${String(n).padStart(4, "0")}` });
    }
    return json({ codigo: "nao_encontrado" }, 404);
  });
});

afterAll(() => {
  vi.restoreAllMocks();
  delete process.env.FOCUSNFE_TOKEN;
  delete process.env.FOCUSNFE_TOKEN_PRODUCAO;
});

const nfeInput = (branchId: string): NfeInput => {
  const c = refs.customers.mercado;
  const sku = refs.skus["caneca-u"];
  return {
    branchId, origin: { type: "manual" }, nature: "Venda de mercadoria", purpose: "normal", operationType: "saida", presence: "1",
    recipient: { partyType: "customer", partyId: c.id, name: c.name, doc: c.doc, ie: c.ie, ieIndicator: "1", email: c.email, address: c.addresses[0] },
    items: [{ skuId: sku.id, qty: 2000, unitPrice: 5000, discount: 0 }], freight: 0, insurance: 0, other: 0, transport: { mode: "9" },
    payments: [{ kind: "pix", amount: 10000 }], referencedKeys: [], effects: { stock: false, financial: false },
  } as NfeInput;
};

async function platformCtx(): Promise<Ctx> {
  const ctx = await refs.ctxFor("admin", "matriz");
  return { ...ctx, user: { ...ctx.user, isAdmin: true, name: "Paula Plataforma" } };
}

const cfgId = () => detId("fiscalcfg", `${refs.company.id}|${refs.branches.matriz.id}`);
async function useFocus(environment: "homologacao" | "producao", extra: Record<string, any> = {}) {
  await store.update("fiscal_configs", cfgId(), { provider: "focusnfe", tokenRef: "FOCUSNFE_TOKEN", tokenRefProducao: "FOCUSNFE_TOKEN_PRODUCAO", environment, nfeEnabled: true, contingency: false, checkAvailability: false, ...extra });
}

async function proofDoc() {
  const n = nextNumber++;
  return store.create("fiscal_documents", {
    companyId: refs.company.id, branchId: refs.branches.matriz.id, model: "nfe", environment: "homologacao", sentEnvironment: "homologacao", provider: "focusnfe", ref: `prova-e11-${n}`,
    series: "1", number: n, accessKey: key(n), status: "authorized", protocol: "135260000099999", authorizedAt: "2026-12-18T12:00:00.000Z", isSimulated: false, total: 1000,
  });
}

const audits = async (action: string) => (await listAll(store, "audit_logs")).filter((a) => a.action === action);
const emitted = () => calls.filter((c) => c.method !== "GET").length;

describe("qual chave vale em cada ambiente", () => {
  it("sem a variável da chave de produção, nada muda: a de sempre vale nos dois ambientes", () => {
    expect(focusTokenRefFor({ tokenRef: "FOCUSNFE_TOKEN", environment: "producao" }, "producao")).toBe("FOCUSNFE_TOKEN");
    expect(focusTokenRefFor({ tokenRef: "FOCUSNFE_TOKEN", environment: "homologacao" }, "homologacao")).toBe("FOCUSNFE_TOKEN");
    expect(focusTokenRefFor({ environment: "homologacao" }, "producao")).toBe("FOCUSNFE_TOKEN");
    expect(focusTokenRefFor({ tokenRef: "FOCUSNFE_TOKEN", tokenRefProducao: "", environment: "producao" }, "producao")).toBe("FOCUSNFE_TOKEN");
  });

  it("com a variável da chave de produção: produção usa ela; homologação continua com a de sempre", () => {
    const cfg = { tokenRef: "FOCUSNFE_TOKEN", tokenRefProducao: "FOCUSNFE_TOKEN_PRODUCAO", environment: "producao" };
    expect(focusTokenRefFor(cfg, "producao")).toBe("FOCUSNFE_TOKEN_PRODUCAO");
    expect(focusTokenRefFor(cfg, "homologacao")).toBe("FOCUSNFE_TOKEN");
    expect(focusTokenRefFor({ ...cfg, tokenRef: "" }, "producao")).toBeNull(); // vínculo removido
  });

  it("a configuração aceita só o NOME da variável, com a mesma regra da variável de sempre", async () => {
    const ctx = await refs.ctxFor("admin", "matriz");
    await useFocus("homologacao");
    const saved = await saveFiscalConfig(ctx, refs.branches.matriz.id, { tokenRefProducao: "FOCUSNFE_TOKEN_PRODUCAO_2" });
    expect(saved.tokenRefProducao).toBe("FOCUSNFE_TOKEN_PRODUCAO_2");
    expect(saved.connectionStatus).toBe("configured_untested");
    await expect(saveFiscalConfig(ctx, refs.branches.matriz.id, { tokenRefProducao: "DATABASE_URL" })).rejects.toThrow();
    await useFocus("homologacao");
  });
});

describe("liberação pela Focus testa a chave de produção", () => {
  it("chave de produção faltando: a tela já mostra o motivo e a liberação não é concluída", async () => {
    await useFocus("homologacao");
    await proofDoc();
    delete process.env.FOCUSNFE_TOKEN_PRODUCAO;
    const ctx = await platformCtx();
    const screen = await releaseConditions(ctx, refs.branches.matriz.id, "nfe");
    const cond = screen.conditions.find((c) => c.key === "focus_key_producao")!;
    expect(cond).toMatchObject({ ok: false });
    expect(cond.pending).toBeFalsy();
    expect(cond.text).toMatch(/Falta a chave de produção da Focus NFe: a variável FOCUSNFE_TOKEN_PRODUCAO não está definida no servidor/);
    const before = emitted();
    const e = await releaseProduction(ctx, { branchId: refs.branches.matriz.id, model: "nfe" }).catch((x) => x);
    expect(e.message).toMatch(/Não liberado/);
    expect(e.message).toMatch(/Falta a chave de produção da Focus NFe/);
    expect(emitted()).toBe(before); // nenhuma nota emitida
    expect((await audits("production.release_refused")).at(-1)!.summary).toMatch(/chave de produção/);
  });

  it("chave de produção recusada pela Focus: não libera e diz o motivo", async () => {
    process.env.FOCUSNFE_TOKEN_PRODUCAO = RECUSADA;
    const before = emitted();
    const e = await releaseProduction(await platformCtx(), { branchId: refs.branches.matriz.id, model: "nfe" }).catch((x) => x);
    expect(e.message).toMatch(/Chave de produção recusada pela Focus NFe/);
    expect(e.message).not.toContain(RECUSADA);
    expect(emitted()).toBe(before);
  });

  it("chave de homologação no lugar da de produção (mesma variável): a produção da Focus recusa e não libera", async () => {
    await useFocus("homologacao", { tokenRefProducao: null });
    const e = await releaseProduction(await platformCtx(), { branchId: refs.branches.matriz.id, model: "nfe" }).catch((x) => x);
    expect(e.message).toMatch(/Chave de produção recusada pela Focus NFe/);
    await useFocus("homologacao");
  });

  it("as duas chaves aceitas: libera e grava o resultado dos testes (sem a chave); nenhuma nota emitida", async () => {
    process.env.FOCUSNFE_TOKEN_PRODUCAO = PROD;
    const before = emitted();
    const start = calls.length;
    const rel = await releaseProduction(await platformCtx(), { branchId: refs.branches.matriz.id, model: "nfe" });
    expect(emitted()).toBe(before);
    const tested = calls.slice(start).filter((c) => c.url.includes("/v2/nfe/teste-conexao"));
    expect(tested.some((c) => c.url.startsWith("https://api.focusnfe.com.br") && c.token === PROD)).toBe(true);
    expect(tested.some((c) => c.url.startsWith("https://homologacao.focusnfe.com.br") && c.token === HOM)).toBe(true);
    expect(rel.status).toBe("released");
    expect(rel.focusKeyTests).toHaveLength(2);
    expect(rel.focusKeyTests.map((t: any) => [t.environment, t.ok])).toEqual([["homologacao", true], ["producao", true]]);
    expect(rel.focusKeyTests.every((t: any) => typeof t.at === "string" && t.httpStatus === 404)).toBe(true);
    expect(JSON.stringify(rel)).not.toMatch(new RegExp(`${HOM}|${PROD}`));
    const a = (await audits("production.release")).at(-1)!;
    expect(a.summary).toMatch(/chaves de homologação e de produção aceitas/);
    expect(JSON.stringify(a)).not.toMatch(new RegExp(`${HOM}|${PROD}`));
  });

  it("liberada: a NF-e de produção sai com a chave de produção, no endereço de produção", async () => {
    await useFocus("producao");
    const ctx = await refs.ctxFor("admin", "matriz");
    const d = await saveNfe(ctx, nfeInput(refs.branches.matriz.id), { idemKey: "e11-prod-1", transmit: true });
    expect(d.status).toBe("authorized");
    const post = calls.filter((c) => c.method === "POST").at(-1)!;
    expect(post.url.startsWith("https://api.focusnfe.com.br/v2/nfe?ref=")).toBe(true);
    expect(post.token).toBe(PROD);
    await useFocus("homologacao");
  });

  it("SEFAZ direto não ganha teste de chave da Focus (nada muda lá)", async () => {
    const shopping = refs.branches.shopping.id;
    const ctx = await refs.ctxFor("admin", "shopping");
    const c = await releaseConditions({ ...ctx, user: { ...ctx.user, isAdmin: true } }, shopping, "nfe");
    expect(c.conditions.some((x) => x.key.startsWith("focus_key"))).toBe(false);
  });

  it("telas: campo da chave de produção na configuração e resultado na liberação; regra registrada", () => {
    expect(read("src/app/(app)/fiscal/configuracoes/page.tsx")).toContain('name="tokenRefProducao"');
    expect(read("src/app/(app)/fiscal/actions.ts")).toContain("tokenRefProducao");
    expect(read("src/app/(app)/administracao/liberacao-fiscal/page.tsx")).toContain("Chaves da Focus NFe testadas na liberação");
    expect(read("docs/regras-assumidas.md")).toMatch(/Liberação pela Focus testa a chave de produção/);
  });
});
