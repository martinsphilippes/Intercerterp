import { notFound } from "next/navigation";
import Link from "@/components/ui/link";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Card, DefinitionList } from "@/components/ui/card";
import { Notice } from "@/components/ui/empty";
import { formatMoney } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { canDo, can } from "@/lib/permissions";
import { listAll } from "@/lib/db";
import { nameMap } from "@/lib/server/lookups";
import { canDecide } from "@/domain/approvals";
import { supplierLabel } from "@/domain/suppliers";
import { approvalModules, mobileSession } from "../../../session";
import { DecideForm } from "./decide-form";

export const metadata = { title: "Aprovação — App do gestor" };

/** Detalhe de uma aprovação no celular (só com login, mesmas permissões do computador) e a decisão. */
export default async function Page({ params }: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await params;
  const { s, device } = await mobileSession();
  const modules = await approvalModules(s);
  const store = s.ctx.store;
  const back = <Link href="/celular/aprovacoes" className="inline-flex items-center gap-1 text-sm text-brand-700"><ArrowLeft className="size-4" /> Aprovações</Link>;
  const noDevice = !device && <Notice tone="warn" title="Celular não cadastrado">Para decidir por aqui, cadastre este celular em <Link href="/celular/aparelho" className="underline">Este celular</Link>.</Notice>;

  if (kind === "purchase") {
    if (!modules.purchases || !(s.user.isAdmin || canDo(s.user, "purchase.approve"))) notFound();
    const r = await store.get("purchase_requests", id);
    if (!r || r.companyId !== s.ctx.companyId) notFound();
    const [users, branch] = await Promise.all([nameMap(s.ctx, "users"), store.get("branches", r.branchId)]);
    const orders = (await Promise.all((r.orderIds ?? []).map((oid: string) => store.get("purchase_orders", oid)))).filter(Boolean) as any[];
    const check = await canDecide(s.ctx, r);
    const step = r.steps?.[r.currentStep ?? 0];
    const expired = (r.warnings ?? []).some((w: any) => w.kind === "expired_proposal");
    return (
      <div className="mx-auto max-w-xl space-y-4">
        <PageHeader title={`Compra nº ${r.number}`} description={`${branch?.name ?? ""} · etapa “${step?.name ?? "—"}”`} actions={back} />
        <Card>
          <DefinitionList cols={2} items={[
            { label: "Total (com frete)", value: <span className="text-lg font-semibold">{formatMoney(r.total ?? 0)}</span> },
            { label: "Solicitante", value: users.get(r.requesterId) ?? "—" },
            { label: "Enviada em", value: formatDateTime(r.submittedAt ?? r.createdAt) },
            { label: "Revisão", value: String(r.revision ?? 1) },
          ]} />
          <ul className="mt-3 divide-y text-sm">
            {orders.map((o) => (
              <li key={o.id} className="flex justify-between gap-2 py-2"><span className="truncate">Pedido nº {o.number} · {supplierLabel(o.supplierSnapshot)}</span><span className="tabular shrink-0">{formatMoney(o.total ?? 0)}</span></li>
            ))}
          </ul>
        </Card>
        {expired && <Notice tone="warn">Há proposta vencida nesta solicitação: registre uma observação ao aprovar (ou devolva para ajuste).</Notice>}
        {noDevice}
        {r.status !== "in_review" ? (
          <Notice tone="info">Esta solicitação não está mais em análise.</Notice>
        ) : !check.ok ? (
          <Notice tone="warn">{check.reason}</Notice>
        ) : device ? (
          <Card title="Sua decisão"><DecideForm kind="purchase" id={r.id} step={r.currentStep ?? 0} revision={r.revision ?? 1} hasPin={Boolean(device.pinHash) && (device.pinFailures ?? 0) < 5} allowReject /></Card>
        ) : null}
        <p className="text-center text-xs text-slate-500"><Link href={`/compras/aprovacoes/${r.id}`} className="underline">Ver tudo no computador</Link></p>
      </div>
    );
  }

  if (kind === "payable") {
    if (!modules.payables || !can(s.user, "finance") || !canDo(s.user, "finance.approve_payable")) notFound();
    const t = await store.get("titles", id);
    if (!t || t.companyId !== s.ctx.companyId || t.kind !== "payable") notFound();
    const insts = (await listAll(store, "installments", { filters: [["eq", "titleId", t.id]] })).filter((i) => i.status !== "cancelled").sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
    const pending = t.approvalStatus !== "approved" && ["open", "partial"].includes(t.status);
    return (
      <div className="mx-auto max-w-xl space-y-4">
        <PageHeader title={`Conta a pagar nº ${t.number}`} description={String(t.description ?? "")} actions={back} />
        <Card>
          <DefinitionList cols={2} items={[
            { label: "Valor", value: <span className="text-lg font-semibold">{formatMoney(t.amount ?? 0)}</span> },
            { label: "Fornecedor / credor", value: t.partyName ?? "—" },
            { label: "Emissão", value: t.issueDate ? formatDate(t.issueDate) : "—" },
            { label: "Parcelas", value: String(insts.length) },
          ]} />
          <ul className="mt-3 divide-y text-sm">
            {insts.map((i) => (
              <li key={i.id} className="flex justify-between gap-2 py-2"><span>Parcela {i.number} · vence {formatDate(i.dueDate)}</span><span className="tabular">{formatMoney(i.balance ?? i.amount ?? 0)}</span></li>
            ))}
          </ul>
        </Card>
        {noDevice}
        {!pending ? <Notice tone="info">Esta conta não aguarda autorização.</Notice> : device ? (
          <Card title="Autorizar o pagamento"><DecideForm kind="payable" id={t.id} hasPin={Boolean(device.pinHash) && (device.pinFailures ?? 0) < 5} allowReject={false} /></Card>
        ) : null}
        <p className="text-center text-xs text-slate-500"><Link href={`/financeiro/pagar/${t.id}`} className="underline">Ver tudo no computador</Link></p>
      </div>
    );
  }
  notFound();
}
