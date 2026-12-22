import { ActionButton, ActionForm } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, FormGrid, Input, Select } from "@/components/ui/form";
import { PageHeader } from "@/components/ui/page-header";
import { toLocalDate } from "@/lib/dates";
import { bySort, loadRows } from "@/domain/food/load";
import { safeTz, type Shift } from "@/domain/food/schedule";
import { BranchPicker } from "../_components/branch-picker";
import { WeekForm } from "../_components/week-form";
import { branchOf, foodPage } from "../_lib";
import { removeFoodSpecialDayAction, saveFoodSpecialDayAction } from "../actions";

export const metadata = { title: "Horários e feriados" };
export const dynamic = "force-dynamic";

const br = (d: unknown) => String(d).slice(0, 10).split("-").reverse().join("/");

export default async function Page({ searchParams }: { searchParams: Promise<{ filial?: string }> }) {
  const s = await foodPage("food.menu");
  const branch = branchOf(s, (await searchParams).filial);
  const rows = await loadRows(s.ctx.store, s.ctx.companyId);
  const on = (d: any) => d.active !== false;
  const tz = safeTz(branch.timezone);
  const today = toLocalDate(new Date(), tz);
  const sched = (type: string, owner: string | null, b: string | null) => rows.food_schedules.find((x) => on(x) && x.ownerType === type && (x.ownerId ?? null) === owner && (x.branchId ?? null) === b);
  const store = sched("store", null, branch.id);
  const days = rows.food_special_days.filter((d) => on(d) && (!d.branchId || d.branchId === branch.id) && String(d.date).slice(0, 10) >= today).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const everyBranch = s.user.isAdmin || !(s.user.branchIds ?? []).length;
  return (
    <>
      <PageHeader title="Horários e feriados" crumbs={[{ label: "Cardápio (Food)" }, { label: "Horários e feriados" }]} description="Horário que termina depois da meia-noite pertence ao dia em que começou: sexta das 18:00 às 02:00 vale até as 2h de sábado." />
      <BranchPicker branches={s.branches as any} current={branch.id} path="/cardapio/horarios" />
      <div className="space-y-4">
        <Card title={<>Horário de {branch.name} {!store && <Badge tone="warn">Sem horário: aparece fechada</Badge>}</>} description={`Fuso da filial: ${tz.replace("America/", "").replace(/_/g, " ")}`}>
          <WeekForm key={`${branch.id}${store?.updatedAt ?? ""}`} ownerType="store" branchId={branch.id} week={(store?.week as Shift[]) ?? []} emptyText="Fechado" />
        </Card>
        <Card title="Feriados e dias especiais" description="Fecha o dia ou troca o horário só naquela data. O da filial vale antes do geral.">
          <ul className="mb-4 divide-y divide-line">
            {!days.length && <li className="py-2 text-sm text-slate-500">Nenhum dia especial marcado.</li>}
            {days.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span><b>{br(d.date)}</b> · {d.closed ? "Fechado" : (d.shifts as Shift[]).map((x) => `${x.from}–${x.to}`).join(", ")}{d.reason ? ` · ${d.reason}` : ""} <Badge>{d.branchId ? branch.name : "Todas as filiais"}</Badge></span>
                {(d.branchId || everyBranch) && <ActionButton size="sm" action={removeFoodSpecialDayAction.bind(null, d.id)} label="Tirar" confirm={`Tirar o dia especial ${br(d.date)}?`} />}
              </li>
            ))}
          </ul>
          <ActionForm action={saveFoodSpecialDayAction} resetOnSuccess>
            <FormGrid cols={4}>
              <Field label="Data" required><Input type="date" name="date" min={today} required aria-label="Data" /></Field>
              <Field label="Vale para"><Select name="branchId" aria-label="Vale para" defaultValue={branch.id} options={[{ value: branch.id, label: branch.name }, ...(everyBranch ? [{ value: "", label: "Todas as filiais" }] : [])]} /></Field>
              <Field label="Nesse dia"><Select name="kind" aria-label="Nesse dia" options={[{ value: "closed", label: "Fechado" }, { value: "open", label: "Horário diferente" }]} /></Field>
              <Field label="Motivo"><Input name="reason" maxLength={200} placeholder="Ex.: Natal" aria-label="Motivo" /></Field>
              <Field label="Início (se abrir)"><Input type="time" name="from" aria-label="Início" /></Field>
              <Field label="Fim"><Input type="time" name="to" aria-label="Fim" /></Field>
              <Field label="2º início (opcional)"><Input type="time" name="from2" aria-label="Segundo início" /></Field>
              <Field label="2º fim"><Input type="time" name="to2" aria-label="Segundo fim" /></Field>
            </FormGrid>
            <div className="mt-3"><Button type="submit" variant="primary">Incluir dia</Button></div>
          </ActionForm>
        </Card>
        <Card title="Horário por categoria (opcional)" description="Só para categoria vendida em parte do dia, como o almoço. Vale em todas as filiais, cada uma no próprio fuso.">
          {rows.food_categories.filter(on).sort(bySort).map((c) => {
            const w = sched("category", c.id, null);
            const week = (w?.week as Shift[]) ?? [];
            return (
              <details key={c.id} className="border-b border-line py-2 last:border-0">
                <summary className="cursor-pointer py-1 text-sm font-medium text-ink">{c.name} <span className="font-normal text-slate-500">· {week.length ? "tem horário próprio" : "segue o horário da loja"}</span></summary>
                <WeekForm key={w?.updatedAt ?? "-"} ownerType="category" ownerId={c.id} week={week} emptyText="Segue o horário da loja" />
              </details>
            );
          })}
        </Card>
      </div>
    </>
  );
}
