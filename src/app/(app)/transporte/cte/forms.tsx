"use client";

import { useState } from "react";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { MoneyInput, QtyInput } from "@/components/ui/money-input";
import { cancelCteAction, consultCteAction, createCteAction, discardCteAction, issueCteAction, retryCteTitleAction, saveCteSettingsAction } from "./actions";

interface Settings {
  provider: string;
  series: number;
  rntrc: string;
  icmsCst: string;
  icmsRateBps: number;
  icmsRedBps: number;
  dueDays: number;
}

export function CteSettingsForm({ s, hasCertificate, simples, cstLabels }: { s: Settings; hasCertificate: boolean; simples: boolean; cstLabels: Record<string, string> }) {
  return (
    <ActionForm action={saveCteSettingsAction} className="grid gap-3 md:grid-cols-4">
      <Field label="Modo de emissão">
        <Select name="provider" defaultValue={s.provider} options={[{ value: "simulated", label: "Simulação (sem valor fiscal)" }, { value: "sefaz", label: hasCertificate ? "SEFAZ direto — homologação" : "SEFAZ direto — falta o certificado A1", disabled: !hasCertificate }]} />
      </Field>
      <Field label="Série">
        <Input name="series" type="number" min={0} max={999} defaultValue={s.series} />
      </Field>
      <Field label="RNTRC da empresa" required hint="8 dígitos do registro na ANTT, ou ISENTO">
        <Input name="rntrc" defaultValue={s.rntrc} required maxLength={8} className="uppercase" />
      </Field>
      <Field label="Prazo do frete a receber (dias)">
        <Input name="dueDays" type="number" min={0} max={365} defaultValue={s.dueDays} />
      </Field>
      {!simples && (
        <>
          <Field label="ICMS padrão (CST)">
            <Select name="icmsCst" defaultValue={s.icmsCst} options={Object.entries(cstLabels).filter(([k]) => k !== "SN").map(([value, label]) => ({ value, label }))} />
          </Field>
          <Field label="Alíquota do ICMS (%)">
            <Input name="icmsRate" inputMode="decimal" defaultValue={(s.icmsRateBps / 100).toString().replace(".", ",")} />
          </Field>
          <Field label="Redução da base (%)" hint="Só para CST 20 ou 90">
            <Input name="icmsRed" inputMode="decimal" defaultValue={(s.icmsRedBps / 100).toString().replace(".", ",")} />
          </Field>
        </>
      )}
      <div className="flex items-end">
        <Button type="submit" size="sm">Salvar</Button>
      </div>
    </ActionForm>
  );
}

interface Party {
  id: string;
  label: string;
}

