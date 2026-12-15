"use server";

import { runAction, fstr, fopt } from "@/lib/server/action";
import { BusinessError } from "@/lib/core/errors";
import { moduleDecision } from "@/lib/server/modules";
import { saveDriver, saveVehicle, setDriverActive, setVehicleActive } from "@/domain/transport/fleet";
import { addMdfeDriver, cancelMdfe, closeMdfe, consultMdfe, createMdfeDraft, discardMdfeDraft, issueMdfe, saveMdfeSettings } from "@/domain/transport/mdfe";

/** Transporte (40.01/40.02) e MDF-e (04.05/04.23) — governados pela chave "fiscal.mdfe_carga_propria" (a chave antiga "fiscal.mdfe" segue planejada). */
const MODULE = "fiscal.mdfe_carga_propria";
const num = (fd: FormData, k: string) => {
  const v = fstr(fd, k).replace(",", ".");
  return v === "" ? null : Number(v);
};

export async function saveVehicleAction(id: string | null, fd: FormData) {
  return runAction({ entitlement: MODULE, action: "saveVehicleAction", module: "fiscal", op: id ? "edit" : "create", revalidate: ["/transporte/veiculos"] }, async (s) => {
    const kind = fstr(fd, "kind") === "trailer" ? "trailer" : "traction";
    const v = await saveVehicle(s.ctx, id, {
      kind, plate: fstr(fd, "plate"), internalCode: fstr(fd, "internalCode"), renavam: fstr(fd, "renavam"), tareKg: num(fd, "tareKg") as number, capacityKg: num(fd, "capacityKg"),
      capacityM3: num(fd, "capacityM3"), bodyType: kind === "traction" ? fstr(fd, "bodyType") : null, cargoBody: fstr(fd, "cargoBody"), uf: fstr(fd, "uf").toUpperCase(), notes: fstr(fd, "notes"),
    });
    return { ok: true as const, message: `Veículo ${v.plate} ${id ? "alterado" : "cadastrado"}.` };
  });
}

export async function setVehicleActiveAction(id: string, active: boolean, fd: FormData) {
  return runAction({ entitlement: MODULE, action: "setVehicleActiveAction", module: "fiscal", op: "edit", revalidate: ["/transporte/veiculos"] }, async (s) => {
    const v = await setVehicleActive(s.ctx, id, active, fopt(fd, "reason") ?? undefined);
    return { ok: true as const, message: `Veículo ${v.plate} ${active ? "reativado" : "desativado"}.` };
  });
}

export async function saveDriverAction(id: string | null, fd: FormData) {
  return runAction({ entitlement: MODULE, action: "saveDriverAction", module: "fiscal", op: id ? "edit" : "create", revalidate: ["/transporte/motoristas"] }, async (s) => {
    const d = await saveDriver(s.ctx, id, { name: fstr(fd, "name"), cpf: fstr(fd, "cpf"), license: fstr(fd, "license"), phone: fstr(fd, "phone") });
    return { ok: true as const, message: `Motorista ${d.name} ${id ? "alterado" : "cadastrado"}.` };
  });
}

export async function setDriverActiveAction(id: string, active: boolean, fd: FormData) {
  return runAction({ entitlement: MODULE, action: "setDriverActiveAction", module: "fiscal", op: "edit", revalidate: ["/transporte/motoristas"] }, async (s) => {
    const d = await setDriverActive(s.ctx, id, active, fopt(fd, "reason") ?? undefined);
    return { ok: true as const, message: `Motorista ${d.name} ${active ? "reativado" : "desativado"}.` };
  });
}

export async function saveMdfeSettingsAction(fd: FormData) {
  return runAction({ entitlement: MODULE, action: "saveMdfeSettingsAction", module: "fiscal", op: "edit", requireBranch: true, revalidate: ["/transporte/mdfe"] }, async (s) => {
    const r = await saveMdfeSettings(s.ctx, { provider: fstr(fd, "provider"), series: Number(fstr(fd, "series") || "1") });
    return { ok: true as const, message: `MDF-e: ${r.provider === "sefaz" ? "SEFAZ direto (homologação)" : "Simulação"}, série ${r.series}.` };
  });
}

