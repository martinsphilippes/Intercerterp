import { notFound } from "next/navigation";
import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Notice } from "@/components/ui/empty";
import { LinkButton } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { canDo } from "@/lib/permissions";
import { formatMoney } from "@/lib/money";
import { formatDateTime, toLocalDate } from "@/lib/dates";
import { listDrivers, maskCpf } from "@/domain/transport/fleet";
import { CANCEL_WINDOW_HOURS, MDFE_STATUS_LABEL, canCancelNow, getMdfe } from "@/domain/transport/mdfe";
import { AddDriverForm, CancelForm, CloseForm, IssueButtons } from "../../forms";

export const metadata = { title: "MDF-e" };
export const dynamic = "force-dynamic";

const EVENT_LABEL: Record<string, string> = { "110111": "Cancelamento", "110112": "Encerramento", "110114": "Inclusão de motorista" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = await requireSession("fiscal");
  let data;
  try {
    data = await getMdfe(s.ctx, id);
  } catch {
    notFound();
  }
  const { doc, events } = data;
  const canIssue = canDo(s.user, "mdfe.issue");
  const canCancel = canDo(s.user, "mdfe.cancel");
  const drivers = canIssue && doc.status === "authorized" ? (await listDrivers(s.ctx, { activeOnly: true })).filter((d) => !doc.drivers.some((x: any) => x.cpf === d.cpf)) : [];
  const last = doc.unloading[doc.unloading.length - 1];
  return (
    <>
      <PageHeader
        title={doc.number ? `MDF-e ${doc.series}/${doc.number}` : "MDF-e em rascunho"}
        crumbs={[{ label: "Fiscal" }, { label: "MDF-e", href: "/transporte/mdfe" }, { label: doc.number ? String(doc.number) : "Rascunho" }]}
        badges={<><Badge tone={doc.status === "authorized" ? "info" : doc.status === "closed" ? "good" : doc.status === "rejected" ? "bad" : "neutral"}>{MDFE_STATUS_LABEL[doc.status] ?? doc.status}</Badge>{doc.isSimulated && <Badge tone="sim">Simulação</Badge>}</>}
        actions={
          <>
            {["authorized", "closed", "cancelled"].includes(doc.status) && <LinkButton href={`/transporte/mdfe/${doc.id}/damdfe`} size="sm">Imprimir DAMDFE</LinkButton>}
            {doc.xmlFileId && <LinkButton href={`/api/files/${doc.xmlFileId}`} size="sm">Baixar XML</LinkButton>}
          </>
        }
      />
      {doc.statusMessage && ["rejected", "unknown"].includes(doc.status) && <Notice tone={doc.status === "unknown" ? "warn" : "bad"} title={doc.status === "unknown" ? "Sem resposta da SEFAZ" : `Rejeitado${doc.statusCode ? ` (${doc.statusCode})` : ""}`}>{doc.statusMessage}</Notice>}
      {canIssue && <div className="my-4"><IssueButtons id={doc.id} status={doc.status} /></div>}

      <section className="my-4 grid gap-4 rounded-xl border bg-white p-4 text-sm md:grid-cols-3">
        <div><div className="text-slate-500">Trajeto</div><div>{doc.ufStart} → {doc.route?.length ? `${doc.route.join(" → ")} → ` : ""}{doc.ufEnd}</div><div className="text-slate-500">Carrega em {doc.loading?.[0]?.cityName}</div></div>
        <div><div className="text-slate-500">Veículo</div><div className="font-mono">{doc.vehicle?.plate}{doc.trailers?.length ? ` + ${doc.trailers.map((t: any) => t.plate).join(", ")}` : ""}</div></div>
        <div><div className="text-slate-500">Motoristas</div>{doc.drivers.map((d: any) => <div key={d.cpf}>{d.name} <span className="font-mono text-xs text-slate-500">{maskCpf(d.cpf)}</span></div>)}</div>
        <div><div className="text-slate-500">Carga</div><div>{formatMoney(doc.cargoValue)} · {(doc.weight / 1000).toLocaleString("pt-BR")} kg · {doc.nfeCount} NF-e</div></div>
        <div><div className="text-slate-500">Chave</div><div className="break-all font-mono text-xs">{doc.accessKey ?? "— (definida na emissão)"}</div></div>
        <div><div className="text-slate-500">Protocolo</div><div>{doc.protocol ?? "—"}{doc.authorizedAt ? ` em ${formatDateTime(doc.authorizedAt)}` : ""}</div></div>
      </section>

      <section className="my-4 rounded-xl border bg-white p-4 text-sm">
        <h2 className="mb-2 font-semibold">Descarregamento</h2>
        {doc.unloading.map((u: any) => (
          <div key={u.cityCode} className="mb-2"><strong>{u.cityName}</strong> ({u.cityCode}) — {(u.cteKeys ?? []).length ? `${u.cteKeys.length} CT-e` : `${u.nfeKeys.length} NF-e`}<div className="break-all font-mono text-xs text-slate-500">{[...(u.cteKeys ?? []), ...u.nfeKeys].join(" · ")}</div></div>
        ))}
      </section>

      {doc.ciot && (
        <section className="my-4 grid gap-4 rounded-xl border bg-white p-4 text-sm md:grid-cols-3">
          <div><div className="text-slate-500">CIOT</div><div className="font-mono">{(doc.ciot.codes ?? []).join(", ")}</div><div className="text-slate-500">{doc.tpEmit === "1" ? "Prestador de serviço de transporte (CT-e)" : "Carga própria com veículo de terceiro"}</div></div>
          <div><div className="text-slate-500">Proprietário do veículo</div><div>{doc.vehicle?.owner ? `${doc.vehicle.owner.name} · RNTRC ${doc.vehicle.owner.rntrc}` : "A própria empresa"}</div></div>
          <div><div className="text-slate-500">Produto predominante</div><div>{doc.prodPred?.product ?? "—"}</div></div>
        </section>
      )}

      {doc.status === "authorized" && (
        <section className="my-4 space-y-4 rounded-xl border bg-white p-4">
          <h2 className="font-semibold">Durante e depois da viagem</h2>
          {canIssue && <CloseForm id={doc.id} date={toLocalDate(new Date())} uf={doc.ufEnd} cityCode={last.cityCode} />}
          {canIssue && <AddDriverForm id={doc.id} drivers={drivers.map((d) => ({ id: d.id, label: d.name }))} />}
          {canCancel && canCancelNow(doc) && <CancelForm id={doc.id} />}
          {canCancel && !canCancelNow(doc) && <p className="text-sm text-slate-500">Cancelamento só nas primeiras {CANCEL_WINDOW_HOURS} horas depois da autorização. Agora, encerre o manifesto.</p>}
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
