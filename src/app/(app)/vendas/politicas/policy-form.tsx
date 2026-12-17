"use client";

import Link from "@/components/ui/link";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Checkbox, Field, FormGrid, Input, Select, Textarea } from "@/components/ui/form";
import { Notice } from "@/components/ui/empty";
import { buttonClass } from "@/components/ui/button";
import { savePolicyAction, setCustomerPolicyAction } from "./actions";

type Opt = { value: string; label: string };

export interface PolicyFormValue {
  id: string;
  name: string;
  maxDiscountBps: number | null;
  allowedMethodKinds: string[];
  minTotal: number | null;
  notes: string | null;
  active: boolean;
}

/** Cadastro/edição de política comercial (06.23). */
export function PolicyForm({ policy, methods }: { policy?: PolicyFormValue | null; methods: Opt[] }) {
  return (
    <ActionForm action={savePolicyAction} className="space-y-4" resetOnSuccess={!policy}>
      {({ pending, error }) => (
        <>
          {policy?.id && <input type="hidden" name="id" value={policy.id} />}
          <FormGrid cols={2}>
            <Field label="Nome" required htmlFor="pol-name" className="sm:col-span-2">
              <Input id="pol-name" name="name" required minLength={2} maxLength={120} defaultValue={policy?.name ?? ""} placeholder="Ex.: Atacado, Construtoras" />
            </Field>
            <Field label="Desconto manual máximo (%)" htmlFor="pol-disc" hint="Vazio = sem limite próprio. Promoções automáticas não contam.">
              <Input id="pol-disc" name="maxDiscountPct" type="number" min={0} max={100} step={0.01} inputMode="decimal" defaultValue={policy?.maxDiscountBps == null ? "" : String(policy.maxDiscountBps / 100)} />
            </Field>
            <Field label="Pedido mínimo (R$)" htmlFor="pol-min" hint="Vazio = sem mínimo.">
              <Input id="pol-min" name="minTotal" inputMode="decimal" defaultValue={policy?.minTotal ? (policy.minTotal / 100).toFixed(2).replace(".", ",") : ""} />
            </Field>
          </FormGrid>
          <fieldset className="space-y-1">
            <legend className="text-sm font-medium text-ink">Formas de pagamento aceitas</legend>
            <p className="text-xs text-slate-500">Nenhuma marcada = todas aceitas.</p>
            <div className="grid grid-cols-2 gap-1">
              {methods.map((m) => (
                <Checkbox key={m.value} name="methods" value={m.value} label={m.label} defaultChecked={policy?.allowedMethodKinds.includes(m.value)} />
              ))}
            </div>
          </fieldset>
          <Field label="Observações" htmlFor="pol-notes">
            <Textarea id="pol-notes" name="notes" maxLength={500} rows={2} defaultValue={policy?.notes ?? ""} />
          </Field>
          {policy && (
            <Field label="Situação" htmlFor="pol-active">
              <Select id="pol-active" name="active" defaultValue={policy.active ? "1" : "0"} options={[{ value: "1", label: "Ativa" }, { value: "0", label: "Inativa (deixa de valer para os clientes)" }]} />
            </Field>
          )}
          {error && <Notice tone="bad">{error}</Notice>}
          <div className="flex flex-wrap justify-end gap-2">
            {policy && (
              <Link href="/vendas/politicas" className={buttonClass("ghost")}>
                Cancelar edição
              </Link>
            )}
            <SubmitButton pending={pending}>{policy ? "Salvar" : "Cadastrar política"}</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

/** Vínculo da política no cadastro do cliente (06.23). */
export function CustomerPolicyForm({ customerId, current, policies }: { customerId: string; current: string | null; policies: Opt[] }) {
  return (
    <ActionForm action={setCustomerPolicyAction.bind(null, customerId)} className="flex flex-wrap items-end gap-2">
      {({ pending, error }) => (
        <>
          <Field label="Política comercial" htmlFor="cust-policy" className="min-w-0 flex-1">
            <Select id="cust-policy" name="policyId" defaultValue={current ?? ""} options={[{ value: "", label: "Sem política (venda livre)" }, ...policies]} />
          </Field>
          <SubmitButton pending={pending} variant="secondary">Salvar</SubmitButton>
          {error && <Notice tone="bad">{error}</Notice>}
        </>
      )}
    </ActionForm>
  );
}
