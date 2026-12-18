"use client";

import { useState } from "react";
import Link from "@/components/ui/link";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Field, Input, Select } from "@/components/ui/form";
import { transferWalletAction } from "../grupo3-actions";

type Opt = { value: string; label: string };
export interface WalletItem {
  id: string;
  name: string;
  seller: string;
  lastSale: string;
  open: string;
  overdue: string;
  inactive: boolean;
}

/** Lista da carteira com seleção e transferência para outro vendedor (06.22). */
export function TransferForm({ items, sellers, canTransfer }: { items: WalletItem[]; sellers: Opt[]; canTransfer: boolean }) {
  const [sel, setSel] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const all = items.length > 0 && sel.size === items.length;
  return (
    <ActionForm action={transferWalletAction} className="space-y-3" onSuccess={() => setSel(new Set())}>
      {({ pending, error }) => (
        <>
          <div className="overflow-x-auto">
            <table className="table-base w-full text-sm">
              <thead>
                <tr>
                  {canTransfer && <th className="w-8"><input type="checkbox" aria-label="Selecionar todos" checked={all} onChange={() => setSel(all ? new Set() : new Set(items.map((i) => i.id)))} /></th>}
                  <th>Cliente</th><th>Vendedor</th><th>Última compra</th><th className="text-right">Em aberto</th><th className="text-right">Em atraso</th>
                </tr>
              </thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.id}>
                    {canTransfer && <td><input type="checkbox" name="customerIds" value={i.id} aria-label={`Selecionar ${i.name}`} checked={sel.has(i.id)} onChange={() => toggle(i.id)} /></td>}
                    <td><Link href={`/clientes/${i.id}`} className="font-medium text-ink hover:underline">{i.name}</Link>{i.inactive && <span className="ml-2 text-xs text-warn-700">sem comprar</span>}</td>
                    <td>{i.seller}</td>
                    <td>{i.lastSale}</td>
                    <td className="tabular text-right">{i.open}</td>
                    <td className="tabular text-right">{i.overdue}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {canTransfer && items.length > 0 && (
            <div className="flex flex-wrap items-end gap-2 border-t border-line px-4 py-3">
              <Field label="Transferir para" htmlFor="w-to"><Select id="w-to" name="toSellerId" required defaultValue="" options={[{ value: "", label: "Escolha o vendedor" }, { value: "none", label: "Sem vendedor" }, ...sellers]} /></Field>
              <Field label="Motivo" htmlFor="w-reason" className="min-w-[220px] flex-1"><Input id="w-reason" name="reason" required minLength={3} maxLength={300} placeholder="Ex.: redistribuição da carteira" /></Field>
              <SubmitButton pending={pending} disabled={sel.size === 0}>Transferir {sel.size || ""} cliente(s)</SubmitButton>
              {error && <p role="alert" className="w-full text-sm text-danger-700">{error}</p>}
            </div>
          )}
        </>
      )}
    </ActionForm>
  );
}
