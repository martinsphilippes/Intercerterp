"use client";

import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { resolveOfflineSaleAction, savePdvOfflinePixAction, savePdvOfflineSettingsAction } from "./actions";

export function OfflineSwitch({ branchId, enabled }: { branchId: string; enabled: boolean }) {
  return (
    <ActionForm action={savePdvOfflineSettingsAction} confirm={enabled ? "Desligar a venda sem internet nesta filial?" : undefined} className="flex items-center gap-2">
      <input type="hidden" name="branchId" value={branchId} />
      <input type="hidden" name="enabled" value={enabled ? "0" : "1"} />
      <Button type="submit" size="sm" variant={enabled ? "danger" : "primary"}>{enabled ? "Desligar nesta filial" : "Ligar nesta filial"}</Button>
    </ActionForm>
  );
}

/** Pix sem internet: sem o valor máximo por venda não liga. */
export function OfflinePixForm({ branchId, enabled, maxPerSale }: { branchId: string; enabled: boolean; maxPerSale: number }) {
  return (
    <div className="flex flex-wrap items-end gap-3">
      <ActionForm action={savePdvOfflinePixAction} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="branchId" value={branchId} />
        <input type="hidden" name="enabled" value="1" />
        <label className="text-sm">Valor máximo por venda
          <MoneyInput name="maxPerSale" defaultValue={maxPerSale} required ariaLabel="Valor máximo por venda no Pix sem internet" className="w-36" />
        </label>
        <Button type="submit" size="sm" variant="primary">{enabled ? "Salvar o valor máximo" : "Ligar o Pix sem internet"}</Button>
      </ActionForm>
      {enabled && (
        <ActionForm action={savePdvOfflinePixAction} confirm="Desligar o Pix sem internet nesta filial?">
          <input type="hidden" name="branchId" value={branchId} />
          <input type="hidden" name="enabled" value="0" />
          <Button type="submit" size="sm" variant="danger">Desligar</Button>
        </ActionForm>
      )}
    </div>
  );
}

export function PendingActions({ id, canAccept, nfceBranch = false }: { id: string; canAccept: boolean; nfceBranch?: boolean }) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      {nfceBranch ? (
        <ActionForm action={resolveOfflineSaleAction.bind(null, id, "conclude_nfce")} className="flex items-end gap-2" confirm="Concluir esta venda feita sem internet? A filial emite NFC-e: a nota será emitida agora, com a data e a hora de agora (não as da venda). Confirme com o contador antes.">
          <Input name="reason" placeholder="Motivo (obrigatório)" maxLength={300} required className="w-44" />
          <Button type="submit" size="sm" variant="primary">Concluir e emitir a NFC-e agora</Button>
        </ActionForm>
      ) : (
        <ActionForm action={resolveOfflineSaleAction.bind(null, id, "retry")}>
          <Button type="submit" size="sm">Tentar de novo</Button>
        </ActionForm>
      )}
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
