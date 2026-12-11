"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Field, Input, Select } from "@/components/ui/form";
import { Notice } from "@/components/ui/empty";
import { Button } from "@/components/ui/button";
import { saveAttributeRolesAction } from "./actions";

type Attr = "jobTitle" | "department" | "jobFunction";
interface Rule {
  attribute: Attr;
  value: string;
  roleId: string;
}
const ATTRS: { value: Attr; label: string }[] = [
  { value: "jobTitle", label: "Cargo" },
  { value: "department", label: "Departamento" },
  { value: "jobFunction", label: "Função" },
];

/** Editor das regras "atributo → perfil": a primeira que casar aplica o perfil quando nenhum é escolhido no cadastro. */
export function AttributeRolesForm({ rules, roles, matches, readOnly }: { rules: Rule[]; roles: { value: string; label: string }[]; matches: number[]; readOnly: boolean }) {
  const [rows, setRows] = useState<Rule[]>(rules.length ? rules : []);
  const set = (i: number, patch: Partial<Rule>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const move = (i: number, d: -1 | 1) => setRows((r) => {
    const j = i + d;
    if (j < 0 || j >= r.length) return r;
    const n = [...r];
    [n[i], n[j]] = [n[j], n[i]];
    return n;
  });
  return (
    <ActionForm action={saveAttributeRolesAction} className="space-y-3">
      {({ pending, error }) => (
        <>
          <input type="hidden" name="rules" value={JSON.stringify(rows)} />
          {!rows.length && <p className="text-sm text-slate-500">Nenhuma regra. O perfil continua sendo escolhido no cadastro de cada usuário.</p>}
          {rows.map((r, i) => (
            <div key={i} className="grid items-end gap-2 sm:grid-cols-[9rem_1fr_1fr_auto]">
              <Field label={i === 0 ? "Atributo" : undefined}>
                <Select value={r.attribute} disabled={readOnly} onChange={(e) => set(i, { attribute: e.target.value as Attr })} options={ATTRS} />
              </Field>
              <Field label={i === 0 ? "Valor" : undefined} hint={matches[i] != null ? `${matches[i]} usuário(s) com este valor hoje` : undefined}>
                <Input value={r.value} disabled={readOnly} maxLength={120} placeholder="Ex.: Operador de caixa" onChange={(e) => set(i, { value: e.target.value })} />
              </Field>
              <Field label={i === 0 ? "Perfil aplicado" : undefined}>
                <Select value={r.roleId} disabled={readOnly} onChange={(e) => set(i, { roleId: e.target.value })} options={[{ value: "", label: "Escolha o perfil" }, ...roles]} />
              </Field>
              {!readOnly && (
                <div className="flex gap-1 pb-1">
                  <Button type="button" variant="ghost" size="sm" onClick={() => move(i, -1)} aria-label="Subir prioridade">↑</Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => move(i, 1)} aria-label="Descer prioridade">↓</Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setRows((x) => x.filter((_, j) => j !== i))} aria-label="Remover regra">Remover</Button>
                </div>
              )}
            </div>
          ))}
          {!readOnly && (
            <div className="flex flex-wrap items-end gap-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => setRows((x) => [...x, { attribute: "jobTitle", value: "", roleId: "" }])}>Adicionar regra</Button>
              <Field label="Motivo da alteração (opcional)" className="min-w-64 flex-1">
                <Input name="reason" maxLength={300} />
              </Field>
              <SubmitButton pending={pending}>Salvar regras</SubmitButton>
            </div>
          )}
          {error && <Notice tone="bad">{error}</Notice>}
        </>
      )}
    </ActionForm>
  );
}