export async function createMdfeAction(fd: FormData) {
  return runAction({ entitlement: MODULE, action: "createMdfeAction", module: "fiscal", op: "create", requireBranch: true, revalidate: ["/transporte/mdfe"] }, async (s) => {
    const list = (k: string) => fd.getAll(k).map(String).filter(Boolean);
    const insurerName = fstr(fd, "insurerName");
    // CIOT e CT-e só com os respectivos módulos habilitados (a tela já esconde; aqui vale para qualquer envio)
    if (fopt(fd, "ciotId") || list("cte").length) {
      const ciot = await moduleDecision(s.ctx, s.company, "fiscal.ciot");
      if (ciot.level !== "full") throw new BusinessError(`Geração de CIOT indisponível: ${ciot.reason}`, "module_disabled");
    }
    if (list("cte").length) {
      const cte = await moduleDecision(s.ctx, s.company, "fiscal.cte_emissao");
      if (cte.level !== "full") throw new BusinessError(`Emissão de CT-e indisponível: ${cte.reason}`, "module_disabled");
    }
    const doc = await createMdfeDraft(s.ctx, {
      vehicleId: fstr(fd, "vehicleId"),
      trailerIds: list("trailerIds"),
      driverIds: list("driverIds"),
      fiscalDocumentIds: list("nfe"),
      loading: fstr(fd, "loadingCityCode") ? { cityCode: fstr(fd, "loadingCityCode"), cityName: fstr(fd, "loadingCityName") } : null,
      route: fstr(fd, "route").toUpperCase().split(/[^A-Z]+/).filter(Boolean),
      weightKg: num(fd, "weightKg"),
      insurance: insurerName ? { insurerName, insurerCnpj: fstr(fd, "insurerCnpj"), policy: fstr(fd, "policy"), endorsement: fstr(fd, "endorsement") } : null,
      seals: fstr(fd, "seals").split(/[;,\n]+/).map((x) => x.trim()).filter(Boolean),
      additionalInfo: fstr(fd, "additionalInfo"),
      // transporte contratado (CIOT) e transportadora (CT-e) — só quando escolhidos na tela
      cteIds: list("cte"),
      ciotId: fopt(fd, "ciotId"),
      product: fstr(fd, "productName") || fstr(fd, "productNcm") || fstr(fd, "productCargoType") || fstr(fd, "productLoadZip") ? { name: fstr(fd, "productName"), ncm: fopt(fd, "productNcm"), cargoType: fopt(fd, "productCargoType"), loadZip: fopt(fd, "productLoadZip") } : null,
    });
    return { ok: true as const, message: "Rascunho do MDF-e criado. Confira e emita.", redirect: `/transporte/mdfe/${doc.id}` };
  });
}

function outcome(doc: Record<string, any>, okMsg: string) {
  if (doc.status === "authorized" || doc.status === "closed" || doc.status === "cancelled") return { ok: true as const, message: okMsg };
  if (doc.status === "unknown") return { ok: false as const, error: `Sem resposta da SEFAZ: ${doc.statusMessage ?? ""}` };
  return { ok: false as const, error: `Rejeitado: ${doc.statusMessage ?? "sem mensagem"}` };
}

export async function issueMdfeAction(id: string) {
  return runAction({ entitlement: MODULE, action: "issueMdfeAction", module: "fiscal", op: "create", requireBranch: true, revalidate: ["/transporte/mdfe", `/transporte/mdfe/${id}`] }, async (s) => {
    const d = await issueMdfe(s.ctx, id);
    return outcome(d, `MDF-e nº ${d.number} autorizado.`);
  });
}

export async function consultMdfeAction(id: string) {
  return runAction({ entitlement: MODULE, action: "consultMdfeAction", module: "fiscal", op: "view", requireBranch: true, revalidate: ["/transporte/mdfe", `/transporte/mdfe/${id}`] }, async (s) => {
    const d = await consultMdfe(s.ctx, id);
    if (d.status === "rejected") return { ok: true as const, message: d.statusMessage ?? "Não consta na SEFAZ: pode transmitir de novo." };
    return outcome(d, `MDF-e nº ${d.number} autorizado.`);
  });
}

export async function discardMdfeAction(id: string, fd: FormData) {
  return runAction({ entitlement: MODULE, action: "discardMdfeAction", module: "fiscal", op: "edit", requireBranch: true, revalidate: ["/transporte/mdfe"] }, async (s) => {
    await discardMdfeDraft(s.ctx, id, fopt(fd, "reason") ?? undefined);
    return { ok: true as const, message: "MDF-e descartado. As notas voltaram para a lista.", redirect: "/transporte/mdfe" };
  });
}

export async function closeMdfeAction(id: string, fd: FormData) {
  return runAction({ entitlement: MODULE, action: "closeMdfeAction", module: "fiscal", op: "edit", requireBranch: true, revalidate: ["/transporte/mdfe", `/transporte/mdfe/${id}`] }, async (s) => {
    const d = await closeMdfe(s.ctx, id, { date: fopt(fd, "date") ?? undefined, uf: fopt(fd, "uf")?.toUpperCase(), cityCode: fopt(fd, "cityCode") ?? undefined });
    return { ok: true as const, message: `MDF-e nº ${d.number} encerrado.` };
  });
}

export async function cancelMdfeAction(id: string, fd: FormData) {
  return runAction({ entitlement: MODULE, action: "cancelMdfeAction", module: "fiscal", op: "edit", requireBranch: true, revalidate: ["/transporte/mdfe", `/transporte/mdfe/${id}`] }, async (s) => {
    const d = await cancelMdfe(s.ctx, id, fstr(fd, "reason"));
    return { ok: true as const, message: `MDF-e nº ${d.number} cancelado.` };
  });
}

export async function addMdfeDriverAction(id: string, fd: FormData) {
  return runAction({ entitlement: MODULE, action: "addMdfeDriverAction", module: "fiscal", op: "edit", requireBranch: true, revalidate: [`/transporte/mdfe/${id}`] }, async (s) => {
    await addMdfeDriver(s.ctx, id, fstr(fd, "driverId"));
    return { ok: true as const, message: "Motorista incluído no manifesto." };
  });
}
