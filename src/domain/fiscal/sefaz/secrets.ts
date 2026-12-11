import { detId, isConflict } from "@/lib/db";
import type { Store } from "@/lib/db/types";
import { audit } from "@/lib/core/audit";
import { assert } from "@/lib/core/errors";
import { requireAction, type Ctx } from "@/lib/core/ctx";
import { nowIso } from "@/lib/dates";
import { openSecret, sealSecret, secretKeySource } from "@/lib/auth/secret-box";

/**
 * Cofre fiscal por empresa/filial (decisão do titular, 11/12/2026): a senha do certificado A1 e o CSC da NFC-e de
 * cada cliente ficam cifrados no banco (AES-256-GCM, chave mestra `AUTH_ENCRYPTION_KEY` na Vercel), em vez de uma
 * variável de ambiente por cliente. O valor nunca volta à tela, nunca vai para log nem para a auditoria; a tela só
 * sabe se está definido e quando foi gravado.
 *
 * O modo anterior (NOME de variável de ambiente) continua valendo: o cofre tem precedência quando os dois existem.
 */

export type FiscalSecretKind = "cert_password" | "csc";

export const FISCAL_SECRET_LABEL: Record<FiscalSecretKind, string> = { cert_password: "Senha do certificado A1", csc: "CSC da NFC-e" };

const scopeKey = (companyId: string, branchId: string | null) => `${companyId}|${branchId ?? "*"}`;
const secretId = (companyId: string, branchId: string | null, kind: FiscalSecretKind) => detId("fiscalsecret", `${scopeKey(companyId, branchId)}|${kind}`);

export async function saveFiscalSecret(ctx: Ctx, branchId: string | null, kind: FiscalSecretKind, value: string) {
  requireAction(ctx, "fiscal.configure");
  const v = String(value ?? "");
  assert(v.length > 0 && v.length <= 200, `${FISCAL_SECRET_LABEL[kind]}: informe o valor.`);
  if (branchId) {
    const b = await ctx.store.get("branches", branchId);
    assert(b && b.companyId === ctx.companyId, "Filial não encontrada nesta empresa.");
  }
  assert(secretKeySource() !== "missing", "Chave de cifra não configurada: defina AUTH_ENCRYPTION_KEY nas variáveis do servidor e publique de novo.");
  const id = secretId(ctx.companyId, branchId, kind);
  const data = { companyId: ctx.companyId, branchId, scopeKey: scopeKey(ctx.companyId, branchId), kind, sealed: sealSecret(v), updatedBy: ctx.user.id, sealedAt: nowIso() };
  const before = await ctx.store.get("fiscal_secrets", id);
  if (before) await ctx.store.update("fiscal_secrets", id, data);
  else {
    try {
      await ctx.store.create("fiscal_secrets", { ...data, createdBy: ctx.user.id }, id);
    } catch (e) {
      if (!isConflict(e)) throw e;
      await ctx.store.update("fiscal_secrets", id, data);
    }
  }
  // auditoria sem o valor nem o texto cifrado
  await audit(ctx, { module: "fiscal", action: "secret.save", entityType: "fiscal_secret", entityId: id, summary: `${FISCAL_SECRET_LABEL[kind]} ${before ? "substituída" : "gravada"} no cofre fiscal (cifrada)`, after: { kind, scope: branchId ? "filial" : "empresa" }, branchId });
}

export async function removeFiscalSecret(ctx: Ctx, branchId: string | null, kind: FiscalSecretKind) {
  requireAction(ctx, "fiscal.configure");
  const id = secretId(ctx.companyId, branchId, kind);
  const before = await ctx.store.get("fiscal_secrets", id);
  if (!before || before.companyId !== ctx.companyId) return false;
  await ctx.store.delete("fiscal_secrets", id);
  await audit(ctx, { module: "fiscal", action: "secret.remove", entityType: "fiscal_secret", entityId: id, summary: `${FISCAL_SECRET_LABEL[kind]} removida do cofre fiscal`, after: { kind }, branchId });
  return true;
}

/** Estado para a tela (nunca o valor): na filial, na empresa ou ausente. */
export async function fiscalSecretStatus(store: Store, companyId: string, branchId: string | null, kind: FiscalSecretKind): Promise<{ defined: boolean; scope: "branch" | "company" | null; sealedAt: string | null; readable: boolean }> {
  for (const [scope, b] of [["branch", branchId], ["company", null]] as const) {
    if (scope === "branch" && !b) continue;
    const d = await store.get("fiscal_secrets", secretId(companyId, b, kind));
    if (d && d.companyId === companyId) return { defined: true, scope, sealedAt: d.sealedAt ?? null, readable: openSecret(d.sealed) != null };
  }
  return { defined: false, scope: null, sealedAt: null, readable: false };
}

/** Valor em claro para uso no servidor (assinatura/TLS). Filial primeiro, depois empresa. Null se ausente ou ilegível. */
export async function resolveFiscalSecret(store: Store, companyId: string, branchId: string | null, kind: FiscalSecretKind): Promise<string | null> {
  for (const b of branchId ? [branchId, null] : [null]) {
    const d = await store.get("fiscal_secrets", secretId(companyId, b, kind));
    if (d && d.companyId === companyId) {
      const v = openSecret(d.sealed);
      if (v != null) return v;
    }
  }
  return null;
}
