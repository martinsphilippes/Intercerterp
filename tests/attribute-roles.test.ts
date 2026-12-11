import { describe, it, expect, beforeAll } from "vitest";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { listAll } from "@/lib/db";
import type { Ctx } from "@/lib/core/ctx";
import type { MemoryStore } from "@/lib/db/memory-store";
import { attributeRoleRules, attributesIn, createUser, saveAttributeRoleRules, updateUser } from "@/domain/users";

/**
 * Perfil por cargo, departamento e função (decisão 8 do titular): a regra da empresa aplica o perfil quando nenhum é
 * escolhido; o perfil escolhido à mão sempre vence; o perfil segue sendo o único contêiner de permissões.
 */
let store: MemoryStore;
let refs: DemoRefs;
let admin: Ctx;
const role = async (key: string) => (await listAll(store, "roles", { filters: [["eq", "companyId", admin.companyId], ["eq", "key", key]] }))[0];

beforeAll(async () => {
  store = freshStore();
  refs = await seedBase(store);
  admin = await refs.ctxFor("admin", "matriz");
}, 120000);

describe("regras atributo → perfil", () => {
  it("valida, ignora linha vazia, recusa repetida e perfil de outra empresa, e audita", async () => {
    const cashier = await role("cashier");
    await expect(saveAttributeRoleRules(admin, [{ attribute: "jobTitle", value: "Operador", roleId: "nao-existe" }])).rejects.toThrow(/escolha um perfil/);
    await expect(saveAttributeRoleRules(admin, [{ attribute: "jobTitle", value: "Operador", roleId: cashier.id }, { attribute: "jobTitle", value: "OPERADOR", roleId: cashier.id }])).rejects.toThrow(/repetido/);
    const r = await saveAttributeRoleRules(admin, [{ attribute: "department", value: "Financeiro", roleId: (await role("finance")).id }, { attribute: "jobTitle", value: "Operador de caixa", roleId: cashier.id }, { attribute: "jobFunction", value: "", roleId: "" } as any], "Teste");
    expect(r).toMatchObject({ changed: true });
    expect(await attributeRoleRules(admin)).toHaveLength(2);
    expect((await saveAttributeRoleRules(admin, r.rules)).changed).toBe(false);
    const logs = await listAll(store, "audit_logs", { filters: [["eq", "companyId", admin.companyId], ["eq", "action", "setting.update"]] });
    expect(logs.some((l) => /Regras de perfil por cargo/.test(l.summary) && l.reason === "Teste")).toBe(true);
  });

  it("usuário sem perfil escolhido recebe o perfil pela regra (prioridade pela ordem); perfil escolhido vence", async () => {
    const base = { companyIds: [admin.companyId], branchIds: [], mode: "password" as const, password: "Senha@1234" };
    const a = await createUser(admin, { ...base, name: "Ana Caixa", email: "ana.attr@teste.local", jobTitle: "operador de caixa" });
    expect(a.user.roleId).toBe((await role("cashier")).id);
    const b = await createUser(admin, { ...base, name: "Bia Fin", email: "bia.attr@teste.local", jobTitle: "Operador de caixa", department: "Financeiro" });
    expect(b.user.roleId).toBe((await role("finance")).id); // primeira regra (departamento) tem prioridade
    const c = await createUser(admin, { ...base, name: "Caio Manual", email: "caio.attr@teste.local", jobTitle: "Operador de caixa", roleId: (await role("stockist")).id });
    expect(c.user.roleId).toBe((await role("stockist")).id);
    expect(attributesIn(c.user, admin.companyId).jobTitle).toBe("Operador de caixa"); // atributo gravado por empresa
    await expect(createUser(admin, { ...base, name: "Sem Regra", email: "sem.attr@teste.local", jobTitle: "Diretor" })).rejects.toThrow(/Selecione o perfil/);
    const upd = await updateUser(admin, a.user.id, { name: "Ana Caixa", email: "ana.attr@teste.local", companyIds: [admin.companyId], branchIds: [], department: "Financeiro", jobTitle: "operador de caixa" });
    expect(upd.roleId ?? (await store.get("users", a.user.id))!.roleByCompany?.[admin.companyId]).toBe((await role("finance")).id);
  });
});
