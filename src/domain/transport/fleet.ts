import { detId, isConflict, listAll } from "@/lib/db";
import type { Doc } from "@/lib/db/types";
import { audit } from "@/lib/core/audit";
import { assert, BusinessError } from "@/lib/core/errors";
import { requireAction, requirePerm, type Ctx } from "@/lib/core/ctx";
import { isValidCpf, onlyDigits } from "@/lib/core/text";
import { nowIso } from "@/lib/dates";
import { UF_CODE } from "@/domain/fiscal/sefaz/uf";
import { isValidPlate, normalizePlate } from "./mdfe-xml";

/**
 * Cadastros mínimos do transporte (40.01 veículos e 40.02 motoristas), usados pelo MDF-e (04.05).
 * Ficam na empresa (valem para todas as filiais). O CPF do motorista é dado pessoal: vai no XML do MDF-e (exigência
 * do leiaute), mas nunca na auditoria nem em log — lá aparece mascarado.
 */

export const TP_ROD_LABEL: Record<string, string> = { "01": "Truck", "02": "Toco", "03": "Cavalo mecânico", "04": "VAN", "05": "Utilitário", "06": "Outros" };
export const TP_CAR_LABEL: Record<string, string> = { "00": "Não aplicável", "01": "Aberta", "02": "Fechada / baú", "03": "Granelera", "04": "Porta contêiner", "05": "Sider" };

export const maskCpf = (cpf: string) => {
  const d = onlyDigits(cpf);
  return d.length === 11 ? `***.${d.slice(3, 6)}.***-**` : "***";
};

export interface VehicleInput {
  kind: "traction" | "trailer";
  plate: string;
  internalCode?: string;
  renavam?: string;
  tareKg: number;
  capacityKg?: number | null;
  capacityM3?: number | null;
  bodyType?: string | null;
  cargoBody: string;
  uf: string;
  notes?: string;
}

function cleanVehicle(i: VehicleInput) {
  const plate = normalizePlate(i.plate);
  assert(isValidPlate(plate), "Placa inválida: use o formato ABC1234 ou ABC1D23.");
  assert(i.kind === "traction" || i.kind === "trailer", "Informe se é veículo de tração ou reboque.");
  const int = (v: unknown, label: string, max: number, required: boolean) => {
    if ((v == null || v === "") && !required) return null;
    const n = Number(v);
    assert(Number.isInteger(n) && n >= 0 && n <= max, `${label}: número inteiro de 0 a ${max}.`);
    return n;
  };
  const renavam = onlyDigits(i.renavam ?? "");
  assert(!renavam || /^\d{9,11}$/.test(renavam), "RENAVAM deve ter de 9 a 11 dígitos.");
  assert(Boolean(UF_CODE[i.uf]), "UF de licenciamento inválida.");
  assert(Boolean(TP_CAR_LABEL[i.cargoBody]), "Tipo de carroceria inválido.");
  if (i.kind === "traction") assert(Boolean(TP_ROD_LABEL[i.bodyType ?? ""]), "Tipo de rodado inválido.");
  return {
    kind: i.kind,
    plate,
    internalCode: String(i.internalCode ?? "").trim().slice(0, 10) || null,
    renavam: renavam || null,
    tareKg: int(i.tareKg, "Tara (kg)", 999999, true)!,
    capacityKg: int(i.capacityKg, "Capacidade (kg)", 999999, i.kind === "trailer"),
    capacityM3: int(i.capacityM3, "Capacidade (m³)", 999, false),
    bodyType: i.kind === "traction" ? i.bodyType! : null,
    cargoBody: i.cargoBody,
    uf: i.uf,
    notes: String(i.notes ?? "").trim().slice(0, 300) || null,
  };
}

const vehicleId = (companyId: string, plate: string) => detId("tvehicle", `${companyId}|${plate}`);

export async function saveVehicle(ctx: Ctx, id: string | null, input: VehicleInput): Promise<Doc> {
  requirePerm(ctx, "fiscal", id ? "edit" : "create");
  requireAction(ctx, "transport.manage");
  const data = cleanVehicle(input);
  if (id) {
    const before = await ctx.store.get("transport_vehicles", id);
    assert(before && before.companyId === ctx.companyId, "Veículo não encontrado.");
    assert(before.plate === data.plate, "A placa não pode ser alterada: cadastre outro veículo e desative este.");
    const after = await ctx.store.update("transport_vehicles", id, data);
    await audit(ctx, { module: "fiscal", action: "transport.vehicle.update", entityType: "transport_vehicle", entityId: id, summary: `Veículo ${data.plate} alterado`, before: pickVehicle(before), after: pickVehicle(after) });
    return after;
  }
  const newId = vehicleId(ctx.companyId, data.plate);
  try {
    const doc = await ctx.store.create("transport_vehicles", { companyId: ctx.companyId, branchId: null, ...data, active: true, createdBy: ctx.user.id }, newId);
    await audit(ctx, { module: "fiscal", action: "transport.vehicle.create", entityType: "transport_vehicle", entityId: newId, summary: `Veículo ${data.plate} cadastrado`, after: pickVehicle(doc) });
    return doc;
  } catch (e) {
    if (isConflict(e)) throw new BusinessError(`Já existe um veículo com a placa ${data.plate}.`);
    throw e;
  }
}

