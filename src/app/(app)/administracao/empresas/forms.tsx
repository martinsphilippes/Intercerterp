"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Field, Input, Select, Textarea, FormGrid, FormSection, Checkbox } from "@/components/ui/form";
import { Notice } from "@/components/ui/empty";
import { CONTRACTABLE, MODULES_CATALOG } from "@/lib/modules/catalog";
import { dependentsOf, transitiveRequires } from "@/lib/modules/graph";
import { saveCompanyAction, saveBranchAction, setCompanyUsersAction } from "./actions";

type Opt = { value: string; label: string };

function AddressFields({ a, ufs }: { a: Record<string, any>; ufs: string[] }) {
  return (
    <FormGrid cols={6}>
      <Field label="CEP"><Input name="zip" defaultValue={a.zip ?? ""} inputMode="numeric" maxLength={9} /></Field>
      <Field label="Logradouro" className="sm:col-span-2 lg:col-span-3"><Input name="street" defaultValue={a.street ?? ""} /></Field>
      <Field label="Número"><Input name="number" defaultValue={a.number ?? ""} /></Field>
      <Field label="Complemento"><Input name="complement" defaultValue={a.complement ?? ""} /></Field>
      <Field label="Bairro" className="lg:col-span-2"><Input name="district" defaultValue={a.district ?? ""} /></Field>
      <Field label="Município" className="lg:col-span-2"><Input name="cityName" defaultValue={a.cityName ?? ""} /></Field>
      <Field label="UF"><Select name="uf" defaultValue={a.uf ?? ""} placeholder="—" options={ufs.map((u) => ({ value: u, label: u }))} /></Field>
      <Field label="Município (IBGE)" hint="7 dígitos — exigido na NF-e."><Input name="cityCode" defaultValue={a.cityCode ?? ""} inputMode="numeric" maxLength={7} /></Field>
    </FormGrid>
  );
}