export function NewCteForm({ parties, dueDate }: { parties: Party[]; dueDate: string }) {
  const [comps, setComps] = useState(1);
  const opts = parties.map((p) => ({ value: p.id, label: p.label }));
  return (
    <ActionForm action={createCteAction} className="space-y-5">
      <section className="grid gap-3 md:grid-cols-3">
        <h2 className="font-semibold md:col-span-3">1. Quem envia, quem recebe e quem paga o frete</h2>
        <Field label="Remetente (de onde sai a carga)" required>
          <Select name="senderId" required placeholder="Escolha no cadastro de clientes" options={opts} />
        </Field>
        <Field label="Destinatário (para onde vai)" required>
          <Select name="recipientId" required placeholder="Escolha no cadastro de clientes" options={opts} />
        </Field>
        <Field label="Quem paga o frete (tomador)" required>
          <Select name="taker" defaultValue="0" options={[{ value: "0", label: "Remetente (CIF)" }, { value: "3", label: "Destinatário (FOB)" }]} />
        </Field>
        <p className="text-xs text-slate-500 md:col-span-3">Origem e destino da viagem vêm do endereço principal de cada um (com o código IBGE do município).</p>
      </section>

      <section className="grid gap-3 md:grid-cols-3">
        <h2 className="font-semibold md:col-span-3">2. Valor do frete</h2>
        <Field label="Valor total do frete" required>
          <MoneyInput name="serviceTotal" required />
        </Field>
        <Field label="Vencimento do título a receber">
          <Input name="dueDate" type="date" defaultValue={dueDate} />
        </Field>
        <div />
        <details className="rounded-lg border p-3 md:col-span-3">
          <summary className="cursor-pointer text-sm font-semibold">Opcional: separar o frete em componentes (frete peso, pedágio…)</summary>
          <div className="mt-3 space-y-2">
            {Array.from({ length: comps }, (_, i) => (
              <div key={i} className="flex gap-2">
                <Input name="compName" placeholder="Nome (ex.: PEDAGIO)" maxLength={15} className="w-56 uppercase" />
                <MoneyInput name="compValue" defaultValue={null} />
              </div>
            ))}
            {comps < 10 && <Button type="button" size="sm" onClick={() => setComps((c) => c + 1)}>Mais um componente</Button>}
            <p className="text-xs text-slate-500">A soma dos componentes precisa dar o valor total do frete. Sem componentes, vai um só: FRETE.</p>
          </div>
        </details>
      </section>

      <section className="grid gap-3 md:grid-cols-4">
        <h2 className="font-semibold md:col-span-4">3. Carga</h2>
        <Field label="Chaves das NF-e da carga" required className="md:col-span-4" hint="Cole as chaves de 44 dígitos, uma por linha (pode ler com o leitor de código de barras do DANFE)">
          <Textarea name="nfeKeys" rows={3} required />
        </Field>
        <Field label="Produto predominante" required>
          <Input name="product" required maxLength={60} />
        </Field>
        <Field label="Valor da carga" required>
          <MoneyInput name="cargoValue" required />
        </Field>
        <Field label="Peso bruto (kg)" required>
          <QtyInput name="weightMilli" defaultValue={0} decimals={3} ariaLabel="Peso bruto em kg" />
        </Field>
        <Field label="Volumes — opcional">
          <Input name="volumes" type="number" min={1} />
        </Field>
      </section>

      <details className="rounded-lg border p-3">
        <summary className="cursor-pointer font-semibold">4. Opcional: CFOP e observações</summary>
        <div className="mt-3 grid gap-3 md:grid-cols-3">
          <Field label="CFOP" hint="Padrão: 5353 dentro da UF, 6353 entre UFs">
            <Input name="cfop" inputMode="numeric" maxLength={4} />
          </Field>
          <Field label="Observações" className="md:col-span-2">
            <Textarea name="observations" rows={2} maxLength={1500} />
          </Field>
        </div>
      </details>

      <Button type="submit" variant="primary">Criar rascunho</Button>
    </ActionForm>
  );
}

export function CteIssueButtons({ id, status }: { id: string; status: string }) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      {(status === "draft" || status === "rejected") && (
        <ActionForm action={issueCteAction.bind(null, id)} confirm="Emitir este CT-e agora?">
          <Button type="submit" variant="primary">Emitir CT-e</Button>
        </ActionForm>
      )}
      {(status === "unknown" || status === "rejected") && (
        <ActionForm action={consultCteAction.bind(null, id)}>
          <Button type="submit">Consultar na SEFAZ</Button>
        </ActionForm>
      )}
      {(status === "draft" || status === "rejected") && (
        <ActionForm action={discardCteAction.bind(null, id)} confirm="Descartar este rascunho? As NF-e ficam livres para outro CT-e." className="flex items-end gap-2">
          <Input name="reason" placeholder="Motivo (opcional)" maxLength={300} className="w-48" />
          <Button type="submit" variant="danger">Descartar</Button>
        </ActionForm>
      )}
    </div>
  );
}

export function CteCancelForm({ id }: { id: string }) {
  return (
    <ActionForm action={cancelCteAction.bind(null, id)} confirm="Cancelar o CT-e? Só é possível em até 7 dias e se ele não estiver em um MDF-e. O título a receber do frete também é cancelado." className="flex flex-wrap items-end gap-2">
      <Field label="Motivo do cancelamento (15 a 255 letras)">
        <Input name="reason" required minLength={15} maxLength={255} className="w-80" />
      </Field>
      <Button type="submit" variant="danger">Cancelar CT-e</Button>
    </ActionForm>
  );
}

export function RetryTitleButton({ id }: { id: string }) {
  return (
    <ActionForm action={retryCteTitleAction.bind(null, id)}>
      <Button type="submit" size="sm">Gerar o título de novo</Button>
    </ActionForm>
  );
}
