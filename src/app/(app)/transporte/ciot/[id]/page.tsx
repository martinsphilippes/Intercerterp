import { notFound } from "next/navigation";
import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Notice } from "@/components/ui/empty";
import { Badge } from "@/components/ui/badge";
import { canDo } from "@/lib/permissions";
import { formatMoney } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { CIOT_STATUS_LABEL, getCiot } from "@/domain/transport/ciot";
import { CIOT_CARGO_TYPE_LABEL, CIOT_PAYMENT_LABEL, CIOT_TYPE_LABEL, cancelWindowOpen, type CiotType } from "@/domain/transport/ciot-rules";
import { CiotButtons, CiotCancelForm, CiotCloseForm, CiotRectifyForm } from "../forms";

export const metadata = { title: "CIOT" };
export const dynamic = "force-dynamic";

const TONE: Record<string, "good" | "warn" | "bad" | "neutral" | "info"> = { declared: "good", closed: "info", rejected: "bad", unknown: "warn" };
const KIND_LABEL: Record<string, string> = { TAC: "TAC (autônomo)", ETC: "ETC (empresa)", CTC: "CTC (cooperativa)" };
/** CPF/CNPJ do contratado mascarado na tela (dado pessoal) */
const mask = (d: string) => (d?.length === 11 ? `***.${d.slice(3, 6)}.***-**` : d);

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = await requireSession("fiscal");
  let doc;
  try {
    doc = await getCiot(s.ctx, id);
  } catch {
    notFound();
  }
  const canIssue = canDo(s.user, "ciot.issue");
  const canCancel = canDo(s.user, "ciot.cancel");
  const type = doc.type as CiotType;
  const start = doc.tripStart ?? String(doc.declaredAt ?? doc.createdAt).slice(0, 10);
  return (
    <>
      <PageHeader
        title={doc.ciot ? `CIOT ${doc.ciot}${doc.verifier ? `/${doc.verifier}` : ""}` : "CIOT em rascunho"}
        crumbs={[{ label: "Fiscal" }, { label: "CIOT", href: "/transporte/ciot" }, { label: doc.ciot ?? "Rascunho" }]}
        badges={<><Badge tone={TONE[doc.status] ?? "neutral"}>{CIOT_STATUS_LABEL[doc.status] ?? doc.status}</Badge>{doc.isSimulated && <Badge tone="sim">Simulação</Badge>}</>}
      />
      {doc.statusMessage && ["rejected", "unknown"].includes(doc.status) && <Notice tone={doc.status === "unknown" ? "warn" : "bad"} title={doc.status === "unknown" ? "Sem resposta da ANTT" : `Recusado${doc.statusCode ? ` (${doc.statusCode})` : ""}`}>{doc.statusMessage}</Notice>}
      {doc.pendingEvent && <Notice tone="warn" title="Pedido sem resposta">Um pedido de {doc.pendingEvent.kind === "cancel" ? "cancelamento" : doc.pendingEvent.kind === "close" ? "encerramento" : "retificação"} ficou sem resposta da ANTT. Repita o mesmo pedido: se já foi registrado, o sistema reconhece.</Notice>}
      {doc.notice && (
        <Notice tone="info" title="Aviso ao transportador (imprimir e entregar ao motorista)">
          {doc.notice}
          <div className="mt-1 text-xs">O aviso também sai nas informações complementares do MDF-e que usar este CIOT.</div>
        </Notice>
      )}
      <div className="my-4"><CiotButtons id={doc.id} status={doc.status} canIssue={canIssue} /></div>

      <section className="my-4 grid gap-4 rounded-xl border bg-white p-4 text-sm md:grid-cols-3">
        <div><div className="text-slate-500">Tipo</div><div>{CIOT_TYPE_LABEL[type]}</div></div>
        <div><div className="text-slate-500">Contratado</div><div>{doc.contracted?.name ?? "—"} · {mask(doc.contracted?.doc)}</div><div className="text-slate-500">RNTRC {doc.contracted?.rntrc}{doc.carrier?.kind ? ` · ${KIND_LABEL[doc.carrier.kind] ?? doc.carrier.kind}${doc.carrier.equiparado ? ", equiparado a TAC" : ""}` : ""}</div></div>
        <div><div className="text-slate-500">Frete</div><div>{formatMoney(doc.freight)}</div><div className="text-slate-500">{(doc.payments ?? []).map((p: any) => CIOT_PAYMENT_LABEL[p.type] ?? p.type).join(", ")}</div></div>
        <div><div className="text-slate-500">Viagem</div><div>{doc.tripStart ? formatDate(doc.tripStart) : "—"} a {formatDate(doc.tripEnd)}</div></div>
        <div><div className="text-slate-500">Veículos</div><div>{(doc.vehicles ?? []).map((v: any) => v.plate).join(", ")}</div></div>
        <div><div className="text-slate-500">Carga</div><div>{doc.cargo?.typeCode ? CIOT_CARGO_TYPE_LABEL[doc.cargo.typeCode] : "—"}{doc.cargo?.weightGrams ? ` · ${(doc.cargo.weightGrams / 1000).toLocaleString("pt-BR")} kg` : ""}</div></div>
        <div><div className="text-slate-500">Código da operação</div><div className="font-mono">{doc.operationId}</div></div>
        <div><div className="text-slate-500">Protocolo</div><div>{doc.protocol ?? "—"}{doc.declaredAt ? ` em ${formatDateTime(doc.declaredAt)}` : ""}</div></div>
        <div><div className="text-slate-500">Modo</div><div>{doc.provider === "antt" ? "ANTT direto (homologação)" : "Simulação"}{doc.contingency ? " · contingência" : ""}</div></div>
      </section>

      {doc.status === "declared" && canIssue && (
        <section className="my-4 grid gap-4 md:grid-cols-2">
          {type !== 1 && (
            <div className="rounded-xl border bg-white p-4">
              <h2 className="mb-2 font-semibold">Retificar</h2>
              <CiotRectifyForm id={doc.id} type={type} />
            </div>
          )}
          <div className="rounded-xl border bg-white p-4">
            <h2 className="mb-2 font-semibold">Encerrar</h2>
            <CiotCloseForm id={doc.id} type={type} />
          </div>
        </section>
      )}
      {doc.status === "declared" && canCancel && (
        <section className="my-4 rounded-xl border bg-white p-4">
          {cancelWindowOpen(start, new Date()) ? <CiotCancelForm id={doc.id} /> : <p className="text-sm text-slate-500">O cancelamento só vale até 24 horas depois do início da viagem (regra da ANTT). Depois disso, encerre a operação.</p>}
        </section>
      )}
    </>
  );
}
