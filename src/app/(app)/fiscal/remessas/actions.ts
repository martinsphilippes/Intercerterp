"use server";

import { runAction, fstr, fopt } from "@/lib/server/action";
import { requireFeature } from "@/lib/server/features";
import { registerShipmentReturn, revokeShipmentReturn } from "@/domain/fiscal/shipments";

const R = ["/fiscal/remessas"];

/** 04.08 — marca o retorno de uma remessa (não emite nota, não mexe em estoque). */
export async function shipmentReturnAction(fd: FormData) {
  return runAction({ entitlement: "tec.fiscal", action: "shipmentReturnAction", module: "fiscal", op: "edit", requireBranch: true, revalidate: R }, async (s) => {
    await requireFeature(s, "controleRemessas");
    await registerShipmentReturn(s.ctx, fstr(fd, "documentId"), { returnedAt: fstr(fd, "returnedAt"), returnKey: fopt(fd, "returnKey"), note: fopt(fd, "note") });
    return { ok: true as const, message: "Retorno registrado." };
  });
}

export async function revokeShipmentReturnAction(documentId: string, fd: FormData) {
  return runAction({ entitlement: "tec.fiscal", action: "revokeShipmentReturnAction", module: "fiscal", op: "edit", requireBranch: true, revalidate: R }, async (s) => {
    await requireFeature(s, "controleRemessas");
    await revokeShipmentReturn(s.ctx, documentId, fstr(fd, "reason"));
    return { ok: true as const, message: "Marcação de retorno desfeita." };
  });
}