/** Escolha obrigatória dos módulos na criação (§92): nada vem marcado; marcar leva junto o que o módulo exige. */
function ModuleChoiceSection({ kind, allowNone }: { kind: string; allowNone: boolean }) {
  const [choice, setChoice] = useState<"" | "modules" | "none">("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const options = CONTRACTABLE.filter((m) => m.kinds.includes(kind as "retail"));
  const toggle = (key: string, on: boolean) => {
    const next = new Set(picked);
    if (on) for (const k of [key, ...transitiveRequires(MODULES_CATALOG, key)]) next.add(k);
    else for (const k of [key, ...dependentsOf(MODULES_CATALOG, key)]) next.delete(k);
    setPicked(next);
  };
  return (
    <FormSection title="Módulos contratados" description="Escolha obrigatória: a empresa nasce só com o que for marcado aqui. O Interos pode alterar depois.">
      <div className="space-y-2" role="radiogroup" aria-label="Controle de módulos">
        <label className="flex items-start gap-2 text-sm">
          <input type="radio" name="moduleChoice" value="modules" required checked={choice === "modules"} onChange={() => setChoice("modules")} className="mt-1" />
          <span><strong>Escolher os módulos</strong> <span className="text-muted">(com controle de módulos)</span></span>
        </label>
        {allowNone && (
          <label className="flex items-start gap-2 text-sm">
            <input type="radio" name="moduleChoice" value="none" required checked={choice === "none"} onChange={() => setChoice("none")} className="mt-1" />
            <span><strong>Sem controle de módulos</strong> <span className="text-muted">(só o administrador da plataforma; exige motivo e fica no histórico)</span></span>
          </label>
        )}
      </div>
      {choice === "none" && (
        <div className="mt-4 space-y-3">
          <Notice tone="warn">A empresa terá acesso a todas as telas, contratadas ou não.</Notice>
          <Field label="Motivo" required hint="Ao menos 10 caracteres."><Textarea name="noControlReason" required minLength={10} maxLength={400} /></Field>
        </div>
      )}
      {choice === "modules" && (
        <div className="mt-4 space-y-3">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span>{picked.size} de {options.length} marcados</span>
            <button type="button" className="text-brand-700 underline" onClick={() => setPicked(new Set(options.map((m) => m.key)))}>Marcar todos</button>
            <button type="button" className="text-brand-700 underline" onClick={() => setPicked(new Set())}>Desmarcar todos</button>
          </div>
          <p className="text-xs text-muted">Ao marcar um módulo, o que ele exige é marcado junto. Ao desmarcar, sai também o que depende dele.</p>
          <div className="grid gap-1 sm:grid-cols-2">
            {options.map((m) => (
              <label key={m.key} className="flex items-start gap-2 text-sm">
                <input type="checkbox" name="modules" value={m.key} checked={picked.has(m.key)} onChange={(e) => toggle(m.key, e.target.checked)} className="mt-1" />
                <span>
                  {m.name}
                  {m.parent ? <span className="text-muted"> · função de {CONTRACTABLE.find((p) => p.key === m.parent)?.name ?? m.parent}</span> : null}
                </span>
              </label>
            ))}
          </div>
        </div>
      )}
    </FormSection>
  );
}

export function CompanyForm({ company, regimes, crts, ufs, platformAdmin }: { company?: Record<string, any> | null; regimes: Array<Opt & { crt: string }>; crts: Opt[]; ufs: string[]; /** pode criar sem controle de módulos */ platformAdmin?: boolean }) {
  const c = company ?? {};
  const [regime, setRegime] = useState<string>(c.regime ?? "simples");
  const [kind, setKind] = useState<string>(c.kind ?? "retail");
  const [crt, setCrt] = useState<string>(c.crt ?? regimes.find((r) => r.value === (c.regime ?? "simples"))?.crt ?? "1");
  return (
    <ActionForm action={saveCompanyAction} className="space-y-5">
      {({ pending, error }) => (
        <>
          {c.id && <input type="hidden" name="id" value={c.id} />}
          <FormSection title="Identificação">
            <FormGrid cols={4}>
              <Field label="Razão social" required className="sm:col-span-2"><Input name="name" required defaultValue={c.name ?? ""} /></Field>
              <Field label="Nome fantasia" className="sm:col-span-2"><Input name="tradeName" defaultValue={c.tradeName ?? ""} /></Field>
              <Field label="CNPJ" hint="Único no sistema."><Input name="cnpj" defaultValue={c.cnpj ?? ""} inputMode="numeric" /></Field>
              {!c.id && <Field label="Nome da filial matriz"><Input name="branchName" defaultValue="Matriz" /></Field>}
              {!c.id && (
                <Field label="Tipo de empresa" hint="Define a parametrização inicial e o menu. Não muda depois.">
                  <Select name="kind" value={kind} onChange={(e) => setKind(e.target.value)} options={[{ value: "retail", label: "Empresa operacional (comércio, serviços)" }, { value: "accounting", label: "Escritório contábil (carteira de clientes)" }, { value: "certification", label: "Parceiro da rede de certificação" }]} />
                </Field>
              )}
            </FormGrid>
          </FormSection>
          <FormSection title="Contatos">
            <FormGrid cols={3}>
              <Field label="E-mail"><Input name="email" type="email" defaultValue={c.email ?? ""} /></Field>
              <Field label="Telefone"><Input name="phone" defaultValue={c.phone ?? ""} inputMode="tel" /></Field>
            </FormGrid>
          </FormSection>
          <FormSection title="Endereço (sede)">
            <AddressFields a={c.address ?? {}} ufs={ufs} />
          </FormSection>
          <FormSection title="Dados fiscais" description="Usados na emissão de documentos novos; documentos já emitidos mantêm os dados da época.">
            <FormGrid cols={4}>
              <Field label="Inscrição estadual" hint="Use ISENTO quando aplicável."><Input name="ie" defaultValue={c.ie ?? ""} /></Field>
              <Field label="Inscrição municipal"><Input name="im" defaultValue={c.im ?? ""} /></Field>
              <Field label="Regime tributário">
                <Select
                  name="regime"
                  value={regime}
                  onChange={(e) => {
                    setRegime(e.target.value);
                    setCrt(regimes.find((r) => r.value === e.target.value)?.crt ?? crt);
                  }}
                  options={regimes}
                />
              </Field>
              <Field label="CRT"><Select name="crt" value={crt} onChange={(e) => setCrt(e.target.value)} options={crts} /></Field>
              <Field label="CNAE principal" hint="7 dígitos."><Input name="cnae" defaultValue={c.cnae ?? ""} inputMode="numeric" /></Field>
            </FormGrid>
            <Field label="Observações" className="mt-4"><Textarea name="notes" defaultValue={c.notes ?? ""} /></Field>
          </FormSection>
          {!c.id && (
            <ModuleChoiceSection key={kind} kind={kind} allowNone={Boolean(platformAdmin)} />
          )}
          {!c.id && kind === "accounting" && <Notice tone="info">Escritório contábil: ao salvar, são criados a unidade matriz, os perfis do escritório (sócio, gestor, analista, financeiro), os departamentos (fiscal, contábil, pessoal, societário, BPO), contas caixa/banco, meios de recebimento de honorários e categorias financeiras. A carteira de clientes fica em Gestão contábil.</Notice>}
          {!c.id && kind === "certification" && <Notice tone="info">Parceiro da rede de certificação: ao salvar, são criados a unidade matriz, os perfis do parceiro (administrador, gestor, vendedor, financeiro), contas caixa/banco, meios de recebimento e categorias financeiras de certificação. O lugar na rede (Master, Regional ou Revenda) é definido em Rede de certificação › Novo parceiro — prefira cadastrar por lá.</Notice>}
          {!c.id && kind === "retail" && <Notice tone="info">Ao salvar, são criados a filial matriz, depósitos (principal e avarias), perfis padrão, tabela de preço Varejo, contas caixa/banco, meios e condições de pagamento e categorias financeiras. A configuração fiscal fica pendente.</Notice>}
          {error && <Notice tone="bad">{error}</Notice>}
          <div className="sticky bottom-0 z-10 -mx-1 flex justify-end gap-2 border-t border-line bg-canvas/95 px-1 py-3 backdrop-blur">
            <SubmitButton pending={pending}>{c.id ? "Salvar empresa" : "Criar empresa"}</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function BranchForm({
  branch,
  companyId,
  warehouses,
  priceTables,
  timezone,
  ufs,
  users,
}: {
  branch?: Record<string, any> | null;
  companyId: string;
  warehouses: Opt[];
  priceTables: Opt[];
  /** fuso único da instalação (somente leitura) */
  timezone: string;
  ufs: string[];
  users: Opt[];
}) {
  const b = branch ?? {};
  return (
    <ActionForm action={saveBranchAction} className="space-y-5">
      {({ pending, error }) => (
        <>
          {b.id && <input type="hidden" name="id" value={b.id} />}
          <input type="hidden" name="companyId" value={companyId} />
          <FormSection title="Identificação e contatos">
            <FormGrid cols={4}>
              <Field label="Código" required hint="Ex.: 01, 02 — único na empresa."><Input name="code" required defaultValue={b.code ?? ""} maxLength={20} /></Field>
              <Field label="Nome da filial" required className="sm:col-span-2 lg:col-span-3"><Input name="name" required defaultValue={b.name ?? ""} /></Field>
              <Field label="CNPJ da filial"><Input name="cnpj" defaultValue={b.cnpj ?? ""} inputMode="numeric" /></Field>
              <Field label="Inscrição estadual"><Input name="ie" defaultValue={b.ie ?? ""} /></Field>
              <Field label="Inscrição municipal"><Input name="im" defaultValue={b.im ?? ""} /></Field>
              <Field label="Telefone"><Input name="phone" defaultValue={b.phone ?? ""} inputMode="tel" /></Field>
              <Field label="E-mail"><Input name="email" type="email" defaultValue={b.email ?? ""} /></Field>
              <Field label="Responsável pela unidade"><Select name="managerUserId" defaultValue={b.managerUserId ?? ""} options={users} placeholder="—" /></Field>
            </FormGrid>
          </FormSection>
          <FormSection title="Endereço">
            <AddressFields a={b.address ?? { uf: b.uf, cityName: b.cityName, cityCode: b.cityCode }} ufs={ufs} />
          </FormSection>
          <FormSection title="Parametrização da unidade" description="Usada pelo PDV, preços e relatórios desta filial.">
            <FormGrid cols={3}>
              <Field label="Tabela de preço padrão">
                <Select name="defaultPriceTableId" defaultValue={b.defaultPriceTableId ?? ""} options={priceTables} placeholder="Tabela padrão da empresa" />
              </Field>
              {b.id ? (
                <Field label="Depósito padrão" hint="Origem do estoque nas vendas (salvo configuração do terminal).">
                  <Select name="defaultWarehouseId" defaultValue={b.defaultWarehouseId ?? ""} options={warehouses} />
                </Field>
              ) : (
                <Field label="Depósito padrão"><p className="pt-2 text-sm text-slate-500">“Depósito principal”, criado com a filial.</p></Field>
              )}
              <Field label="Fuso horário" hint="Único para toda a instalação: alterado pelo responsável técnico na variável APP_TIMEZONE do servidor.">
                <p className="pt-2 text-sm text-slate-700">{timezone.replace("America/", "").replace("_", " ")} <span className="text-xs text-slate-500">({timezone})</span></p>
              </Field>
            </FormGrid>
          </FormSection>
          {error && <Notice tone="bad">{error}</Notice>}
          <div className="sticky bottom-0 z-10 -mx-1 flex justify-end gap-2 border-t border-line bg-canvas/95 px-1 py-3 backdrop-blur">
            <SubmitButton pending={pending}>{b.id ? "Salvar filial" : "Criar filial"}</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function CompanyUsersForm({ companyId, users, disabled }: { companyId: string; users: Array<{ id: string; name: string; email: string; linked: boolean; isAdmin: boolean; status: string; self?: boolean; noRole?: boolean }>; disabled?: boolean }) {
  return (
    <ActionForm action={setCompanyUsersAction} className="space-y-3">
      {({ pending, error }) => (
        <fieldset disabled={disabled} className="space-y-3">
          <input type="hidden" name="companyId" value={companyId} />
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {users.map((u) => (
              <div key={u.id} className="rounded-md border border-line px-3 py-2">
                {u.isAdmin ? (
                  <p className="text-sm">
                    {u.name} <span className="text-xs text-slate-500">— administrador (todas as empresas)</span>
                  </p>
                ) : u.self ? (
                  <p className="text-sm">
                    {u.name} <span className="block text-xs text-slate-500">você — {u.linked ? "vinculado" : "não vinculado"} (o próprio vínculo é alterado por outro gestor)</span>
                  </p>
                ) : (
                  <Checkbox
                    name="userIds"
                    value={u.id}
                    defaultChecked={u.linked}
                    label={
                      <span>
                        {u.name} <span className="block text-xs text-slate-500">{u.email}{u.status !== "active" ? ` · ${u.status}` : ""}</span>
                        {u.noRole && <span className="block text-xs text-amber-700">Sem perfil nesta empresa: não acessa nenhum módulo aqui até o perfil ser definido no cadastro do usuário.</span>}
                      </span>
                    }
                  />
                )}
              </div>
            ))}
          </div>
          {error && <Notice tone="bad">{error}</Notice>}
          {!disabled && (
            <div className="flex justify-end">
              <SubmitButton pending={pending}>Salvar vínculos</SubmitButton>
            </div>
          )}
        </fieldset>
      )}
    </ActionForm>
  );
}
