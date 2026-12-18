"use server";

import { runAction, fbool, fopt, fstr } from "@/lib/server/action";
import { requireFeature } from "@/lib/server/features";
import { removeContact, saveContact, type ContactOwner } from "@/domain/contacts";
import { transferCustomers } from "@/domain/customer-wallet";
import { recordConsent } from "@/domain/consents";

/** Contatos (01.17): inclui ou altera um contato de cliente/fornecedor pela tela única. */
export async function saveContactAction(fd: FormData) {
  const type = fstr(fd, "ownerType") as ContactOwner;
  return runAction({ entitlement: type === "supplier" ? "cadastros.fornecedores" : "cadastros.clientes", action: "saveContactAction", module: type === "supplier" ? "suppliers" : "customers", op: "edit", revalidate: ["/clientes/contatos"] }, async (s) => {
    await requireFeature(s, "cadastroContatos");
    const idx = fopt(fd, "index");
    await saveContact(s.ctx, type, fstr(fd, "ownerId"), idx == null || idx === "" ? null : Number(idx), {
      name: fstr(fd, "name"), role: fopt(fd, "role"), email: fopt(fd, "email"), phone: fopt(fd, "phone"), billing: fbool(fd, "billing"), notes: fopt(fd, "notes"),
    });
    return { ok: true as const, message: idx ? "Contato alterado." : "Contato incluído.", redirect: "/clientes/contatos" };
  });
}

export async function removeContactAction(type: ContactOwner, ownerId: string, index: number, name: string) {
  return runAction({ entitlement: type === "supplier" ? "cadastros.fornecedores" : "cadastros.clientes", action: "removeContactAction", module: type === "supplier" ? "suppliers" : "customers", op: "edit", revalidate: ["/clientes/contatos"] }, async (s) => {
    await requireFeature(s, "cadastroContatos");
    await removeContact(s.ctx, type, ownerId, index, name);
    return { ok: true as const, message: "Contato removido." };
  });
}

/** Carteira (06.22): transfere os clientes marcados para outro vendedor. */
export async function transferWalletAction(fd: FormData) {
  return runAction({ entitlement: "cadastros.clientes", action: "transferWalletAction", module: "customers", op: "edit", revalidate: ["/clientes/carteira"] }, async (s) => {
    await requireFeature(s, "carteiraClientes");
    const to = fopt(fd, "toSellerId");
    const r = await transferCustomers(s.ctx, fd.getAll("customerIds").map(String).filter(Boolean), to && to !== "none" ? to : null, fstr(fd, "reason"));
    return { ok: true as const, message: `${r.moved} cliente(s) transferido(s).` };
  });
}

/** Consentimento (24.22): registra aceite ou recusa. */
export async function recordConsentAction(customerId: string, fd: FormData) {
  return runAction({ entitlement: "cadastros.clientes", action: "recordConsentAction", module: "customers", op: "edit", revalidate: [`/clientes/${customerId}`] }, async (s) => {
    await requireFeature(s, "consentimentos");
    await recordConsent(s.ctx, customerId, { purpose: fstr(fd, "purpose"), channel: fstr(fd, "channel"), granted: fstr(fd, "granted") === "1", source: fstr(fd, "source"), note: fopt(fd, "note") });
    return { ok: true as const, message: "Consentimento registrado." };
  });
}
