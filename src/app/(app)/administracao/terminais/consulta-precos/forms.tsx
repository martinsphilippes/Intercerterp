"use client";

import { useState } from "react";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { Notice } from "@/components/ui/empty";
import { createPriceCheckDeviceAction, renamePriceCheckDeviceAction, renewPairingCodeAction, revokePriceCheckDeviceAction, savePriceCheckSettingsAction } from "./actions";

function CodeBox({ code, name, minutes }: { code: string; name: string; minutes: number }) {
  return (
    <Notice tone="good" title={`Código de pareamento de "${name}"`}>
      <p className="font-mono text-3xl tracking-widest">{code}</p>
      <p className="mt-1">No aparelho, abra <strong>/consulta-precos</strong> neste mesmo endereço do ERP e digite o código. Vale {minutes} minutos e uma única vez; depois some desta tela.</p>
    </Notice>
  );
}

export function NewDeviceForm({ branches, defaultBranch, minutes }: { branches: Array<{ value: string; label: string }>; defaultBranch: string | null; minutes: number }) {
  const [shown, setShown] = useState<{ code: string; name: string } | null>(null);
  return (
    <div className="space-y-3">
      <ActionForm action={createPriceCheckDeviceAction} resetOnSuccess onSuccess={(d) => d?.code && setShown({ code: d.code, name: d.name })} className="grid gap-3 md:grid-cols-3">
        <Field label="Filial" required htmlFor="pc-branch"><Select id="pc-branch" name="branchId" options={branches} defaultValue={defaultBranch ?? branches[0]?.value} required /></Field>
        <Field label="Nome do aparelho" required htmlFor="pc-name"><Input id="pc-name" name="name" placeholder="Consulta — corredor 3" maxLength={120} required /></Field>
        <div className="flex items-end"><Button type="submit" variant="primary">Cadastrar e gerar código</Button></div>
      </ActionForm>
      {shown && <CodeBox code={shown.code} name={shown.name} minutes={minutes} />}
    </div>
  );
}

export function DeviceActions({ id, name, status, minutes }: { id: string; name: string; status: string; minutes: number }) {
  const [shown, setShown] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        {status !== "revoked" && (
          <ActionForm action={renamePriceCheckDeviceAction.bind(null, id)} className="flex items-end gap-2">
            <Input name="name" defaultValue={name} maxLength={120} aria-label="Nome do aparelho" className="w-56" />
            <Button type="submit" size="sm">Renomear</Button>
          </ActionForm>
        )}
        {(status === "pending" || status === "expired") && (
          <Button size="sm" onClick={async () => {
            const r = await renewPairingCodeAction(id);
            if (r.ok) { setShown((r.data as any)?.code ?? null); setError(null); } else setError(r.error);
          }}>Gerar novo código</Button>
        )}
        {status !== "revoked" && (
          <ActionForm action={revokePriceCheckDeviceAction.bind(null, id)} confirm={`Revogar "${name}"? O aparelho deixa de consultar na hora.`} className="flex items-end gap-2">
            <Input name="reason" placeholder="Motivo (opcional)" maxLength={300} className="w-48" />
            <Button type="submit" size="sm" variant="danger">Revogar</Button>
          </ActionForm>
        )}
      </div>
      {error && <p className="text-sm text-red-700">{error}</p>}
      {shown && <CodeBox code={shown} name={name} minutes={minutes} />}
    </div>
  );
}

export function SettingsForm({ branchId, settings }: { branchId: string; settings: { availability: string; messages: string[]; idleSeconds: number; title: string } }) {
  return (
    <ActionForm action={savePriceCheckSettingsAction} className="grid gap-3 md:grid-cols-2">
      <input type="hidden" name="branchId" value={branchId} />
      <Field label="Nome na tela de espera" hint="Vazio = nome fantasia da empresa" htmlFor="pc-title"><Input id="pc-title" name="title" defaultValue={settings.title} maxLength={80} /></Field>
      <Field label="Disponibilidade" hint="Nunca mostra quantidade, custo, margem ou fornecedor" htmlFor="pc-av">
        <Select id="pc-av" name="availability" defaultValue={settings.availability} options={[{ value: "off", label: "Não mostrar" }, { value: "simple", label: "“Disponível” ou “Consulte um vendedor”" }]} />
      </Field>
      <Field label="Mensagens da tela de espera (uma por linha, até 5)" htmlFor="pc-msg"><Textarea id="pc-msg" name="messages" rows={4} defaultValue={settings.messages.join("\n")} /></Field>
      <Field label="Voltar para a tela de espera depois de (segundos)" hint="De 5 a 60" htmlFor="pc-idle"><Input id="pc-idle" name="idleSeconds" type="number" min={5} max={60} defaultValue={settings.idleSeconds} /></Field>
      <div><Button type="submit" variant="primary">Salvar tela</Button></div>
    </ActionForm>
  );
}
