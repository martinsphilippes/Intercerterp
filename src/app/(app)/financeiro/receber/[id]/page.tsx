import { requireSession } from "@/lib/server/session";
import { featureOn } from "@/lib/server/features";
import { Card } from "@/components/ui/card";
import { can, canDo } from "@/lib/permissions";
import { listAll } from "@/lib/db";
import { formatDateTime } from "@/lib/dates";
import { dueChangeHistory } from "@/domain/due-change";
import { TitleDetail } from "../../_components/title-detail";
import { PostponeForm } from "./due-change";
import { PixChargePanel } from "./pix-panel";

export const metadata = { title: "Título a receber" };

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const s = await requireSession("finance");
  const { id } = await params;
  const { tab = "parcelas" } = await searchParams;
  // prorrogação de vencimento (19.15): só com o recurso ligado e na aba de parcelas
  const dueOn = tab === "parcelas" && (await featureOn(s, "alteracaoVencimento"));
  const title = dueOn ? await s.ctx.store.get("titles", id) : null;
  const ok = Boolean(title && title.companyId === s.ctx.companyId && title.kind === "receivable" && title.status !== "cancelled");
  const openCount = ok ? (await listAll(s.ctx.store, "installments", { filters: [["eq", "titleId", id]] })).filter((i) => ["open", "partial"].includes(i.status)).length : 0;
  const history = ok ? await dueChangeHistory(s.ctx, id) : [];
  const canChange = ok && openCount > 0 && can(s.user, "finance", "edit") && canDo(s.user, "finance.due_change");
  // cobrança Pix (18.06): só com o recurso ligado e a permissão própria
  const pixTitle = tab === "parcelas" && canDo(s.user, "pix.charge") && (await featureOn(s, "cobrancaPix")) ? await s.ctx.store.get("titles", id) : null;
  const showPix = Boolean(pixTitle && pixTitle.companyId === s.ctx.companyId && pixTitle.kind === "receivable" && pixTitle.status !== "cancelled");
  return (
    <>
      <TitleDetail s={s} kind="receivable" id={id} tab={tab} />
      {showPix && <div className="mt-4"><PixChargePanel s={s} titleId={id} /></div>}
      {ok && (canChange || history.length > 0) && (
        <div className="mt-4 grid gap-4 xl:grid-cols-2 [&>*]:min-w-0">
          {canChange && (
            <Card title="Prorrogar vencimento">
              <PostponeForm titleId={id} openCount={openCount} />
            </Card>
          )}
          {history.length > 0 && (
            <Card title="Histórico de vencimentos">
              <ul className="space-y-1 text-sm">
                {history.slice(0, 30).map((h) => (
                  <li key={h.id}>
                    <span className="text-slate-500">{formatDateTime(h.occurredAt)}</span> — {h.summary} <span className="text-slate-500">({h.userName ?? "—"}{h.reason ? `; motivo: ${h.reason}` : ""})</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
    </>
  );
}
