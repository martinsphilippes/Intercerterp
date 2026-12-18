"use server";

import { runAction } from "@/lib/server/action";
import { requireFeature } from "@/lib/server/features";
import { createDerivedNfeDraft, type DerivedKind } from "@/domain/fiscal/derived-nfe";

/** 04.15/04.16 — cria o rascunho da NF-e complementar ou de ajuste e abre o assistente. */
export async function createDerivedAction(sourceId: string, kind: DerivedKind, _fd?: FormData) {
  return runAction({ entitlement: "tec.fiscal", action: "createDerivedAction", module: "fiscal", op: "create", requireBranch: true, revalidate: ["/fiscal/nfe"] }, async (s) => {
    await requireFeature(s, "notasDerivadas");
    const doc = await createDerivedNfeDraft(s.ctx, sourceId, kind);
    return { ok: true as const, message: "Rascunho criado: ajuste os valores e transmita.", redirect: `/fiscal/nfe/nova?rascunho=${doc.id}` };
  });
}
