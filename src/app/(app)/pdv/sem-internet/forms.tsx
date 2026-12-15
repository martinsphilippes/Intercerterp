"use client";

import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { resolveOfflineSaleAction, savePdvOfflineSettingsAction } from "./actions";

export function OfflineSwitch({ branchId, enabled }: { branchId: string; enabled: boolean }) {
  return (
    <ActionForm action={savePdvOfflineSettingsAction} confirm={enabled ? "Desligar a venda sem internet nesta filial?" : undefined} className="flex items-center gap-2">
      <input type="hidden" name="branchId" value={branchId} />
      <input type="hidden" name="enabled" value={enabled ? "0" : "1"} />
      <Button type="submit" size="sm" variant={enabled ? "danger" : "primary"}>{enabled ? "Desligar nesta filial" : "Ligar nesta filial"}</Button>
    </ActionForm>
  );
}

export function PendingActions({ id, canAccept }: { id: string; canAccept: boolean }) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      <ActionForm action={resolveOfflineSaleAction.bind(null, id, "retry")}>
        <Button type="submit" size="sm">Tentar de novo</Button>
      </ActionForm>
      {canAccept && (
        <ActionForm action={resolveOfflineSaleAction.bind(null, id, "accept_charged")} className="flex items-end gap-2" confirm="Concluir a venda com o valor que o caixa cobrou? A diferença entra como desconto ou acréscimo no total.">
          <Input name="reason" placeholder="Motivo" maxLength={300} required className="w-44" />
          <Button type="submit" size="sm" variant="primary">Aceitar valor cobrado</Button>
        </ActionForm>
      )}
      <ActionForm action={resolveOfflineSaleAction.bind(null, id, "discard")} className="flex items-end gap-2" confirm="Descartar esta venda? Ela não será registrada (o dinheiro recebido precisa ser tratado à parte).">
        <Input name="reason" placeholder="Motivo do descarte" maxLength={300} required className="w-44" />
        <Button type="submit" size="sm" variant="danger">Descartar</Button>
      </ActionForm>
    </div>
  );
}