const pickVehicle = (d: Doc) => ({ kind: d.kind, plate: d.plate, renavam: d.renavam, tareKg: d.tareKg, capacityKg: d.capacityKg, capacityM3: d.capacityM3, bodyType: d.bodyType, cargoBody: d.cargoBody, uf: d.uf, active: d.active });

export async function setVehicleActive(ctx: Ctx, id: string, active: boolean, reason?: string) {
  requirePerm(ctx, "fiscal", "edit");
  requireAction(ctx, "transport.manage");
  const before = await ctx.store.get("transport_vehicles", id);
  assert(before && before.companyId === ctx.companyId, "Veículo não encontrado.");
  if (Boolean(before.active) === active) return before;
  const after = await ctx.store.update("transport_vehicles", id, { active, inactivatedAt: active ? null : nowIso() });
  await audit(ctx, { module: "fiscal", action: active ? "transport.vehicle.activate" : "transport.vehicle.revoke", entityType: "transport_vehicle", entityId: id, summary: `Veículo ${before.plate} ${active ? "reativado" : "desativado"}`, reason: reason ?? null });
  return after;
}

export async function listVehicles(ctx: Ctx, opts: { activeOnly?: boolean; kind?: "traction" | "trailer" } = {}) {
  requirePerm(ctx, "fiscal", "view");
  const rows = await listAll(ctx.store, "transport_vehicles", { filters: [["eq", "companyId", ctx.companyId]] });
  return rows.filter((v) => (!opts.activeOnly || v.active) && (!opts.kind || v.kind === opts.kind)).sort((a, b) => String(a.plate).localeCompare(String(b.plate)));
}

export interface DriverInput {
  name: string;
  cpf: string;
  license?: string;
  phone?: string;
}

const driverId = (companyId: string, cpf: string) => detId("tdriver", `${companyId}|${cpf}`);

function cleanDriver(i: DriverInput) {
  const cpf = onlyDigits(i.cpf);
  assert(isValidCpf(cpf), "CPF do motorista inválido.");
  const name = String(i.name ?? "").replace(/\s+/g, " ").trim();
  assert(name.length >= 2 && name.length <= 60, "Nome do motorista: de 2 a 60 caracteres.");
  const license = onlyDigits(i.license ?? "");
  assert(!license || license.length === 11, "CNH deve ter 11 dígitos.");
  return { name, cpf, license: license || null, phone: onlyDigits(i.phone ?? "").slice(0, 13) || null };
}

export async function saveDriver(ctx: Ctx, id: string | null, input: DriverInput): Promise<Doc> {
  requirePerm(ctx, "fiscal", id ? "edit" : "create");
  requireAction(ctx, "transport.manage");
  const data = cleanDriver(input);
  if (id) {
    const before = await ctx.store.get("transport_drivers", id);
    assert(before && before.companyId === ctx.companyId, "Motorista não encontrado.");
    assert(before.cpf === data.cpf, "O CPF não pode ser alterado: cadastre outro motorista e desative este.");
    const after = await ctx.store.update("transport_drivers", id, data);
    await audit(ctx, { module: "fiscal", action: "transport.driver.update", entityType: "transport_driver", entityId: id, summary: `Motorista ${data.name} alterado`, before: { name: before.name, cpf: maskCpf(before.cpf) }, after: { name: data.name, cpf: maskCpf(data.cpf) } });
    return after;
  }
  const newId = driverId(ctx.companyId, data.cpf);
  try {
    const doc = await ctx.store.create("transport_drivers", { companyId: ctx.companyId, branchId: null, ...data, active: true, createdBy: ctx.user.id }, newId);
    await audit(ctx, { module: "fiscal", action: "transport.driver.create", entityType: "transport_driver", entityId: newId, summary: `Motorista ${data.name} cadastrado`, after: { name: data.name, cpf: maskCpf(data.cpf) } });
    return doc;
  } catch (e) {
    if (isConflict(e)) throw new BusinessError("Já existe um motorista com esse CPF.");
    throw e;
  }
}

export async function setDriverActive(ctx: Ctx, id: string, active: boolean, reason?: string) {
  requirePerm(ctx, "fiscal", "edit");
  requireAction(ctx, "transport.manage");
  const before = await ctx.store.get("transport_drivers", id);
  assert(before && before.companyId === ctx.companyId, "Motorista não encontrado.");
  if (Boolean(before.active) === active) return before;
  const after = await ctx.store.update("transport_drivers", id, { active, inactivatedAt: active ? null : nowIso() });
  await audit(ctx, { module: "fiscal", action: active ? "transport.driver.activate" : "transport.driver.revoke", entityType: "transport_driver", entityId: id, summary: `Motorista ${before.name} ${active ? "reativado" : "desativado"}`, reason: reason ?? null });
  return after;
}

export async function listDrivers(ctx: Ctx, opts: { activeOnly?: boolean } = {}) {
  requirePerm(ctx, "fiscal", "view");
  const rows = await listAll(ctx.store, "transport_drivers", { filters: [["eq", "companyId", ctx.companyId]] });
  return rows.filter((d) => !opts.activeOnly || d.active).sort((a, b) => String(a.name).localeCompare(String(b.name)));
}
