import { listAll } from "@/lib/db";
import type { Doc } from "@/lib/db/types";
import { assert, BusinessError } from "@/lib/core/errors";
import { requireAction, requirePerm, type Ctx } from "@/lib/core/ctx";
import { audit, diff } from "@/lib/core/audit";
import { onlyDigits } from "@/lib/core/text";

/**
 * Cadastro de transportadoras (01.10): a transportadora continua sendo um fornecedor marcado como transportador (é o
 * que a NF-e já usa no passo Transporte), agora com tela própria — lista, RNTRC e veículos (placa, UF e tipo).
 * Só com `feature.cadastroTransportadoras` ligado. A NF-e e o MDF-e continuam lendo os mesmos campos de antes.
 */

export const VEHICLE_KINDS = [
  { value: "truck", label: "Caminhão" },
  { value: "toco", label: "Caminhão toco" },
  { value: "carreta", label: "Carreta / semirreboque" },
  { value: "van", label: "Van / utilitário" },
  { value: "moto", label: "Moto" },
  { value: "outro", label: "Outro" },
] as const;

const UFS = ["AC", "AL", "AM", "AP", "BA", "CE", "DF", "ES", "GO", "MA", "MG", "MS", "MT", "PA", "PB", "PE", "PI", "PR", "RJ", "RN", "RO", "RR", "RS", "SC", "SE", "SP", "TO"];

export interface CarrierVehicle {
  plate: string;
  uf: string;
  kind: string;
}

export interface CarrierInput {
  isCarrier: boolean;
  rntrc?: string | null;
  vehicles?: CarrierVehicle[];
}

/** Placa no padrão antigo (ABC1234) ou Mercosul (ABC1D23). */
export function normalizePlate(p: string): string {
  const v = String(p ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  assert(/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(v), `Placa inválida: ${p || "(vazia)"}.`);
  return v;
}

export function isCarrierDoc(s: Doc): boolean {
  return Boolean(s.isCarrier) || /transportad/i.test(String(s.category ?? ""));
}

export async function listCarriers(ctx: Ctx, includeOthers = false): Promise<{ carriers: Doc[]; others: Doc[] }> {
  requirePerm(ctx, "suppliers", "view");
  const all = await listAll(ctx.store, "suppliers", { filters: [["eq", "companyId", ctx.companyId]] });
  const sorted = all.sort((a, b) => String(a.tradeName || a.name).localeCompare(String(b.tradeName || b.name), "pt-BR"));
  return { carriers: sorted.filter(isCarrierDoc), others: includeOthers ? sorted.filter((s) => !isCarrierDoc(s) && s.status !== "inactive") : [] };
}

export async function saveCarrier(ctx: Ctx, supplierId: string, input: CarrierInput) {
  requirePerm(ctx, "suppliers", "edit");
  requireAction(ctx, "carriers.manage");
  const s = await ctx.store.get("suppliers", supplierId);
  if (!s || s.companyId !== ctx.companyId) throw new BusinessError("Fornecedor não encontrado.", "not_found");
  const rntrc = onlyDigits(input.rntrc ?? "") || null;
  assert(!rntrc || rntrc.length === 8 || rntrc.length === 9, "RNTRC deve ter 8 ou 9 dígitos.");
  const seen = new Set<string>();
  const vehicles: CarrierVehicle[] = [];
  for (const v of input.vehicles ?? []) {
    if (!v?.plate) continue;
    const plate = normalizePlate(v.plate);
    assert(!seen.has(plate), `Placa repetida: ${plate}.`);
    seen.add(plate);
    const uf = String(v.uf ?? "").toUpperCase();
    assert(UFS.includes(uf), `UF inválida para a placa ${plate}.`);
    vehicles.push({ plate, uf, kind: VEHICLE_KINDS.some((k) => k.value === v.kind) ? v.kind : "outro" });
  }
  assert(vehicles.length <= 50, "No máximo 50 veículos por transportadora.");
  const next = { isCarrier: Boolean(input.isCarrier), rntrc, carrierVehicles: vehicles };
  const d = diff(s, next);
  if (!Object.keys(d.after).length) return s;
  const updated = await ctx.store.update("suppliers", supplierId, next);
  await audit(ctx, {
    module: "suppliers", action: s.isCarrier && !next.isCarrier ? "carrier.unmark" : s.isCarrier ? "carrier.update" : "carrier.mark", entityType: "supplier", entityId: supplierId,
    summary: `Transportadora ${s.tradeName || s.name}: ${next.isCarrier ? `RNTRC ${rntrc ?? "—"}, ${vehicles.length} veículo(s)` : "desmarcada"}`, before: d.before, after: d.after,
  });
  return updated;
}
