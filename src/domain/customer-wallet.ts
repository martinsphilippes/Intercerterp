import { listAll } from "@/lib/db";
import { assert } from "@/lib/core/errors";
import { requireAction, requirePerm, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { today } from "@/lib/dates";

/**
 * Carteira de clientes (06.22): cada cliente tem um vendedor responsável (`customers.sellerId`, que já existia). A tela
 * mostra, por vendedor, quantos clientes tem, quantos estão sem comprar há mais de N dias e quanto têm em aberto no
 * contas a receber; e permite transferir clientes de um vendedor para outro (com motivo e auditoria por cliente).
 * Só com `feature.carteiraClientes` ligado. Nada muda na venda: o vendedor da venda continua sendo o escolhido no PDV.
 */

export interface WalletRow {
  sellerId: string | null;
  customers: number;
  inactive: number;
  openReceivable: number;
  overdueReceivable: number;
}

export interface WalletCustomer {
  id: string;
  name: string;
  sellerId: string | null;
  lastSaleAt: string | null;
  openReceivable: number;
  overdueReceivable: number;
  inactive: boolean;
}

/** Clientes ativos da empresa com última compra e saldo a receber (para a carteira). */
export async function walletCustomers(ctx: Ctx, inactiveDays = 90, ref = today()): Promise<WalletCustomer[]> {
  requirePerm(ctx, "customers", "view");
  const customers = await listAll(ctx.store, "customers", { filters: [["eq", "companyId", ctx.companyId]] });
  const sales = await listAll(ctx.store, "sales", { filters: [["eq", "companyId", ctx.companyId], ["eq", "status", "completed"]] });
  const last = new Map<string, string>();
  for (const s of sales) {
    if (!s.customerId) continue;
    const at = String(s.completedAt ?? s.createdAt ?? "");
    if (at > (last.get(s.customerId) ?? "")) last.set(s.customerId, at);
  }
  const insts = await listAll(ctx.store, "installments", { filters: [["eq", "companyId", ctx.companyId], ["eq", "kind", "receivable"], ["eq", "status", ["open", "partial"]]] });
  const open = new Map<string, number>();
  const overdue = new Map<string, number>();
  for (const i of insts) {
    if (!i.partyId) continue;
    open.set(i.partyId, (open.get(i.partyId) ?? 0) + (i.balance ?? 0));
    if (i.dueDate < ref) overdue.set(i.partyId, (overdue.get(i.partyId) ?? 0) + (i.balance ?? 0));
  }
  const limit = new Date(Date.parse(ref) - inactiveDays * 86400000).toISOString();
  return customers
    .filter((c) => c.status !== "inactive" && c.status !== "blocked_deleted")
    .map((c) => {
      const lastSaleAt = last.get(c.id) ?? null;
      return { id: c.id, name: String(c.tradeName || c.name), sellerId: c.sellerId ?? null, lastSaleAt, openReceivable: open.get(c.id) ?? 0, overdueReceivable: overdue.get(c.id) ?? 0, inactive: !lastSaleAt || lastSaleAt < limit };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

/** Resumo por vendedor (null = clientes sem vendedor). */
export function walletSummary(rows: WalletCustomer[]): WalletRow[] {
  const by = new Map<string | null, WalletRow>();
  for (const r of rows) {
    const k = r.sellerId ?? null;
    const w = by.get(k) ?? { sellerId: k, customers: 0, inactive: 0, openReceivable: 0, overdueReceivable: 0 };
    w.customers += 1;
    if (r.inactive) w.inactive += 1;
    w.openReceivable += r.openReceivable;
    w.overdueReceivable += r.overdueReceivable;
    by.set(k, w);
  }
  return [...by.values()].sort((a, b) => b.customers - a.customers);
}

/** Transfere clientes para outro vendedor (ou deixa sem vendedor, com null). */
export async function transferCustomers(ctx: Ctx, customerIds: string[], toSellerId: string | null, reason: string) {
  requirePerm(ctx, "customers", "edit");
  requireAction(ctx, "customers.wallet");
  assert(customerIds.length > 0, "Selecione ao menos um cliente.");
  assert(customerIds.length <= 500, "Transfira no máximo 500 clientes por vez.");
  assert(String(reason ?? "").trim().length >= 3, "Informe o motivo da transferência.");
  if (toSellerId) {
    const u = await ctx.store.get("users", toSellerId);
    assert(u && (u.companyIds ?? []).includes(ctx.companyId) && u.status !== "inactive", "Vendedor inválido.");
  }
  let moved = 0;
  for (const id of [...new Set(customerIds)]) {
    const c = await ctx.store.get("customers", id);
    assert(c && c.companyId === ctx.companyId, "Cliente de outra empresa.");
    if ((c.sellerId ?? null) === toSellerId) continue;
    await ctx.store.update("customers", id, { sellerId: toSellerId });
    await audit(ctx, {
      module: "customers", action: "customer.wallet_transfer", entityType: "customer", entityId: id,
      summary: `Carteira: ${c.tradeName || c.name} transferido de vendedor`, before: { sellerId: c.sellerId ?? null }, after: { sellerId: toSellerId }, reason: String(reason).trim(),
    });
    moved += 1;
  }
  return { moved };
}
