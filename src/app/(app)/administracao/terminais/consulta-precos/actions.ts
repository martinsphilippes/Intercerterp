"use server";

import { runAction, fstr, fopt } from "@/lib/server/action";
import { createPriceCheckDevice, renamePriceCheckDevice, renewPairingCode, revokePriceCheckDevice, savePriceCheckSettings, PRICE_CHECK_MODULE } from "@/domain/price-check";

const PATH = "/administracao/terminais/consulta-precos";

/** Cadastra o aparelho e devolve o código de pareamento (mostrado uma única vez). */
export async function createPriceCheckDeviceAction(fd: FormData) {
  return runAction({ entitlement: PRICE_CHECK_MODULE, action: "createPriceCheckDeviceAction", module: "admin", op: "view", revalidate: [PATH] }, async (s) => {
    const r = await createPriceCheckDevice(s.ctx, { branchId: fstr(fd, "branchId"), name: fstr(fd, "name"), idemKey: fopt(fd, "_idem") });
    return { ok: true as const, message: r.code ? "Aparelho cadastrado: digite o código no aparelho." : "Aparelho já cadastrado.", data: { id: r.device.id, name: r.device.name, code: r.code } };
  });
}

export async function renewPairingCodeAction(id: string) {
  return runAction({ entitlement: PRICE_CHECK_MODULE, action: "renewPairingCodeAction", module: "admin", op: "view", revalidate: [PATH] }, async (s) => {
    const r = await renewPairingCode(s.ctx, id);
    return { ok: true as const, message: "Novo código gerado.", data: { id, name: r.device.name, code: r.code } };
  });
}

export async function renamePriceCheckDeviceAction(id: string, fd: FormData) {
  return runAction({ entitlement: PRICE_CHECK_MODULE, action: "renamePriceCheckDeviceAction", module: "admin", op: "view", revalidate: [PATH] }, async (s) => {
    await renamePriceCheckDevice(s.ctx, id, fstr(fd, "name"));
    return { ok: true as const, message: "Nome alterado." };
  });
}

export async function revokePriceCheckDeviceAction(id: string, fd: FormData) {
  return runAction({ entitlement: PRICE_CHECK_MODULE, action: "revokePriceCheckDeviceAction", module: "admin", op: "view", revalidate: [PATH] }, async (s) => {
    await revokePriceCheckDevice(s.ctx, id, fopt(fd, "reason"));
    return { ok: true as const, message: "Aparelho revogado: ele volta para a tela de pareamento na próxima consulta." };
  });
}

export async function savePriceCheckSettingsAction(fd: FormData) {
  return runAction({ entitlement: PRICE_CHECK_MODULE, action: "savePriceCheckSettingsAction", module: "admin", op: "view", revalidate: [PATH] }, async (s) => {
    await savePriceCheckSettings(s.ctx, fstr(fd, "branchId"), {
      availability: fstr(fd, "availability") === "simple" ? "simple" : "off",
      messages: fstr(fd, "messages").split("\n"),
      idleSeconds: Number(fstr(fd, "idleSeconds")),
      title: fstr(fd, "title"),
    });
    return { ok: true as const, message: "Tela da consulta de preços salva." };
  });
}
