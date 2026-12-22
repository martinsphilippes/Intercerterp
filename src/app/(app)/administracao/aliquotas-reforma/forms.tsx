"use client";

import { ActionButton, ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Field, FormGrid, Input } from "@/components/ui/form";
import { deleteReformRateAction, saveReformRateAction, setNfseNoticeAction } from "./actions";

export function RateForm() {
  return (
    <ActionForm action={saveReformRateAction} className="space-y-3" confirm="Gravar esta alíquota para todas as empresas que aderiram à reforma?">
      <FormGrid cols={4}>
        <Field label="Início" required><Input type="date" name="from" min="2027-01-01" required /></Field>
        <Field label="Fim do ato" hint="Vazio = sem fim."><Input type="date" name="to" min="2027-01-01" /></Field>
        <Field label="IBS do estado (%)" required><Input name="ibsUf" inputMode="decimal" placeholder="0,05" required /></Field>
        <Field label="IBS do município (%)" required><Input name="ibsMun" inputMode="decimal" placeholder="0,05" required /></Field>
        <Field label="CBS (%)" required><Input name="cbs" inputMode="decimal" placeholder="10,4" required /></Field>
        <Field label="Ato oficial" required className="sm:col-span-3" hint="Lei ou resolução, com número e artigo."><Input name="source" maxLength={500} required minLength={10} /></Field>
      </FormGrid>
      <Button type="submit" variant="primary">Gravar alíquota</Button>
    </ActionForm>
  );
}

export function DeleteRateButton({ from, label }: { from: string; label: string }) {
  return <ActionButton action={deleteReformRateAction.bind(null, from)} label="Excluir" size="sm" variant="ghost" confirm={`Excluir a alíquota com início em ${label}?`} />;
}

export function NoticeForm({ on }: { on: boolean }) {
  return (
    <ActionForm action={setNfseNoticeAction} className="flex flex-wrap items-center gap-3" confirm={on ? "Desligar o aviso em todas as empresas?" : "Mostrar o aviso às empresas que emitem nota de serviço em produção?"}>
      <input type="hidden" name="on" value={on ? "0" : "1"} />
      <p className="text-sm">Situação: <strong>{on ? "ligado" : "desligado"}</strong></p>
      <Button type="submit" variant="secondary">{on ? "Desligar o aviso" : "Ligar o aviso"}</Button>
    </ActionForm>
  );
}
