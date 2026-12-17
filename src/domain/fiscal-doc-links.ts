import crypto from "node:crypto";
import { listAll, newId, sha256 } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { assert } from "@/lib/core/errors";
import { requirePerm, systemCtx, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { isFeatureOn } from "@/lib/core/settings";
import { nowIso } from "@/lib/dates";

/**
 * Envio de documentos fiscais ao cliente (13.09): link com prazo (30 dias) para ver o DANFE/DANFCE e baixar o XML da
 * nota autorizada. O token (128 bits) só existe na mensagem enviada; o banco guarda apenas o hash SHA-256. Pode ser
 * revogado a qualquer momento. Criação, revogação e cada abertura ficam na auditoria (sem o token e sem o XML).
 * Só funciona com `feature.envioDocumentos` ligado; desligar o recurso derruba todos os links da empresa.
 */

export const DOC_LINK_DAYS = 30;
const TOKEN_RE = /^[0-9a-f]{32}$/;

export const docLinkHash = (token: string) => sha256(`fiscal-doc-link:${token}`);

/** Situação do link (puro). */
export function docLinkState(link: { revokedAt?: string | null; expiresAt: string }, now = new Date()): "active" | "revoked" | "expired" {
  if (link.revokedAt) return "revoked";
  return new Date(link.expiresAt).getTime() <= now.getTime() ? "expired" : "active";
}

async function saleFiscalDoc(store: Store, sale: Doc): Promise<Doc | null> {
  if (sale.fiscalDocumentId) return store.get("fiscal_documents", sale.fiscalDocumentId);
  return (await listAll(store, "fiscal_documents", { filters: [["eq", "originType", "sale"], ["eq", "originId", sale.id]] }))[0] ?? null;
}

/** Cria um link novo para a nota autorizada da venda. Devolve o token uma única vez (para a mensagem). */
export async function createDocLink(ctx: Ctx, saleId: string): Promise<{ token: string; expiresAt: string; linkId: string; docLabel: string }> {
  requirePerm(ctx, "sales", "view");
  assert(await isFeatureOn(ctx.store, ctx.companyId, ctx.branchId, "envioDocumentos", false), "O envio de documentos fiscais está desligado em Administração › Parâmetros › Recursos.");
  const sale = await ctx.store.getOrThrow("sales", saleId);
  assert(sale.companyId === ctx.companyId, "Venda de outra empresa.");
  const doc = await saleFiscalDoc(ctx.store, sale);
  assert(doc && doc.status === "authorized", "A venda não tem nota fiscal autorizada para enviar.");
  const token = crypto.randomBytes(16).toString("hex");
  const expiresAt = new Date(Date.now() + DOC_LINK_DAYS * 86_400_000).toISOString();
  const docLabel = `${String(doc.model ?? "nfce").toUpperCase()} nº ${doc.number ?? doc.ref}`;
  const link = await ctx.store.create("fiscal_doc_links", { companyId: ctx.companyId, branchId: sale.branchId ?? null, createdBy: ctx.user.id, fiscalDocumentId: doc.id, saleId: sale.id, tokenHash: docLinkHash(token), expiresAt, revokedAt: null, revokedBy: null, views: 0, lastViewAt: null }, newId());
  await audit(ctx, { module: "fiscal", action: "doc_link.create", entityType: "fiscal_document", entityId: doc.id, summary: `Link da ${docLabel} criado para o cliente (venda nº ${sale.number}, vale até ${expiresAt.slice(0, 10).split("-").reverse().join("/")})`, after: { linkId: link.id, expiresAt } });
  return { token, expiresAt, linkId: link.id, docLabel };
}

export async function revokeDocLink(ctx: Ctx, linkId: string) {
  requirePerm(ctx, "sales", "view");
  const link = await ctx.store.getOrThrow("fiscal_doc_links", linkId);
  assert(link.companyId === ctx.companyId, "Link de outra empresa.");
  if (link.revokedAt) return link;
  const after = await ctx.store.update("fiscal_doc_links", linkId, { revokedAt: nowIso(), revokedBy: ctx.user.id });
  await audit(ctx, { module: "fiscal", action: "doc_link.revoke", entityType: "fiscal_document", entityId: link.fiscalDocumentId, summary: `Link do documento fiscal revogado (aberto ${link.views ?? 0} vez(es))`, before: { revokedAt: null }, after: { linkId, revokedAt: after.revokedAt } });
  return after;
}

export async function listDocLinks(ctx: Ctx, saleId: string) {
  requirePerm(ctx, "sales", "view");
  const rows = await listAll(ctx.store, "fiscal_doc_links", { filters: [["eq", "companyId", ctx.companyId], ["eq", "saleId", saleId]] });
  return rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

/**
 * Abertura pública do link: devolve a nota e o necessário para o documento auxiliar, ou null (token inválido,
 * revogado, vencido, recurso desligado ou nota não mais autorizada). `count` registra a abertura e audita.
 */
export async function openDocLink(store: Store, token: string, opts: { count?: boolean; what?: "view" | "xml" } = {}) {
  if (!TOKEN_RE.test(String(token ?? ""))) return null;
  const link = (await listAll(store, "fiscal_doc_links", { filters: [["eq", "tokenHash", docLinkHash(token)]] }, 2))[0];
  if (!link || docLinkState(link) !== "active") return null;
  if (!(await isFeatureOn(store, link.companyId, link.branchId ?? null, "envioDocumentos", false))) return null;
  const doc = await store.get("fiscal_documents", link.fiscalDocumentId);
  if (!doc || doc.companyId !== link.companyId || doc.status !== "authorized") return null;
  if (opts.count) {
    const at = nowIso();
    await store.update("fiscal_doc_links", link.id, { views: (link.views ?? 0) + 1, lastViewAt: at });
    const ctx = systemCtx(store, link.companyId, link.branchId ?? null);
    await audit(ctx, { module: "fiscal", action: opts.what === "xml" ? "doc_link.xml" : "doc_link.view", entityType: "fiscal_document", entityId: doc.id, summary: opts.what === "xml" ? "XML da nota baixado pelo link do cliente" : "Nota aberta pelo link do cliente" });
  }
  const company = await store.get("companies", doc.companyId);
  const branch = doc.branchId ? await store.get("branches", doc.branchId) : null;
  return { link, doc, company, branch };
}
