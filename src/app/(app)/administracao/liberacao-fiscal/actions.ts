"use server";

import { runAction, fstr } from "@/lib/server/action";
import { releaseProduction, revokeProductionRelease } from "@/domain/fiscal/production-release";

/** Liberação da produção fiscal (etapa 9, item 2.3) — só o administrador da plataforma; a regra fica no domínio. */
const BASE = "/administracao/liberacao-fiscal";
const REVALIDATE = [BASE, "/fiscal/configuracoes"];

export async function releaseProductionAction(fd: FormData) {
  return runAction({ entitlement: "plataforma.administracao", action: "releaseProductionAction", module: "admin", op: "edit", revalidate: REVALIDATE }, async (s) => {
    const doc = await releaseProduction(s.ctx, { branchId: fstr(fd, "branchId"), model: fstr(fd, "model"), accountantName: fstr(fd, "accountantName"), accountantOkDate: fstr(fd, "accountantOkDate"), note: fstr(fd, "note") });
    return { ok: true as const, message: `Produção liberada (${doc.model === "nfce" ? "NFC-e" : "NF-e"}, UF ${doc.uf}). A filial já pode trocar o ambiente para produção.` };
  });
}

export async function revokeProductionAction(fd: FormData) {
  return runAction({ entitlement: "plataforma.administracao", action: "revokeProductionAction", module: "admin", op: "edit", revalidate: REVALIDATE }, async (s) => {
    await revokeProductionRelease(s.ctx, { branchId: fstr(fd, "branchId"), model: fstr(fd, "model"), reason: fstr(fd, "reason") });
    return { ok: true as const, message: "Liberação revogada. A emissão em produção volta a ser recusada nesta filial." };
  });
}
