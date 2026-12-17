import Link from "@/components/ui/link";
import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState, Notice } from "@/components/ui/empty";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Field, FormGrid, Input, Select } from "@/components/ui/form";
import { can, canDo } from "@/lib/permissions";
import { formatBps, formatMoney } from "@/lib/money";
import { addMonths, formatDate, today } from "@/lib/dates";
import { lookups } from "@/lib/server/lookups";
import { FINANCING_GROUP, finCategoriesOfGroup, interestCategoryOptions, listLoans } from "@/domain/finance-plus";
import { registerLoanAction } from "./actions";

export const metadata = { title: "Empréstimos e financiamentos" };
export const dynamic = "force-dynamic";

/** 18.32 — empréstimos e financiamentos: tabela Price ou SAC e parcelas em contas a pagar. */
export default async function Page() {
  const s = await requireSession("finance");
  const crumbs = [{ label: "Financeiro" }, { label: "Empréstimos e financiamentos" }];
  const title = "Empréstimos e financiamentos";
  if (!canDo(s.user, "finance.loans")) return <><PageHeader title={title} crumbs={crumbs} /><Notice tone="warn" title="Sem permissão">Peça a permissão “Registrar empréstimos e financiamentos”.</Notice></>;
  const [loans, accounts, expCats, finCats] = await Promise.all([listLoans(s.ctx), lookups.accounts(s.ctx), interestCategoryOptions(s.ctx), finCategoriesOfGroup(s.ctx, FINANCING_GROUP)]);
  const canEdit = can(s.user, "finance", "edit") && Boolean(s.ctx.branchId);
  const debt = loans.reduce((a, l) => a + l.principalOpen, 0);
  const interest = loans.reduce((a, l) => a + l.interestOpen, 0);
  return (
    <>
      <PageHeader title={title} crumbs={crumbs} description="Registre o contrato e o sistema calcula a tabela (Price ou SAC). Cada parcela vira dois títulos em contas a pagar — amortização e juros — com competência no vencimento: o DRE mostra só os juros (despesa financeira), mês a mês; o valor recebido e a amortização são financiamento — ficam fora do resultado e aparecem como atividade de financiamento no fluxo de caixa." />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-3">
        <Stat label="Contratos" value={loans.length} />
        <Stat label="Saldo devedor (principal)" value={formatMoney(debt)} tone={debt ? "warn" : "good"} />
        <Stat label="Juros a pagar" value={formatMoney(interest)} />
      </div>
      {!s.ctx.branchId && <div className="mb-4"><Notice tone="info" title="Somente consulta">Para registrar um contrato, escolha uma filial no topo da tela.</Notice></div>}
      <Card title="Novo empréstimo ou financiamento">
        <ActionForm action={registerLoanAction} className="space-y-3" resetOnSuccess confirm="Registrar o contrato? As parcelas serão lançadas em contas a pagar.">
          <fieldset disabled={!canEdit} className="space-y-3">
            <FormGrid cols={4}>
              <Field label="Banco ou credor" required><Input name="lender" maxLength={200} required /></Field>
              <Field label="Descrição"><Input name="description" maxLength={200} placeholder="Ex.: Capital de giro" /></Field>
              <Field label="Valor emprestado (R$)" required><Input name="principal" inputMode="decimal" required /></Field>
              <Field label="Taxa ao mês (%)" required><Input name="rate" inputMode="decimal" placeholder="1,99" required /></Field>
              <Field label="Parcelas" required><Input name="months" type="number" min={1} max={120} defaultValue={12} required /></Field>
              <Field label="Sistema" required><Select name="system" options={[{ value: "price", label: "Price (parcela fixa)" }, { value: "sac", label: "SAC (amortização fixa)" }]} defaultValue="price" /></Field>
              <Field label="Data do contrato"><Input name="contractDate" type="date" defaultValue={today()} /></Field>
              <Field label="Primeiro vencimento" required><Input name="firstDue" type="date" defaultValue={addMonths(today(), 1)} required /></Field>
              <Field label="Conta que recebeu o dinheiro" hint="Vazio = não lança a entrada"><Select name="accountId" options={accounts} placeholder="—" /></Field>
              <Field label="Categoria do principal" hint="Grupo Financiamento (fora do resultado). Vazio = “Empréstimos e financiamentos”, criada na 1ª vez"><Select name="principalCategoryId" options={finCats} placeholder="Automática" /></Field>
              <Field label="Categoria dos juros" hint="Ideal: Despesas financeiras"><Select name="interestCategoryId" options={expCats} placeholder="—" /></Field>
            </FormGrid>
            <div className="flex justify-end"><Button type="submit" variant="primary">Registrar</Button></div>
          </fieldset>
        </ActionForm>
      </Card>
      <Card title="Contratos" className="mt-4" bodyClass="p-0">
        {loans.length === 0 ? <EmptyState title="Nenhum empréstimo registrado" /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr><th className="px-3 py-2">Credor</th><th className="px-3 py-2">Contrato</th><th className="px-3 py-2 text-right">Valor</th><th className="px-3 py-2">Taxa / sistema</th><th className="px-3 py-2 text-right">Saldo devedor</th><th className="px-3 py-2 text-right">Juros a pagar</th><th className="px-3 py-2">Próxima parcela</th></tr>
              </thead>
              <tbody className="divide-y divide-line">
                {loans.map((l) => (
                  <tr key={l.id}>
                    <td className="px-3 py-2"><div className="font-medium">{l.lender}</div><div className="text-xs text-slate-500">{l.description}</div></td>
                    <td className="px-3 py-2">{formatDate(l.contractDate)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatMoney(l.principal)}</td>
                    <td className="px-3 py-2">{formatBps(l.monthlyRateBps)} a.m. · {l.system === "sac" ? "SAC" : "Price"} · {l.months}x</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatMoney(l.principalOpen)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatMoney(l.interestOpen)}</td>
                    <td className="px-3 py-2">{l.next ? `${formatDate(l.next.dueDate)} · ${formatMoney(l.next.amount)}` : <Badge tone="good">Quitado no prazo</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {loans[0] && (
        <Card title={`Tabela — ${loans[0].lender}`} className="mt-4" bodyClass="p-0">
          <div className="max-h-96 overflow-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Nº</th><th className="px-3 py-2">Vencimento</th><th className="px-3 py-2 text-right">Amortização</th><th className="px-3 py-2 text-right">Juros</th><th className="px-3 py-2 text-right">Parcela</th><th className="px-3 py-2 text-right">Saldo devedor</th><th className="px-3 py-2">Títulos</th></tr></thead>
              <tbody className="divide-y divide-line">
                {(loans[0].schedule as any[]).map((r) => (
                  <tr key={r.number}><td className="px-3 py-1.5">{r.number}</td><td className="px-3 py-1.5">{formatDate(r.dueDate)}</td><td className="px-3 py-1.5 text-right tabular-nums">{formatMoney(r.principal)}</td><td className="px-3 py-1.5 text-right tabular-nums">{formatMoney(r.interest)}</td><td className="px-3 py-1.5 text-right tabular-nums font-medium">{formatMoney(r.amount)}</td><td className="px-3 py-1.5 text-right tabular-nums">{formatMoney(r.balanceAfter)}</td><td className="px-3 py-1.5 text-xs">{(() => { const t = (loans[0].titleIds as any[] | undefined)?.find((x) => x.number === r.number); return t ? <>{t.principal && <Link className="text-brand-700 hover:underline" href={`/financeiro/pagar/${t.principal}`}>amortização</Link>}{t.interest && <> · <Link className="text-brand-700 hover:underline" href={`/financeiro/pagar/${t.interest}`}>juros</Link></>}</> : null; })()}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
}
