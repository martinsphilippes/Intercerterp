"use server";

import { runAction, fopt, fstr } from "@/lib/server/action";
import { assert } from "@/lib/core/errors";
import { parseBps } from "@/lib/money";
import { deleteReformRate, saveReformRate, setNfse2027Notice } from "@/domain/fiscal/reform-rates";

/** Alíquotas do IBS e da CBS por data (§88) — só o administrador da plataforma; a regra fica no domínio. */
const REVALIDATE = ["/administracao/aliquotas-reforma"];

export async function saveReformRateAction(fd: FormData) {
  return runAction({ entitlement: "plataforma.administracao", action: "saveReformRateAction", module: "admin", op: "edit", revalidate: REVALIDATE }, async (s) => {
    const rate = (k: string, label: string) => {
      const v = fstr(fd, k);
      assert(/^\d{1,3}([.,]\d{1,2})?$/.test(v), `Informe a alíquota ${label} com até 2 casas (ex.: 0,05).`);
      return parseBps(v);
    };
    await saveReformRate(s.ctx, { from: fstr(fd, "from"), to: fopt(fd, "to") ?? null, ibsUfBps: rate("ibsUf", "do IBS do estado"), ibsMunBps: rate("ibsMun", "do IBS do município"), cbsBps: rate("cbs", "da CBS"), source: fstr(fd, "source") });
    return { ok: true as const, message: "Alíquota gravada." };
  });
}

export async function deleteReformRateAction(from: string) {
  return runAction({ entitlement: "plataforma.administracao", action: "deleteReformRateAction", module: "admin", op: "edit", revalidate: REVALIDATE }, async (s) => {
    await deleteReformRate(s.ctx, from);
    return { ok: true as const, message: "Alíquota excluída." };
  });
}

export async function setNfseNoticeAction(fd: FormData) {
  return runAction({ entitlement: "plataforma.administracao", action: "setNfseNoticeAction", module: "admin", op: "edit", revalidate: REVALIDATE }, async (s) => {
    const on = fstr(fd, "on") === "1";
    await setNfse2027Notice(s.ctx, on);
    return { ok: true as const, message: on ? "Aviso ligado." : "Aviso desligado." };
  });
}
