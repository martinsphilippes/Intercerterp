import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState, Notice } from "@/components/ui/empty";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Field, FormGrid, Input, Select } from "@/components/ui/form";
import { can, canDo } from "@/lib/permissions";
import { formatMoney } from "@/lib/money";
import { today } from "@/lib/dates";
import { lookups, nameMap } from "@/lib/server/lookups";
import { listRecurring, recurringPending } from "@/domain/finance-plus";
import { generateRecurringAction, saveRecurringAction, setRecurringActiveAction } from "./actions";

export const metadata = { title: "Cobranças recorrentes" };
export const dynamic = "force-dynamic";

const monthLabel = (m: string | null | undefined) => (m ? `${m.slice(5)}/${m.slice(0, 4)}` : "—");

/** 18.07 — cobranças e despesas que se repetem todo mês (mensalidades, aluguel, contratos). */
export default async function Page() {
  const s = await requireSession("finance");
  const crumbs = [{ label: "Financeiro" }, { label: "Cobranças recorrentes" }];
  const title = "Cobranças recorrentes";
  if (!canDo(s.user, "finance.recurring")) return <><PageHeader title={title} crumbs={crumbs} /><Notice tone="warn" title="Sem permissão">Peça a permissão “Cobranças recorrentes (criar, encerrar e gerar o mês)”.</Notice></>;
  const month = today().slice(0, 7);
  const [rows, pending, cats, ccs, catMap] = await Promise.all([listRecurring(s.ctx), recurringPending(s.ctx, month), lookups.finCategories(s.ctx), lookups.costCenters(s.ctx), nameMap(s.ctx, "fin_categories")]);
  const canEdit = can(s.user, "finance", "edit") && Boolean(s.ctx.branchId);
  const active = rows.filter((r) => r.active !== false);
  const monthlyIn = active.filter((r) => r.kind === "receivable").reduce((a, r) => a + r.amount, 0);
  const monthlyOut = active.filter((r) => r.kind === "payable").reduce((a, r) => a + r.amount, 0);
  return (
    <>
      <PageHeader title={title} crumbs={crumbs} description="Mensalidades, contratos, aluguel e outras contas que se repetem. Todo mês, um clique gera os títulos em contas a receber e a pagar — gerar de novo nunca duplica." />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Modelos ativos" value={active.length} />
        <Stat label="A receber por mês" value={formatMoney(monthlyIn)} tone="good" />
        <Stat label="A pagar por mês" value={formatMoney(monthlyOut)} tone="warn" />
        <Stat label={`Falta gerar em ${monthLabel(month)}`} value={pending.length} tone={pending.length ? "warn" : "good"} />
      </div>
      {!s.ctx.branchId && <div className="mb-4"><Notice tone="info" title="Somente consulta">Para criar modelos e gerar o mês, escolha uma filial no topo da tela.</Notice></div>}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Gerar títulos do mês" description="Cria o título de cada modelo ativo da filial. O que já foi gerado é pulado.">
          <ActionForm action={generateRecurringAction} className="space-y-3">
            <Field label="Mês"><Input type="month" name="month" defaultValue={month} required disabled={!canEdit} /></Field>
            <Button type="submit" variant="primary" disabled={!canEdit}>Gerar títulos</Button>
          </ActionForm>
        </Card>
        <Card title="Nova cobrança recorrente" className="lg:col-span-2">
          <ActionForm action={saveRecurringAction.bind(null, null)} className="space-y-3" resetOnSuccess>
            <fieldset disabled={!canEdit} className="space-y-3">
              <FormGrid cols={3}>
                <Field label="Tipo" required><Select name="kind" options={[{ value: "receivable", label: "A receber" }, { value: "payable", label: "A pagar" }]} defaultValue="receivable" /></Field>
                <Field label="Cliente ou fornecedor" required><Input name="partyName" maxLength={200} required /></Field>
                <Field label="Descrição" required><Input name="description" maxLength={200} placeholder="Ex.: Mensalidade do contrato" required /></Field>
                <Field label="Valor mensal (R$)" required><Input name="amount" inputMode="decimal" required /></Field>
                <Field label="Dia do vencimento" hint="1 a 28" required><Input name="dueDay" type="number" min={1} max={28} defaultValue={10} required /></Field>
                <Field label="Mês de início" required><Input name="startMonth" type="month" defaultValue={month} required /></Field>
                <Field label="Mês final" hint="Vazio = sem fim"><Input name="endMonth" type="month" /></Field>
                <Field label="Categoria"><Select name="categoryId" options={cats} placeholder="—" /></Field>
                <Field label="Centro de custo"><Select name="costCenterId" options={ccs} placeholder="—" /></Field>
              </FormGrid>
              <div className="flex justify-end"><Button type="submit" variant="primary">Criar</Button></div>
            </fieldset>
          </ActionForm>
        </Card>
      </div>
      <Card title="Modelos" className="mt-4" bodyClass="p-0">
        {rows.length === 0 ? <EmptyState title="Nenhuma cobrança recorrente" description="Crie a primeira acima." /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr><th className="px-3 py-2">Descrição</th><th className="px-3 py-2">Tipo</th><th className="px-3 py-2 text-right">Valor</th><th className="px-3 py-2">Vence dia</th><th className="px-3 py-2">Vigência</th><th className="px-3 py-2">Último mês gerado</th><th className="px-3 py-2">Situação</th><th className="px-3 py-2" /></tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="px-3 py-2"><div className="font-medium">{r.description}</div><div className="text-xs text-slate-500">{r.partyName}{r.categoryId ? ` · ${catMap.get(r.categoryId) ?? ""}` : ""}</div></td>
                    <td className="px-3 py-2">{r.kind === "receivable" ? <Badge tone="good">A receber</Badge> : <Badge tone="warn">A pagar</Badge>}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatMoney(r.amount)}</td>
                    <td className="px-3 py-2">{r.dueDay}</td>
                    <td className="px-3 py-2">{monthLabel(r.startMonth)} a {r.endMonth ? monthLabel(r.endMonth) : "sem fim"}</td>
                    <td className="px-3 py-2">{monthLabel(r.lastMonth)}</td>
                    <td className="px-3 py-2">{r.active === false ? <Badge tone="neutral">Encerrada</Badge> : <Badge tone="info">Ativa</Badge>}</td>
                    <td className="px-3 py-2">
                      {can(s.user, "finance", "edit") && (r.active === false ? (
                        <ActionForm action={setRecurringActiveAction.bind(null, r.id, true)}><Button type="submit" size="sm">Reativar</Button></ActionForm>
                      ) : (
                        <ActionForm action={setRecurringActiveAction.bind(null, r.id, false)} className="flex gap-2" confirm="Encerrar esta cobrança? Os títulos já gerados continuam valendo.">
                          <Input name="reason" placeholder="Motivo" className="w-32" required minLength={5} />
                          <Button type="submit" size="sm">Encerrar</Button>
                        </ActionForm>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
