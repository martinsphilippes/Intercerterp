import Link from "@/components/ui/link";
import { requireSession } from "@/lib/server/session";
import { featureOn, requireFeaturePage } from "@/lib/server/features";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState, Notice } from "@/components/ui/empty";
import { buttonClass } from "@/components/ui/button";
import { FormDialogButton } from "../_components/form-dialog";
import { formatMoney } from "@/lib/money";
import { formatDate, today } from "@/lib/dates";
import { can, canDo } from "@/lib/permissions";
import { SHIPMENT_PRESETS, listShipments } from "@/domain/fiscal/shipments";
import { revokeShipmentReturnAction } from "./actions";
import { ReturnForm } from "./return-form";

export const metadata = { title: "Remessas" };

const KIND_LABEL = new Map<string, string>(SHIPMENT_PRESETS.map((p) => [p.key, p.label]));

/** 04.08 — remessas por NF-e (conserto, demonstração, consignação, bonificação, outras) e controle do retorno. */
export default async function Page() {
  const s = await requireSession("fiscal");
  await requireFeaturePage(s, "controleRemessas");
  const manage = canDo(s.user, "fiscal.shipments");
  const issue = can(s.user, "fiscal", "create") && canDo(s.user, "fiscal.issue");
  const naturesOn = await featureOn(s, "naturezasOperacao");
  const header = (
    <PageHeader
      title="Remessas"
      crumbs={[{ label: "Fiscal" }, { label: "NF-e", href: "/fiscal/nfe" }, { label: "Remessas" }]}
      description="NF-e de remessa (conserto, demonstração, consignação, bonificação e outras saídas) e o controle do retorno da mercadoria. Marcar o retorno não emite nota e não mexe no estoque."
    />
  );
  if (!s.ctx.branchId)
    return (
      <>
        {header}
        <Notice tone="info" title="Selecione uma filial">As remessas são controladas por filial: escolha a filial no topo da tela.</Notice>
      </>
    );
  if (!manage)
    return (
      <>
        {header}
        <Notice tone="warn" title="Sem permissão">Peça ao administrador a permissão “Remessas”.</Notice>
      </>
    );
  const rows = await listShipments(s.ctx);
  const open = rows.filter((r) => r.expectsReturn && !r.ret);
  const td = today();
  return (
    <>
      {header}
      {issue && (
        <Card title="Nova remessa" className="mb-4">
          <div className="flex flex-wrap gap-2">
            {SHIPMENT_PRESETS.map((p) => (
              <Link key={p.key} href={`/fiscal/nfe/nova?natureza=${p.key}`} className={buttonClass("secondary", "sm")}>{p.label}</Link>
            ))}
          </div>
          {!naturesOn && <p className="mt-3 text-xs text-ink-soft">Dica: com “Naturezas de operação cadastradas” ligado em Parâmetros, o CFOP e o CST da remessa vêm automáticos; sem ele, informe o CFOP em cada item no assistente.</p>}
        </Card>
      )}
      <section aria-label="Resumo" className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Remessas autorizadas" value={rows.length} />
        <Stat label="Aguardando retorno" value={open.length} />
        <Stat label="Mais antiga sem retorno" value={open.length ? `${Math.max(...open.map((r) => r.days))} dias` : "—"} />
      </section>
      <Card title="Remessas" bodyClass="p-0">
        {rows.length === 0 ? (
          <EmptyState title="Nenhuma remessa autorizada nesta filial" />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base w-full text-sm">
              <thead><tr><th>NF-e</th><th>Tipo</th><th>Destinatário</th><th className="text-right">Valor</th><th>Saída</th><th>Dias</th><th>Retorno</th><th className="no-print text-right">Ações</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.doc.id}>
                    <td><Link href={`/fiscal/nfe/${r.doc.id}`} className="font-medium text-ink">nº {r.doc.number ?? "—"}</Link></td>
                    <td>{KIND_LABEL.get(r.kind) ?? r.kind}</td>
                    <td>{r.doc.recipientName ?? r.doc.recipient?.name ?? "—"}</td>
                    <td className="text-right">{formatMoney(r.doc.total ?? 0)}</td>
                    <td>{formatDate(r.doc.authorizedAt ?? r.doc.issuedAt ?? r.doc.createdAt)}</td>
                    <td>{r.expectsReturn && !r.ret ? <Badge tone={r.days > 60 ? "warn" : "info"}>{r.days}</Badge> : r.days}</td>
                    <td className="text-xs">{r.ret ? <>Retornou em {formatDate(r.ret.returnedAt)}{r.ret.returnKey ? <div className="font-mono">{r.ret.returnKey}</div> : null}{r.ret.note ? <div>{r.ret.note}</div> : null}</> : r.expectsReturn ? <Badge tone="warn">pendente</Badge> : <span className="text-ink-soft">não se aplica</span>}</td>
                    <td className="no-print">
                      {r.ret ? (
                        <div className="flex justify-end"><FormDialogButton action={revokeShipmentReturnAction.bind(null, r.doc.id)} label="Desfazer" title="Desfazer a marcação de retorno" name="reason" fieldLabel="Motivo" min={5} max={300} submitLabel="Desfazer" /></div>
                      ) : r.expectsReturn ? (
                        <ReturnForm documentId={r.doc.id} today={td} />
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="mt-3 text-xs text-ink-soft">O prazo de retorno de cada tipo de remessa depende da legislação do estado: confira com a contabilidade. Remessas com mais de 60 dias sem retorno aparecem em destaque.</p>
    </>
  );
}
