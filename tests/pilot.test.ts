import { describe, it, expect, beforeEach } from "vitest";
import { freshStore } from "./helpers";
import type { MemoryStore } from "@/lib/db/memory-store";
import type { Doc } from "@/lib/db/types";
import type { Ctx } from "@/lib/core/ctx";
import { listAll } from "@/lib/db";
import { createCompanyWithDefaults } from "@/domain/setup";
import { takeBaseline } from "@/domain/modules/baseline";
import { applyChanges } from "@/domain/modules/changes";
import { enabledSet, loadCompanyModules } from "@/lib/modules/access";
import { applyLicense, licenseId, maintainLicense } from "@/domain/licensing/license";
import { scopeStore } from "@/lib/db/scoped-store";
import type { LicenseSnapshot } from "@/domain/licensing/effective";
import { contractedAreas } from "@/domain/tenancy/contracted";
import { saveFiscalConfig } from "@/domain/fiscal/service";
import { activePilotKeys, endPilot, pilotCandidates, pilotClosure, pilotStatus, startPilot } from "@/domain/release/pilot";
import { UNITS_V2 } from "@/lib/modules/units-v2.generated";
import { DEFAULT_ROLES } from "@/lib/permissions";
import { MODULE_MAP } from "@/lib/modules/catalog";

/**
 * Fase 7 — modo piloto: o administrador da plataforma liga, numa empresa, unidades ainda não vendáveis só para o teste
 * real (homologação), sem mudar o catálogo e sem depender do Interos.
 */
let store: MemoryStore;
let A: Doc;
let B: Doc;

const platformAdmin = (company: Doc): Ctx => ({
  store, companyId: company.id, branchId: null,
  user: { id: "u-plat", name: "Plataforma", email: "plataforma@exemplo.test", isAdmin: true, permissions: {}, actions: [], discountLimitBps: 0, branchIds: [], companyIds: [] },
});
const TRANSPORT = ["fiscal.nfe", "fiscal.mdfe_carga_propria", "fiscal.cte_emissao"];
/** contrato vendável de varejo sem o que depende da NF-e/NFC-e (que ainda não é vendável) */
const sellableItems = () =>
  UNITS_V2.filter((u) => {
    if (!u.sellable || !u.v1Key || !u.companyKinds.includes("retail") || /^(ecommerce|contabil|rede)\./.test(u.v1Key)) return false;
    const d = MODULE_MAP.get(u.v1Key) as { requires?: string[]; requiresAny?: string[][] } | undefined;
    const deps = [...(d?.requires ?? []), ...(d?.requiresAny ?? []).flat()];
    return !deps.some((k) => k === "fiscal.nfe" || k === "fiscal.nfce");
  }).map((u) => ({ code: u.code, state: "active" as const }));

beforeEach(async () => {
  store = freshStore();
  A = (await createCompanyWithDefaults(store, { name: "Alfa Piloto Ficticia", cnpj: "33333333000191", key: "alfa-pil" })).company;
  B = (await createCompanyWithDefaults(store, { name: "Beta Piloto Ficticia", cnpj: "44444444000191", key: "beta-pil" })).company;
  await takeBaseline(store, A.id);
  await takeBaseline(store, B.id);
  // ponto de partida do caso real: o contrato não tem nada do fiscal (a NF-e ainda não é vendável)
  const off = TRANSPORT.concat("fiscal.ciot", "fiscal.nfce", "fiscal.nfse");
  for (const c of [A, B]) {
    const doc = await loadCompanyModules(store, c.id);
    const on = [...enabledSet(doc)].filter((k) => off.includes(k));
    if (on.length) await applyChanges(store, { companyId: c.id, changes: on.map((module) => ({ module, action: "disable" as const })), cascade: true }, { actor: "teste", actorType: "system", reason: "cenário" });
  }
});

