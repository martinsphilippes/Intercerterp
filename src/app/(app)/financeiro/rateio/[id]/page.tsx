import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { Notice } from "@/components/ui/empty";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import { can, canDo } from "@/lib/permissions";
import { formatMoney } from "@/lib/money";
import { lookups, nameMap } from "@/lib/server/lookups";
import { setAllocationAction } from "./actions";

export const metadata = { title: "Rateio por centro de custo" };
export const dynamic = "force-dynamic";

/** 18.28 — divide um título entre vários centros de custo (percentuais somando 100%). */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession("finance");
  const { id } = await params;
  const t = await s.ctx.store.get("titles", id);
  if (!t || t.companyId !== s.ctx.companyId) notFound();
  const back = `/financeiro/${t.kind === "receivable" ? "receber" : "pagar"}/${t.id}`;
  const crumbs = [{ label: "Financeiro" }, { label: `Título nº ${t.number}`, href: back }, { label: "Rateio" }];
  if (!canDo(s.user, "finance.allocation")) return <><PageHeader title="Rateio por centro de custo" crumbs={crumbs} /><Notice tone="warn" title="Sem permissão">Peça a permissão “Ratear títulos entre centros de custo”.</Notice></>;
  const [ccs, ccNames] = await Promise.all([lookups.costCenters(s.ctx), nameMap(s.ctx, "cost_centers")]);
  const current = (t.allocations ?? []) as Array<{ costCenterId: string; bps: number }>;
  const slots = Array.from({ length: Math.max(6, current.length + 2) }, (_, i) => current[i] ?? null);
  const canEdit = can(s.user, "finance", "edit") && t.status !== "cancelled";
  return (
    <>
      <PageHeader title={`Rateio do título nº ${t.number}`} crumbs={crumbs} description={`${t.description} · ${formatMoney(t.total)}. O rateio divide o valor entre centros de custo no relatório “Resultado por centro de custo”. Sem rateio, vale o centro de custo do título (${t.costCenterId ? (ccNames.get(t.costCenterId) ?? "—") : "nenhum"}).`} />
      <Card title="Centros de custo e percentuais" description="Os percentuais devem somar 100%. Para remover o rateio, apague todas as linhas e grave.">
        <ActionForm action={setAllocationAction.bind(null, t.id)} className="space-y-3">
          <fieldset disabled={!canEdit} className="space-y-2">
            {slots.map((a, i) => (
              <div key={i} className="grid grid-cols-[1fr_8rem] gap-2">
                <Select name={`cc${i}`} options={ccs} placeholder="—" defaultValue={a?.costCenterId ?? ""} aria-label={`Centro de custo ${i + 1}`} />
                <Input name={`p${i}`} inputMode="decimal" placeholder="%" defaultValue={a ? (a.bps / 100).toLocaleString("pt-BR") : ""} aria-label={`Percentual ${i + 1}`} />
              </div>
            ))}
            <Field label="Motivo (opcional)"><Input name="reason" maxLength={300} /></Field>
            <div className="flex justify-between">
              <Link className="text-sm text-brand-700 hover:underline" href={back}>Voltar ao título</Link>
              <Button type="submit" variant="primary">Gravar rateio</Button>
            </div>
          </fieldset>
        </ActionForm>
      </Card>
    </>
  );
}
