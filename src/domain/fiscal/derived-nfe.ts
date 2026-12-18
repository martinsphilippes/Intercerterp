import { listAll } from "@/lib/db";
import type { Doc } from "@/lib/db/types";
import { BusinessError, assert } from "@/lib/core/errors";
import { requireAction, requireBranch, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { docToInput, saveNfe, type NfeInput } from "./nfe";

/**
 * NF-e complementar (04.15, finalidade 2) e de ajuste (04.16, finalidade 3) a partir de uma NF-e AUTORIZADA.
 *
 * Aditivo e atrás do recurso `notasDerivadas` (desligado por padrão): só CRIA UM RASCUNHO avulso pelo mesmo caminho
 * do assistente (saveNfe) — chave da nota de origem já referenciada, sem pagamento e sem efeitos de estoque ou
 * financeiro. A emissão continua a mesma de hoje (revisar no assistente e transmitir); nada da NF-e de origem muda.
 */
export type DerivedKind = "complementar" | "ajuste";

export const DERIVED_LABEL: Record<DerivedKind, string> = { complementar: "NF-e complementar", ajuste: "NF-e de ajuste" };

const OPEN = ["draft", "pending", "rejected"];

/** Referência determinística: `nfe-<tipo>-<origem>-<n>` (duplo clique devolve o mesmo rascunho aberto). */
const refPrefix = (kind: DerivedKind, sourceId: string) => `nfe-${kind}-${sourceId}-`;

async function loadSource(ctx: Ctx, sourceId: string): Promise<Doc> {
  const branchId = requireBranch(ctx);
  const src = await ctx.store.get("fiscal_documents", sourceId);
  assert(src && src.companyId === ctx.companyId && src.model === "nfe", "NF-e de origem não encontrada.");
  assert(src!.branchId === branchId, "A NF-e de origem é de outra filial: selecione a filial dela no topo da tela.", "branch_mismatch");
  assert(src!.status === "authorized" && src!.accessKey, "Só é possível complementar ou ajustar uma NF-e autorizada (com chave de acesso).");
  return src!;
}

/** NF-e derivadas já criadas a partir da nota de origem (qualquer situação). */
export async function derivedOf(ctx: Ctx, sourceId: string): Promise<Doc[]> {
  const docs = await listAll(ctx.store, "fiscal_documents", { filters: [["eq", "companyId", ctx.companyId], ["eq", "model", "nfe"], ["eq", "originType", "manual"]] });
  return docs.filter((d) => String(d.ref ?? "").startsWith(refPrefix("complementar", sourceId)) || String(d.ref ?? "").startsWith(refPrefix("ajuste", sourceId)));
}

/** Entrada do assistente para a nota derivada (sem gravar). */
export function derivedInput(src: Doc, kind: DerivedKind): NfeInput {
  const base = docToInput(src);
  const what = kind === "complementar" ? "Complementar" : "Ajuste";
  const nature = `${what} - ${src.nature ?? "NF-e"}`.slice(0, 60);
  const note = `${DERIVED_LABEL[kind]} da NF-e nº ${src.number ?? "—"} série ${src.series ?? "—"}, chave ${src.accessKey}.`;
  return {
    ...base,
    origin: { type: "manual", id: null },
    nature,
    purpose: kind,
    payments: [],
    referencedKeys: [String(src.accessKey)],
    additionalInfo: note,
    effects: { stock: false, financial: false },
  };
}

/** Cria (ou devolve o aberto) o rascunho da NF-e complementar/de ajuste. Não transmite. */
export async function createDerivedNfeDraft(ctx: Ctx, sourceId: string, kind: DerivedKind): Promise<Doc> {
  requireAction(ctx, "fiscal.derived_nfe");
  if (kind !== "complementar" && kind !== "ajuste") throw new BusinessError("Tipo de nota inválido.");
  const src = await loadSource(ctx, sourceId);
  const prior = (await derivedOf(ctx, src.id)).filter((d) => String(d.ref).startsWith(refPrefix(kind, src.id)));
  const open = prior.find((d) => OPEN.includes(d.status));
  if (open) return open;
  const idemKey = `${kind}-${src.id}-${prior.length + 1}`;
  const doc = await saveNfe(ctx, derivedInput(src, kind), { idemKey, transmit: false });
  await audit(ctx, {
    module: "fiscal",
    action: kind === "complementar" ? "nfe.complementary_create" : "nfe.adjustment_create",
    entityType: "fiscal_document",
    entityId: doc.id,
    summary: `${DERIVED_LABEL[kind]} criada como rascunho a partir da NF-e nº ${src.number ?? "—"} (chave referenciada)`,
    branchId: doc.branchId,
    related: [`fiscal_document:${src.id}`],
  });
  return doc;
}
