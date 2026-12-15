"use server";

import { runAction, fstr, fopt, fbool } from "@/lib/server/action";
import { localDateTimeToIso } from "@/domain/stock";
import {
  cancelCiot, checkCiotCarrier, closeCiot, consultCiot, createCiotDraft, declareCiot, discardCiotDraft, rectifyCiot, saveCiotSettings,
} from "@/domain/transport/ciot";
import type { CiotPayment, CiotRoute, CiotType, CiotVehicle } from "@/domain/transport/ciot-rules";

/** CIOT (04.27) — governado pela chave "fiscal.ciot" (exige o MDF-e de carga própria). */
const MODULE = "fiscal.ciot";
const BASE = "/transporte/ciot";
/** MoneyInput envia centavos inteiros; QtyInput envia milésimos (peso em kg → gramas) */
const int = (fd: FormData, k: string) => Math.round(Number(fstr(fd, k) || "0")) || 0;

function vehiclesFrom(fd: FormData): CiotVehicle[] {
  const plates = fd.getAll("vPlate").map(String);
  const axles = fd.getAll("vAxles").map(String);
  const kinds = fd.getAll("vKind").map(String);
  return plates
    .map((plate, i) => ({ plate: plate.trim(), axles: Number(axles[i] || "0"), kind: (kinds[i] === "implemento" ? "implemento" : "automotor") as CiotVehicle["kind"] }))
    .filter((v) => v.plate);
}

function routesFrom(fd: FormData, withTrips = false): CiotRoute[] {
  const o = fd.getAll("rOrigin").map(String);
  const d = fd.getAll("rDest").map(String);
  const km = fd.getAll("rKm").map(String);
  const trips = fd.getAll("rTrips").map(String);
  return o
    .map((origin, i) => ({
      origin: { cityCode: origin.trim() || null },
      destination: { cityCode: (d[i] ?? "").trim() || null },
      distanceKm: km[i] ? Number(km[i]) : null,
      ...(withTrips ? { trips: trips[i] ? Number(trips[i]) : null } : {}),
    }))
    .filter((r) => r.origin.cityCode || r.destination.cityCode);
}

function paymentFrom(fd: FormData): CiotPayment {
  const type = Number(fstr(fd, "payType") || "6");
  return {
    type,
    bank: fopt(fd, "payBank"),
    agency: fopt(fd, "payAgency"),
    account: fopt(fd, "payAccount"),
    pixKey: type === 6 ? fopt(fd, "payPix") : null,
    creditedDoc: fstr(fd, "payDoc") || fstr(fd, "contractedDoc"),
    installments: [],
  };
}

export async function saveCiotSettingsAction(fd: FormData) {
  return runAction({ entitlement: MODULE, action: "saveCiotSettingsAction", module: "fiscal", op: "edit", requireBranch: true, revalidate: [BASE] }, async (s) => {
    const r = await saveCiotSettings(s.ctx, { provider: fstr(fd, "provider") });
    return { ok: true as const, message: `CIOT: ${r.provider === "antt" ? "ANTT direto (homologação)" : "Simulação"}.` };
  });
}

export async function createCiotAction(fd: FormData) {
  return runAction({ entitlement: MODULE, action: "createCiotAction", module: "fiscal", op: "create", requireBranch: true, revalidate: [BASE] }, async (s) => {
    const type = Number(fstr(fd, "type") || "1") as CiotType;
    const weight = int(fd, "weightMilli");
    const doc = await createCiotDraft(s.ctx, {
      type,
      operationId: fopt(fd, "operationId"),
      contractedDoc: fstr(fd, "contractedDoc"),
      contractedRntrc: fstr(fd, "contractedRntrc"),
      contractedName: fopt(fd, "contractedName"),
      contractorDoc: fopt(fd, "contractorDoc"),
      recipientDoc: fopt(fd, "recipientDoc"),
      freight: int(fd, "freight"),
      tripStart: fopt(fd, "tripStart"),
      tripEnd: fstr(fd, "tripEnd"),
      vehicles: vehiclesFrom(fd),
      routes: routesFrom(fd),
      cargo: type === 3 ? null : { natureCode: fopt(fd, "natureCode"), typeCode: fstr(fd, "cargoType") ? Number(fstr(fd, "cargoType")) : null, weightGrams: weight > 0 ? weight : null, fracContractors: fstr(fd, "fracContractors").split(/[\s,;]+/).filter(Boolean) },
      payments: [paymentFrom(fd)],
      indicators: type === 1 ? { highPerformance: fbool(fd, "highPerformance"), emptyReturn: fbool(fd, "emptyReturn"), composition: fbool(fd, "composition") } : null,
      contingency: fbool(fd, "contingency"),
      contingencyReason: fopt(fd, "contingencyReason"),
      // datetime-local vem na hora local (Brasília), não na do servidor
      declaredAt: fopt(fd, "declaredAt") ? localDateTimeToIso(fstr(fd, "declaredAt")) : null,
      notes: fopt(fd, "notes"),
    });
    return { ok: true as const, message: "Rascunho do CIOT criado. Confira e declare na ANTT.", redirect: `${BASE}/${doc.id}` };
  });
}

