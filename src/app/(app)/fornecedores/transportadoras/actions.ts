"use server";

import { runAction, fstr, fopt } from "@/lib/server/action";
import { requireFeature } from "@/lib/server/features";
import { saveCarrier, type CarrierVehicle } from "@/domain/carriers";

/** Transportadoras (01.10): marca/desmarca, RNTRC e veículos. */
export async function saveCarrierAction(fd: FormData) {
  const id = fstr(fd, "supplierId");
  return runAction({ entitlement: "cadastros.fornecedores", action: "saveCarrierAction", module: "suppliers", op: "edit", revalidate: ["/fornecedores/transportadoras"] }, async (s) => {
    await requireFeature(s, "cadastroTransportadoras");
    let vehicles: CarrierVehicle[] = [];
    try {
      vehicles = JSON.parse(fopt(fd, "vehicles") ?? "[]");
    } catch {
      vehicles = [];
    }
    await saveCarrier(s.ctx, id, { isCarrier: fstr(fd, "isCarrier") !== "0", rntrc: fopt(fd, "rntrc"), vehicles: Array.isArray(vehicles) ? vehicles : [] });
    return { ok: true as const, message: "Transportadora salva.", redirect: "/fornecedores/transportadoras" };
  });
}
