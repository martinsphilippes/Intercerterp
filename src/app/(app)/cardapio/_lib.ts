import "server-only";
import { notFound, redirect } from "next/navigation";
import type { Doc } from "@/lib/db/types";
import { startOfLocalDay } from "@/lib/dates";
import { canDo } from "@/lib/permissions";
import { requireFeaturePage } from "@/lib/server/features";
import { requireSession, type SessionInfo } from "@/lib/server/session";

/**
 * Sessão das telas do Food: recurso `cardapioFood` ligado, empresa de varejo e a operação pedida. "Montar cardápio"
 * também exige ver Produtos (mostra preço); "Pausar item" não exige, para a cozinha não ver preço.
 */
export async function foodPage(action: "food.menu" | "food.pause"): Promise<SessionInfo> {
  const s = await requireSession(action === "food.menu" ? "products" : undefined);
  await requireFeaturePage(s, "cardapioFood");
  if ((s.company.kind ?? "retail") !== "retail") notFound();
  if (!canDo(s.user, action)) redirect("/sem-permissao");
  return s;
}

/** Filial da tela: a do endereço (?filial=), se o usuário tem acesso; senão a da sessão; senão a primeira. */
export function branchOf(s: SessionInfo, wanted?: string): Doc {
  const b = s.branches.find((x) => x.id === wanted) ?? s.branch ?? s.branches[0];
  if (!b) redirect("/selecionar-unidade");
  return b as Doc;
}

/** "2026-12-25T20:00" no fuso da filial → instante (inválido ou vazio: agora). */
export function whenOf(raw: string | undefined, tz: string): Date {
  const m = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/.exec(raw ?? "");
  if (!m || Number.isNaN(Date.parse(m[1]))) return new Date();
  return new Date(new Date(startOfLocalDay(m[1], tz)).getTime() + (Number(m[2]) * 60 + Number(m[3])) * 60_000);
}