function outcome(doc: Record<string, any>, okMsg: string) {
  if (["declared", "closed", "cancelled"].includes(doc.status)) return { ok: true as const, message: okMsg };
  if (doc.status === "unknown") return { ok: false as const, error: `Sem resposta da ANTT: ${doc.statusMessage ?? ""}` };
  return { ok: false as const, error: `Recusado: ${doc.statusMessage ?? "sem mensagem"}` };
}

export async function declareCiotAction(id: string) {
  return runAction({ entitlement: MODULE, action: "declareCiotAction", module: "fiscal", op: "create", requireBranch: true, revalidate: [BASE, `${BASE}/${id}`] }, async (s) => {
    const d = await declareCiot(s.ctx, id);
    return outcome(d, `CIOT ${d.ciot} declarado.`);
  });
}

export async function consultCiotAction(id: string) {
  return runAction({ entitlement: MODULE, action: "consultCiotAction", module: "fiscal", op: "view", requireBranch: true, revalidate: [BASE, `${BASE}/${id}`] }, async (s) => {
    const d = await consultCiot(s.ctx, id);
    if (d.status === "rejected") return { ok: true as const, message: d.statusMessage ?? "Não consta na ANTT: pode declarar de novo." };
    return outcome(d, `CIOT ${d.ciot}: ${d.status === "declared" ? "declarado" : d.status === "closed" ? "encerrado" : "cancelado"} na ANTT.`);
  });
}

export async function checkCiotCarrierAction(id: string) {
  return runAction({ entitlement: MODULE, action: "checkCiotCarrierAction", module: "fiscal", op: "view", requireBranch: true, revalidate: [`${BASE}/${id}`] }, async (s) => {
    const d = await checkCiotCarrier(s.ctx, id);
    return d.carrier?.kind ? { ok: true as const, message: `Transportador ${d.carrier.kind}${d.carrier.equiparado ? " (equiparado a TAC)" : ""}, RNTRC ${d.carrier.active ? "ativo" : "NÃO ativo"}.` } : { ok: false as const, error: `Consulta do transportador recusada: ${d.carrier?.message ?? "sem mensagem"}` };
  });
}

export async function discardCiotAction(id: string, fd: FormData) {
  return runAction({ entitlement: MODULE, action: "discardCiotAction", module: "fiscal", op: "edit", requireBranch: true, revalidate: [BASE] }, async (s) => {
    await discardCiotDraft(s.ctx, id, fopt(fd, "reason") ?? undefined);
    return { ok: true as const, message: "Rascunho do CIOT descartado.", redirect: BASE };
  });
}

export async function cancelCiotAction(id: string, fd: FormData) {
  return runAction({ entitlement: MODULE, action: "cancelCiotAction", module: "fiscal", op: "edit", requireBranch: true, revalidate: [BASE, `${BASE}/${id}`] }, async (s) => {
    const d = await cancelCiot(s.ctx, id, fstr(fd, "reason"));
    return { ok: true as const, message: `CIOT ${d.ciot} cancelado.` };
  });
}

export async function rectifyCiotAction(id: string, fd: FormData) {
  return runAction({ entitlement: MODULE, action: "rectifyCiotAction", module: "fiscal", op: "edit", requireBranch: true, revalidate: [`${BASE}/${id}`] }, async (s) => {
    const freight = int(fd, "freight");
    const routes = routesFrom(fd);
    const d = await rectifyCiot(s.ctx, id, { freight: freight > 0 ? freight : null, tripEnd: fopt(fd, "tripEnd"), routes: routes.length ? routes : undefined });
    return { ok: true as const, message: `CIOT ${d.ciot} retificado.` };
  });
}

export async function closeCiotAction(id: string, fd: FormData) {
  return runAction({ entitlement: MODULE, action: "closeCiotAction", module: "fiscal", op: "edit", requireBranch: true, revalidate: [BASE, `${BASE}/${id}`] }, async (s) => {
    const weight = int(fd, "weightMilli");
    const routes = routesFrom(fd, true);
    const d = await closeCiot(s.ctx, id, { weightGrams: weight > 0 ? weight : null, routes: routes.length ? routes : undefined });
    return { ok: true as const, message: `CIOT ${d.ciot} encerrado.` };
  });
}
