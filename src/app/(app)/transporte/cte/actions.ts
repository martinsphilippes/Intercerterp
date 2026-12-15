"use server";

import { runAction, fstr, fopt } from "@/lib/server/action";
import { moduleDecision } from "@/lib/server/modules";
import { cancelCte, consultCte, createCteDraft, discardCteDraft, issueCte, saveCteSettings } from "@/domain/transport/cte";

/** CT-e 4.00 (04.04) — governado pela chave "fiscal.cte_emissao" (exige o MDF-e de carga própria). */
const MODULE = "fiscal.cte_emissao";
/** MoneyInput envia centavos inteiros */
const cents = (fd: FormData, k: string) => Math.round(Number(fstr(fd, k) || "0")) || 0;
const pct = (fd: FormData, k: string) => {
  const v = fstr(fd, k).replace(",", ".");
  return v === "" ? undefined : Math.round(Number(v) * 100);
};

export async function saveCteSettingsAction(fd: FormData) {
  return runAction({ entitlement: MODULE, action: "saveCteSettingsAction", module: "fiscal", op: "edit", requireBranch: true, revalidate: ["/transporte/cte"] }, async (s) => {
    const r = await saveCteSettings(s.ctx, {
      provider: fstr(fd, "provider") as any,
      series: Number(fstr(fd, "series") || "1"),
      rntrc: fstr(fd, "rntrc"),
      icmsCst: (fstr(fd, "icmsCst") || undefined) as any,
      icmsRateBps: pct(fd, "icmsRate"),
      icmsRedBps: pct(fd, "icmsRed") ?? 0,
      dueDays: fstr(fd, "dueDays") ? Number(fstr(fd, "dueDays")) : undefined,
    });
    return { ok: true as const, message: `CT-e: ${r.provider === "sefaz" ? "SEFAZ direto (homologação)" : "Simulação"}, série ${r.series}.` };
  });
}

export async function createCteAction(fd: FormData) {
  return runAction({ entitlement: MODULE, action: "createCteAction", module: "fiscal", op: "create", requireBranch: true, revalidate: ["/transporte/cte"] }, async (s) => {
    const names = fd.getAll("compName").map(String);
    const values = fd.getAll("compValue").map(String);
    const components = names.map((name, i) => ({ name, value: Math.round(Number(values[i] || "0")) || 0 })).filter((c) => c.name.trim() && c.value > 0);
    const weight = fstr(fd, "weightKg").replace(",", ".");
    const doc = await createCteDraft(s.ctx, {
      senderId: fstr(fd, "senderId"),
      recipientId: fstr(fd, "recipientId"),
      taker: fstr(fd, "taker") === "3" ? "3" : "0",
      serviceTotal: cents(fd, "serviceTotal"),
      components,
      cargoValue: cents(fd, "cargoValue"),
      product: fstr(fd, "product"),
      weightMilli: weight ? Math.round(Number(weight) * 1000) : 0,
      volumes: fstr(fd, "volumes") ? Number(fstr(fd, "volumes")) : null,
      nfeKeys: fstr(fd, "nfeKeys").split(/[^0-9]+/).filter((k) => k.length >= 40),
      cfop: fopt(fd, "cfop") ?? undefined,
      dueDate: fopt(fd, "dueDate"),
      observations: fopt(fd, "observations"),
    });
    return { ok: true as const, message: "Rascunho do CT-e criado. Confira e emita.", redirect: `/transporte/cte/${doc.id}` };
  });
}

function outcome(doc: Record<string, any>, okMsg: string) {
  if (doc.status === "authorized" || doc.status === "cancelled") return { ok: true as const, message: okMsg };
  if (doc.status === "unknown") return { ok: false as const, error: `Sem resposta da SEFAZ: ${doc.statusMessage ?? ""}` };
  return { ok: false as const, error: `Rejeitado: ${doc.statusMessage ?? "sem mensagem"}` };
}

export async function issueCteAction(id: string) {
  return runAction({ entitlement: MODULE, action: "issueCteAction", module: "fiscal", op: "create", requireBranch: true, revalidate: ["/transporte/cte", `/transporte/cte/${id}`] }, async (s) => {
    // título a receber do frete só com Contas a receber (18.02) habilitado
    const ar = await moduleDecision(s.ctx, s.company, "financeiro.contas_receber");
    const d = await issueCte(s.ctx, id, { createReceivable: ar.level === "full" });
    const extra = d.titleId ? " Título a receber gerado." : d.titleNote ? ` ${d.titleNote}` : "";
    return outcome(d, `CT-e nº ${d.number} autorizado.${extra}`);
  });
}

export async function consultCteAction(id: string) {
  return runAction({ entitlement: MODULE, action: "consultCteAction", module: "fiscal", op: "view", requireBranch: true, revalidate: ["/transporte/cte", `/transporte/cte/${id}`] }, async (s) => {
    const d = await consultCte(s.ctx, id);
    if (d.status === "rejected") return { ok: true as const, message: d.statusMessage ?? "Não consta na SEFAZ: pode transmitir de novo." };
    return outcome(d, `CT-e nº ${d.number} autorizado.`);
  });
}

export async function discardCteAction(id: string, fd: FormData) {
  return runAction({ entitlement: MODULE, action: "discardCteAction", module: "fiscal", op: "edit", requireBranch: true, revalidate: ["/transporte/cte"] }, async (s) => {
    await discardCteDraft(s.ctx, id, fopt(fd, "reason") ?? undefined);
    return { ok: true as const, message: "CT-e descartado. As NF-e ficam livres para outro CT-e.", redirect: "/transporte/cte" };
  });
}

export async function cancelCteAction(id: string, fd: FormData) {
  return runAction({ entitlement: MODULE, action: "cancelCteAction", module: "fiscal", op: "edit", requireBranch: true, revalidate: ["/transporte/cte", `/transporte/cte/${id}`] }, async (s) => {
    const d = await cancelCte(s.ctx, id, fstr(fd, "reason"));
    return { ok: true as const, message: `CT-e nº ${d.number} cancelado.` };
  });
}
