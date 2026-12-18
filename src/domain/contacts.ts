import { listAll } from "@/lib/db";
import type { Doc } from "@/lib/db/types";
import { assert, BusinessError } from "@/lib/core/errors";
import { requireAction, requirePerm, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { onlyDigits } from "@/lib/core/text";
import { can } from "@/lib/permissions";

/**
 * Cadastro de contatos (01.17): a tela única de contatos lê e grava a mesma lista `contacts` do cliente e do
 * fornecedor (nada é duplicado; o formulário do cadastro continua igual). Cada contato tem cargo (texto livre, como no cadastro) e pode ser marcado
 * como "contato de cobrança" — a régua de cobrança (38.01) usa o e-mail desse contato quando houver.
 * Só aparece com o recurso `feature.cadastroContatos` ligado.
 */

export type ContactOwner = "customer" | "supplier";

export interface ContactInput {
  name: string;
  role?: string | null;
  email?: string | null;
  phone?: string | null;
  billing?: boolean;
  notes?: string | null;
}

export interface ContactRow {
  ownerType: ContactOwner;
  ownerId: string;
  ownerName: string;
  index: number;
  name: string;
  role: string | null;
  email: string | null;
  phone: string | null;
  billing: boolean;
  notes: string | null;
}

const COLL: Record<ContactOwner, "customers" | "suppliers"> = { customer: "customers", supplier: "suppliers" };
const MOD: Record<ContactOwner, "customers" | "suppliers"> = { customer: "customers", supplier: "suppliers" };

export function normalizeContact(input: ContactInput) {
  const name = String(input.name ?? "").trim().slice(0, 120);
  assert(name, "Informe o nome do contato.");
  const email = input.email ? String(input.email).trim().toLowerCase().slice(0, 200) : null;
  assert(!email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), "E-mail do contato inválido.");
  const phone = onlyDigits(input.phone ?? "") || null;
  assert(!phone || (phone.length >= 10 && phone.length <= 13), "Telefone do contato inválido (DDD + número).");
  const role = String(input.role ?? "").trim().slice(0, 60) || null;
  return { name, role, email, phone, billing: Boolean(input.billing), notes: input.notes ? String(input.notes).trim().slice(0, 300) || null : null };
}

async function owner(ctx: Ctx, type: ContactOwner, id: string): Promise<Doc> {
  assert(type === "customer" || type === "supplier", "Tipo de cadastro inválido.");
  const doc = await ctx.store.get(COLL[type], id);
  if (!doc || doc.companyId !== ctx.companyId) throw new BusinessError(type === "customer" ? "Cliente não encontrado." : "Fornecedor não encontrado.", "not_found");
  return doc;
}

/** Todos os contatos de clientes e fornecedores da empresa (busca por nome, e-mail, telefone ou cadastro). */
export async function listContacts(ctx: Ctx, filter: { q?: string | null; type?: ContactOwner | null; billingOnly?: boolean } = {}): Promise<ContactRow[]> {
  const rows: ContactRow[] = [];
  for (const type of ["customer", "supplier"] as ContactOwner[]) {
    if (filter.type && filter.type !== type) continue;
    if (!can(ctx.user, MOD[type], "view")) continue;
    for (const d of await listAll(ctx.store, COLL[type], { filters: [["eq", "companyId", ctx.companyId]] })) {
      (d.contacts ?? []).forEach((c: Record<string, any>, index: number) => {
        if (!c?.name) return;
        rows.push({
          ownerType: type, ownerId: d.id, ownerName: String(d.tradeName || d.name), index, name: String(c.name), role: c.role ?? null,
          email: c.email ?? null, phone: c.phone ?? c.mobile ?? null, billing: c.billing === true, notes: c.notes ?? null,
        });
      });
    }
  }
  const q = String(filter.q ?? "").trim().toLowerCase();
  const qd = onlyDigits(q);
  return rows
    .filter((r) => !filter.billingOnly || r.billing)
    .filter((r) => !q || [r.name, r.email, r.ownerName].some((v) => String(v ?? "").toLowerCase().includes(q)) || (qd.length >= 4 && String(r.phone ?? "").includes(qd)))
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR") || a.ownerName.localeCompare(b.ownerName, "pt-BR"));
}

function requireContacts(ctx: Ctx, type: ContactOwner) {
  requirePerm(ctx, MOD[type], "edit");
  requireAction(ctx, "contacts.manage");
}

/** Inclui (index = null) ou altera um contato do cliente/fornecedor. */
export async function saveContact(ctx: Ctx, type: ContactOwner, ownerId: string, index: number | null, input: ContactInput) {
  requireContacts(ctx, type);
  const doc = await owner(ctx, type, ownerId);
  const data = normalizeContact(input);
  const list: Record<string, any>[] = Array.isArray(doc.contacts) ? [...doc.contacts] : [];
  let before: Record<string, any> | null = null;
  if (index == null) list.push(data);
  else {
    assert(Number.isInteger(index) && index >= 0 && index < list.length, "Contato não encontrado.");
    before = list[index];
    list[index] = { ...before, ...data };
  }
  await ctx.store.update(COLL[type], ownerId, { contacts: list });
  await audit(ctx, {
    module: MOD[type], action: before ? "contact.update" : "contact.create", entityType: type, entityId: ownerId,
    summary: `Contato ${data.name} ${before ? "alterado" : "incluído"} em ${doc.tradeName || doc.name}`, before: before ?? undefined, after: data,
  });
  return list;
}

/** Remove um contato (o nome é conferido para não apagar outro se a lista mudou no meio do caminho). */
export async function removeContact(ctx: Ctx, type: ContactOwner, ownerId: string, index: number, expectedName: string) {
  requireContacts(ctx, type);
  const doc = await owner(ctx, type, ownerId);
  const list: Record<string, any>[] = Array.isArray(doc.contacts) ? [...doc.contacts] : [];
  assert(Number.isInteger(index) && index >= 0 && index < list.length && list[index]?.name === expectedName, "A lista de contatos mudou; atualize a página.");
  const [removed] = list.splice(index, 1);
  await ctx.store.update(COLL[type], ownerId, { contacts: list });
  await audit(ctx, { module: MOD[type], action: "contact.delete", entityType: type, entityId: ownerId, summary: `Contato ${removed.name} removido de ${doc.tradeName || doc.name}`, before: removed });
  return list;
}

/** E-mail de cobrança do cliente: o do contato marcado como cobrança; sem ele, o e-mail do cadastro. */
export function billingEmail(customer: Doc | null | undefined): string | null {
  if (!customer) return null;
  const c = (customer.contacts ?? []).find((x: Record<string, any>) => x?.billing === true && x?.email);
  return (c?.email as string | undefined) ?? (customer.email as string | undefined) ?? null;
}