describe("modo piloto (homologação)", () => {
  it("só oferece unidades ainda não vendáveis do tipo da empresa", () => {
    const codes = pilotCandidates("retail").map((c) => c.code);
    for (const c of ["04.01", "04.05", "04.04", "04.27", "07.18", "46.11"]) expect(codes).toContain(c);
    for (const c of codes) expect(UNITS_V2.find((u) => u.code === c)!.sellable).toBe(false);
  });

  it("dependências: o que está em teste entra junto; o que é vendável e falta recusa", () => {
    expect(pilotClosure(["fiscal.cte_emissao"], new Set())).toEqual(TRANSPORT);
    expect(pilotClosure(["fiscal.ciot"], new Set(["fiscal.nfe"]))).toEqual(["fiscal.mdfe_carga_propria", "fiscal.ciot"]);
    // PDV sem internet depende do PDV, que é vendável: vem do contrato, não do piloto
    expect(() => pilotClosure(["vendas.pdv_offline"], new Set())).toThrow(/vem do contrato/);
    expect(() => pilotClosure(["financeiro.contas_receber"], new Set())).toThrow(/não vendáveis/);
  });

  it("só o administrador da plataforma; o administrador da empresa cliente não (nem com o perfil padrão)", async () => {
    const admin = DEFAULT_ROLES.find((r) => r.key === "admin")!;
    expect(admin.actions).not.toContain("homologacao.pilot");
    const clientAdmin: Ctx = { ...platformAdmin(A), user: { ...platformAdmin(A).user, isAdmin: false, actions: ["homologacao.pilot"] } };
    await expect(startPilot(clientAdmin, { codes: ["04.04"], reason: "teste real" })).rejects.toThrow(/administrador da plataforma/);
    expect(await pilotStatus(store, A.id)).toBeNull();
  });

  it("liga com as dependências, abre a área no contrato, audita — e só na empresa escolhida", async () => {
    const r = await startPilot(platformAdmin(A), { codes: ["04.04"], reason: "Teste real do CT-e na matriz" });
    expect(r.enabled.sort()).toEqual([...TRANSPORT].sort());
    const on = enabledSet(await loadCompanyModules(store, A.id));
    for (const k of TRANSPORT) expect(on.has(k)).toBe(true);
    expect(await activePilotKeys(store, A.id)).toEqual(TRANSPORT);
    expect((await contractedAreas(store, (await store.get("companies", A.id))!))?.has("fiscal") ?? true).toBe(true);
    const logs = await listAll(store, "audit_logs", { filters: [["eq", "companyId", A.id], ["eq", "action", "pilot.start"]] });
    expect(logs).toHaveLength(1);
    expect(logs[0].reason).toBe("Teste real do CT-e na matriz");
    // a outra empresa não muda
    const onB = enabledSet(await loadCompanyModules(store, B.id));
    for (const k of TRANSPORT) expect(onB.has(k)).toBe(false);
    expect(await activePilotKeys(store, B.id)).toEqual([]);
  });

  it("exige motivo e unidade", async () => {
    await expect(startPilot(platformAdmin(A), { codes: ["04.04"], reason: "" })).rejects.toThrow(/motivo/);
    await expect(startPilot(platformAdmin(A), { codes: [], reason: "Teste real" })).rejects.toThrow(/pelo menos uma/);
  });

  it("só homologação: recusa ligar com fiscal em produção e recusa ir para produção durante o piloto", async () => {
    const ctx = platformAdmin(A);
    await saveFiscalConfig(ctx, null, { provider: "sefaz", environment: "producao" });
    await expect(startPilot(ctx, { codes: ["04.05"], reason: "Teste real do MDF-e" })).rejects.toThrow(/homologação/);
    await saveFiscalConfig(ctx, null, { environment: "homologacao" });
    await startPilot(ctx, { codes: ["04.05"], reason: "Teste real do MDF-e" });
    await expect(saveFiscalConfig(ctx, null, { environment: "producao" })).rejects.toThrow(/modo piloto/);
    // outra empresa continua livre
    await saveFiscalConfig(platformAdmin(B), null, { provider: "sefaz", environment: "producao" });
  });

  it("a licença do Interos (que não conhece a unidade piloto) não a desliga", async () => {
    await startPilot(platformAdmin(A), { codes: ["04.04"], reason: "Teste real do CT-e" });
    const sellable = sellableItems();
    const snap: LicenseSnapshot = { licenseVersion: 1, companyId: A.id, product: "erp-intercert", commercialStatus: "active", items: sellable, issuedAt: new Date().toISOString() };
    const res = await applyLicense(store, A.id, snap, { clientId: "interos-test", source: "push" });
    expect(res.status).toBe("applied");
    const on = enabledSet(await loadCompanyModules(store, A.id));
    for (const k of TRANSPORT) expect(on.has(k)).toBe(true);
    expect((await contractedAreas(store, (await store.get("companies", A.id))!))!.has("fiscal")).toBe(true);
    // nem um item "inactive" explícito da unidade piloto: só o fim do piloto a desliga
    const v2 = await applyLicense(store, A.id, { ...snap, licenseVersion: 2, items: [...sellable, { code: "04.05", state: "inactive" as const }] }, { clientId: "interos-test", source: "push" });
    expect(v2.status).toBe("applied");
    const on2 = enabledSet(await loadCompanyModules(store, A.id));
    for (const k of TRANSPORT) expect(on2.has(k)).toBe(true);
  });

  it("encerrar desliga o que continua em teste (com os dependentes) e audita", async () => {
    const ctx = platformAdmin(A);
    await startPilot(ctx, { codes: ["04.27"], reason: "Teste real do CIOT" });
    expect(enabledSet(await loadCompanyModules(store, A.id)).has("fiscal.ciot")).toBe(true);
    await expect(endPilot(ctx, { reason: "" })).rejects.toThrow(/motivo/);
    const r = await endPilot(ctx, { reason: "Teste real concluído" });
    expect(r.disabled.sort()).toEqual(["fiscal.ciot", "fiscal.mdfe_carga_propria", "fiscal.nfe"]);
    const on = enabledSet(await loadCompanyModules(store, A.id));
    for (const k of ["fiscal.ciot", "fiscal.mdfe_carga_propria", "fiscal.nfe"]) expect(on.has(k)).toBe(false);
    expect((await pilotStatus(store, A.id))!.status).toBe("ended");
    expect(await activePilotKeys(store, A.id)).toEqual([]);
    expect(await listAll(store, "audit_logs", { filters: [["eq", "companyId", A.id], ["eq", "action", "pilot.end"]] })).toHaveLength(1);
    await expect(endPilot(ctx, { reason: "de novo" })).rejects.toThrow(/não está no modo piloto/);
  });

  it("depois do fim do piloto, a licença do Interos não religa o que o piloto ligou", async () => {
    const ctx = platformAdmin(A);
    await startPilot(ctx, { codes: ["04.05"], reason: "Teste real do MDF-e" });
    const items = sellableItems();
    const snap: LicenseSnapshot = { licenseVersion: 1, companyId: A.id, product: "erp-intercert", commercialStatus: "active", items, issuedAt: new Date().toISOString() };
    expect((await applyLicense(store, A.id, snap, { clientId: "interos-test", source: "push" })).status).toBe("applied");
    await endPilot(ctx, { reason: "Teste real concluído" });
    await maintainLicense(store, A.id);
    expect((await applyLicense(store, A.id, { ...snap, licenseVersion: 2 }, { clientId: "interos-test", source: "push" })).status).toBe("applied");
    const on = enabledSet(await loadCompanyModules(store, A.id));
    expect(on.has("fiscal.mdfe_carga_propria")).toBe(false);
    expect(on.has("fiscal.nfe")).toBe(false);
    // o contrato amplo vem da licença de novo, já sem o piloto (o Fiscal fica só pelo SPED, que é vendável e licenciado)
    const company = (await store.get("companies", A.id))!;
    expect(await activePilotKeys(store, A.id)).toEqual([]);
    expect([...(await contractedAreas(store, company))!].sort()).toEqual(company.contract.modules);
  });

  it("revisão: unidade que a empresa já tinha fica fora do piloto e não é desligada no fim", async () => {
    await applyChanges(store, { companyId: A.id, changes: [{ module: "fiscal.nfe", action: "enable" }] }, { actor: "teste", actorType: "system", reason: "cliente que já usava" });
    await store.create("company_licenses", { companyId: A.id, licenseVersion: 0, preservedAccess: ["fiscal.nfe"], lock: 0 }, licenseId(A.id));
    const ctx = platformAdmin(A);
    const r = await startPilot(ctx, { codes: ["04.01", "04.05"], reason: "Teste real do MDF-e" });
    expect(r.enabled).toEqual(["fiscal.mdfe_carga_propria"]);
    expect(r.alreadyOn).toEqual(["fiscal.nfe"]);
    expect(await activePilotKeys(store, A.id)).toEqual(["fiscal.mdfe_carga_propria"]);
    const end = await endPilot(ctx, { reason: "Teste real concluído" });
    expect(end.disabled).toEqual(["fiscal.mdfe_carga_propria"]);
    expect(enabledSet(await loadCompanyModules(store, A.id)).has("fiscal.nfe")).toBe(true);
    expect((await store.get("company_licenses", licenseId(A.id)))!.preservedAccess).toEqual(["fiscal.nfe"]);
  });

  it("revisão: ligar e encerrar usam a mesma trava da licença do Interos", async () => {
    await store.create("company_licenses", { companyId: A.id, licenseVersion: 0, lock: 1, lockedAt: new Date().toISOString() }, licenseId(A.id));
    await expect(startPilot(platformAdmin(A), { codes: ["04.05"], reason: "Teste real do MDF-e" })).rejects.toThrow(/em andamento/);
    expect(await pilotStatus(store, A.id)).toBeNull();
    await store.update("company_licenses", licenseId(A.id), { lock: 0, lockedAt: null });
    await startPilot(platformAdmin(A), { codes: ["04.05"], reason: "Teste real do MDF-e" });
    await store.update("company_licenses", licenseId(A.id), { lock: 1, lockedAt: new Date().toISOString() });
    await expect(endPilot(platformAdmin(A), { reason: "Teste real concluído" })).rejects.toThrow(/em andamento/);
    expect((await pilotStatus(store, A.id))!.status).toBe("active");
  });

  it("revisão: não encerra em silêncio enquanto uma unidade vendável do contrato depende do piloto", async () => {
    const ctx = platformAdmin(A);
    await startPilot(ctx, { codes: ["04.01"], reason: "Teste real da NF-e" });
    const snap: LicenseSnapshot = { licenseVersion: 1, companyId: A.id, product: "erp-intercert", commercialStatus: "active", items: [...sellableItems(), { code: "02.09", state: "active" as const }], issuedAt: new Date().toISOString() };
    expect((await applyLicense(store, A.id, snap, { clientId: "interos-test", source: "push" })).status).toBe("applied");
    expect(enabledSet(await loadCompanyModules(store, A.id)).has("fiscal.tributacao_avancada")).toBe(true);
    await expect(endPilot(ctx, { reason: "Teste real concluído" })).rejects.toThrow(/peça ao Interos para desligar/);
    const on = enabledSet(await loadCompanyModules(store, A.id));
    expect(on.has("fiscal.nfe")).toBe(true);
    expect(on.has("fiscal.tributacao_avancada")).toBe(true);
    expect((await pilotStatus(store, A.id))!.status).toBe("active");
  });

  it("revisão: o registro do piloto não é gravável pelo armazenamento da empresa", async () => {
    const scoped = scopeStore(store, A.id);
    await expect(scoped.create("homologation_pilots", { companyId: A.id, status: "active", units: ["fiscal.nfe"] })).rejects.toThrow();
  });

  it("modo piloto sem unidade nova ainda bloqueia a produção", async () => {
    await applyChanges(store, { companyId: A.id, changes: [{ module: "fiscal.nfe", action: "enable" }] }, { actor: "teste", actorType: "system", reason: "cliente que já usava" });
    const ctx = platformAdmin(A);
    const r = await startPilot(ctx, { codes: ["04.01"], reason: "Teste real da NF-e" });
    expect(r.enabled).toEqual([]);
    await expect(saveFiscalConfig(ctx, null, { provider: "sefaz", environment: "producao" })).rejects.toThrow(/modo piloto/);
  });
});
