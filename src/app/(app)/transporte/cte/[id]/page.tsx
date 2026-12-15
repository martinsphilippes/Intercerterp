import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Notice } from "@/components/ui/empty";
import { LinkButton } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { canDo } from "@/lib/permissions";
import { formatMoney } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { CTE_CANCEL_WINDOW_HOURS, CTE_STATUS_LABEL, ICMS_CST_LABEL, canCancelCteNow, getCte } from "@/domain/transport/cte";
import { CteCancelForm, CteIssueButtons, RetryTitleButton } from "../forms";

export const metadata = { title: "CT-e" };
export const dynamic = "force-dynamic";

const EVENT_LABEL: Record<string, string> = { "110111": "Cancelamento" };
const TONE: Record<string, "good" | "warn" | "bad" | "neutral"> = { authorized: "good", rejected: "bad", unknown: "warn" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = await requireSession("fiscal");
  let data;
  try {
    data = await getCte(s.ctx, id);
  } catch {
    notFound();
  }
  const { doc, events } = data;
  const canIssue = canDo(s.user, "cte.issue");
  const canCancel = canDo(s.user, "cte.cancel");
  const weight = (doc.measures ?? []).find((m: any) => m.unit === "01");
  return (
    <>
      <PageHeader
        title={doc.number ? `CT-e ${doc.series}/${doc.number}` : "CT-e em rascunho"}
        crumbs={[{ label: "Fiscal" }, { label: "CT-e", href: "/transporte/cte" }, { label: doc.number ? String(doc.number) : "Rascunho" }]}
        badges={<><Badge tone={TONE[doc.status] ?? "neutral"}>{CTE_STATUS_LABEL[doc.status] ?? doc.status}</Badge>{doc.isSimulated && <Badge tone="sim">Simulação</Badge>}</>}
        actions={
          <>
            {["authorized", "cancelled"].includes(doc.status) && <LinkButton href={`/transporte/cte/${doc.id}/dacte`} size="sm">Imprimir DACTE</LinkButton>}
            {doc.xmlFileId && <LinkButton href={`/api/files/${doc.xmlFileId}`} size="sm">Baixar XML</LinkButton>}
          </>
        }
      />
      {doc.statusMessage && ["rejected", "unknown"].includes(doc.status) && <Notice tone={doc.status === "unknown" ? "warn" : "bad"} title={doc.status === "unknown" ? "Sem resposta da SEFAZ" : `Rejeitado${doc.statusCode ? ` (${doc.statusCode})` : ""}`}>{doc.statusMessage}</Notice>}
      {doc.titleNote && (
        <Notice tone={doc.titleId ? "info" : "warn"} title="Título a receber">
          {doc.titleNote}
          {canIssue && doc.status === "authorized" && !doc.titleId && String(doc.titleNote).startsWith("Título a receber não gerado") && <div className="mt-2"><RetryTitleButton id={doc.id} /></div>}
        </Notice>
      )}
      {canIssue && <div className="my-4"><CteIssueButtons id={doc.id} status={doc.status} /></div>}

      <section className="my-4 grid gap-4 rounded-xl border bg-white p-4 text-sm md:grid-cols-3">
        <div><div className="text-slate-500">Remetente</div><div>{doc.sender?.name}</div><div className="text-slate-500">{doc.start?.cityName}/{doc.start?.uf}</div></div>
        <div><div className="text-slate-500">Destinatário</div><div>{doc.recipient?.name}</div><div className="text-slate-500">{doc.end?.cityName}/{doc.end?.uf}</div></div>
        <div><div className="text-slate-500">Tomador (quem paga)</div><div>{doc.takerName} ({doc.taker === "0" ? "remetente" : "destinatário"})</div></div>
        <div><div className="text-slate-500">Frete</div><div>{formatMoney(doc.serviceTotal)}{doc.components?.length > 1 ? ` (${doc.components.map((c: any) => `${c.name} ${formatMoney(c.value)}`).join(" + ")})` : ""}</div><div className="text-slate-500">Vencimento {doc.dueDate ? formatDate(doc.dueDate) : "—"}</div></div>
        <div><div className="text-slate-500">Impostos</div><div>CFOP {doc.cfop} · ICMS {ICMS_CST_LABEL[doc.icms?.cst] ?? doc.icms?.cst}{doc.icms?.value != null ? ` · ${formatMoney(doc.icms.value)}` : ""}</div>{doc.ibsCbs && <div className="text-slate-500">IBS {formatMoney((doc.ibsCbs.ibsUf ?? 0) + (doc.ibsCbs.ibsMun ?? 0))} · CBS {formatMoney(doc.ibsCbs.cbs ?? 0)}</div>}</div>
        <div><div className="text-slate-500">Carga</div><div>{doc.product} · {formatMoney(doc.cargoValue)}{weight ? ` · ${(weight.qty / 1000).toLocaleString("pt-BR")} kg` : ""}</div></div>
        <div><div className="text-slate-500">Chave</div><div className="break-all font-mono text-xs">{doc.accessKey ?? "— (definida na emissão)"}</div></div>
        <div><div className="text-slate-500">Protocolo</div><div>{doc.protocol ?? "—"}{doc.authorizedAt ? ` em ${formatDateTime(doc.authorizedAt)}` : ""}</div></div>
        <div><div className="text-slate-500">Título a receber</div><div>{doc.titleId ? <Link className="text-brand-700 underline" href={`/financeiro/receber/${doc.titleId}`}>Abrir título</Link> : "—"}</div></div>
      </section>

      <section className="my-4 rounded-xl border bg-white p-4 text-sm">
        <h2 className="mb-2 font-semibold">NF-e da carga</h2>
        <div className="break-all font-mono text-xs text-slate-600">{(doc.nfeKeys ?? []).join(" · ")}</div>
      </section>

      {doc.status === "authorized" && canCancel && (
        <section className="my-4 rounded-xl border bg-white p-4">
          {canCancelCteNow(doc) ? <CteCancelForm id={doc.id} /> : <p className="text-sm text-slate-500">Cancelamento só nos primeiros {CTE_CANCEL_WINDOW_HOURS / 24} dias depois da autorização. Depois disso, corrija com CT-e de anulação ou substituto (ainda não disponível no ERP).</p>}
        </section>
      )}

      {events.length > 0 && (
        <section className="my-4 rounded-xl border bg-white p-4 text-sm">
          <h2 className="mb-2 font-semibold">Eventos</h2>
          <ul className="divide-y">
            {events.map((e) => (
              <li key={e.id} className="py-2">{EVENT_LABEL[e.type] ?? e.type} — {e.status === "registered" ? <Badge tone="good">Registrado</Badge> : e.status === "unknown" ? <Badge tone="warn">Sem resposta</Badge> : <Badge tone="bad">Rejeitado</Badge>} <span className="text-slate-500">{formatDateTime(e.occurredAt)} · {e.message}</span></li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
