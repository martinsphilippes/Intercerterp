import { headers } from "next/headers";
import { notFound } from "next/navigation";
import Link from "@/components/ui/link";
import { requireSession } from "@/lib/server/session";
import { featureOn } from "@/lib/server/features";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ActionButton } from "@/components/ui/action-form";
import { EmptyState, Notice } from "@/components/ui/empty";
import { Input } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { listAll } from "@/lib/db";
import { canDo } from "@/lib/permissions";
import { addDays, formatDateTime, today } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { PIX_SECRET_LABEL, pixNotificationPath, pixSecretStatus, type PixSecretKind } from "@/domain/payments/pix-integrated";
import { RECONCILE_LABEL, pixReconciliation, type ReconcileState } from "@/domain/payments/pix-reconcile";
import { OFFLINE_PIX_LABEL, OFFLINE_PIX_MATCH_WINDOW_H, OFFLINE_PIX_VIA_LABEL, OFFLINE_PIX_WINDOW_H, canHandleOfflinePix, listOfflinePix, type OfflinePixStatus } from "@/domain/payments/pix-offline";
import { confirmOfflinePixAction, createPixEndpointAction, recheckOfflinePixNowAction, recheckPendingAction, removePixSecretAction, revokePixEndpointAction } from "./actions";
import { PixSecretForm } from "./secret-form";

export const metadata = { title: "Pix" };

const TONE: Record<ReconcileState, "good" | "warn" | "bad" | "neutral" | "info"> = { ok: "good", confirmed_unused: "warn", pending: "info", manual: "warn", closed: "neutral", mismatch: "bad" };
const OFFLINE_TONE: Record<OfflinePixStatus, "good" | "warn" | "bad" | "neutral" | "info"> = { pending: "info", alerted: "bad", matched: "good", confirmed: "good", cancelled: "neutral" };
const isDate = (v?: string) => Boolean(v && /^\d{4}-\d{2}-\d{2}$/.test(v));

/**
 * Pix integrado (Etapa 7, grupo 6 — 36.04): credencial da loja no cofre (nunca exibida), endereço dos avisos do
 * provedor e conciliação (18.12). Cada parte só com o recurso ligado e a permissão própria.
 */
export default async function Page({ searchParams }: { searchParams: Promise<{ de?: string; ate?: string }> }) {
  const s = await requireSession("finance");
  const sp = await searchParams;
  const [integrated, reconcile] = await Promise.all([featureOn(s, "pixIntegrado"), featureOn(s, "conciliacaoPix")]);
  if (!integrated && !reconcile) notFound();
  const ctx = s.ctx;
  const canConfigure = integrated && canDo(s.user, "pix.configure");
  const canReconcile = reconcile && canDo(s.user, "pix.reconcile");
  const to = isDate(sp.ate) ? sp.ate! : today();
  const from = isDate(sp.de) ? sp.de! : addDays(to, -6);

  const kinds: PixSecretKind[] = ["pix_access_token", "pix_webhook_secret"];
  const status = canConfigure ? await Promise.all(kinds.map((k) => pixSecretStatus(ctx.store, ctx.companyId, ctx.branchId, k))) : [];
  const endpoint = canConfigure ? (await listAll(ctx.store, "pix_endpoints", { filters: [["eq", "companyId", ctx.companyId]] })).find((e) => !e.revokedAt) : null;
  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("x-forwarded-host") ?? h.get("host") ?? ""}`;
  const report = canReconcile ? await pixReconciliation(ctx, { from, to }) : null;
  const offline = integrated && canHandleOfflinePix(s.user) ? await listOfflinePix(ctx) : null;

  return (
    <div className="space-y-4">
      <PageHeader title="Pix" description="O dinheiro cai direto na conta da loja, com a credencial da própria loja. A Intercert não recebe nem repassa dinheiro de cliente." />

      {integrated && !canConfigure && !canReconcile && !offline && <Notice tone="info">Sem permissão para configurar ou conciliar o Pix.</Notice>}

      {offline && (
        <Card
          title="Pix de venda feita sem internet"
          description={`Pix registrado no caixa sem a confirmação do provedor. Se em ${OFFLINE_PIX_WINDOW_H} horas não casar com um recebimento — um Pix aprovado do mesmo valor no Mercado Pago da loja até ${OFFLINE_PIX_MATCH_WINDOW_H} horas antes ou depois da venda, ou o lançamento da venda conciliado com o extrato do banco —, o gerente é avisado no painel, nas notificações e no celular.`}
          actions={offline.some((r) => r.status === "pending" || r.status === "alerted") ? <ActionButton action={recheckOfflinePixNowAction} size="sm" variant="secondary" label="Procurar agora no Mercado Pago" /> : null}
        >
          {offline.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-slate-500">
                  <tr><th className="py-1">Venda</th><th>Quando</th><th className="text-right">Valor</th><th>Prazo</th><th>Situação</th><th /></tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {offline.map((r) => (
                    <tr key={r.id}>
                      <td className="py-1"><Link className="text-brand-700 hover:underline" href={`/vendas/${r.saleId}?tab=pagamentos`}>nº {r.saleNumber || "—"}</Link></td>
                      <td className="whitespace-nowrap">{formatDateTime(r.occurredAt)}</td>
                      <td className="text-right tabular-nums">{formatMoney(r.amount)}</td>
                      <td className="whitespace-nowrap">{formatDateTime(r.dueAt)}</td>
                      <td>
                        <Badge tone={OFFLINE_TONE[r.status]}>{r.status === "matched" && r.matchedVia ? OFFLINE_PIX_VIA_LABEL[r.matchedVia] : OFFLINE_PIX_LABEL[r.status]}</Badge>
                        {r.status === "confirmed" && <span className="block text-xs text-slate-500">{r.confirmedByName ?? ""}{r.note ? ` · ${r.note}` : ""}</span>}
                        {r.status === "matched" && r.providerPaymentId && <span className="block text-xs text-slate-500">Pagamento nº {r.providerPaymentId} no Mercado Pago</span>}
                      </td>
                      <td className="text-right">
                        {(r.status === "pending" || r.status === "alerted") && (
                          <ActionButton action={confirmOfflinePixAction.bind(null, r.id)} size="sm" variant="ghost" askReason="Observação (ex.: conferido no extrato de 19/12):" label="Marcar como conferido" />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState title="Nenhum Pix de venda sem internet" description="Quando o caixa registrar Pix sem internet, ele aparece aqui até casar com um recebimento." />
          )}
        </Card>
      )}

      {canConfigure && (
        <Card title="Credencial da loja (Mercado Pago)" description="Guardada cifrada no cofre. Depois de gravada, o valor não aparece mais em nenhuma tela nem registro.">
          <div className="space-y-4">
            {kinds.map((k, i) => (
              <div key={k} className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span className="font-medium">{PIX_SECRET_LABEL[k]}</span>
                  {status[i].defined ? (
                    <span className="flex items-center gap-2">
                      <Badge tone={status[i].readable ? "good" : "bad"}>{status[i].readable ? "Gravada" : "Gravada, mas ilegível"}</Badge>
                      <span className="text-xs text-slate-500">{status[i].scope === "branch" ? "nesta filial" : "na empresa"} · {status[i].sealedAt ? formatDateTime(status[i].sealedAt!) : ""}</span>
                      <ActionButton action={removePixSecretAction.bind(null, k, status[i].scope === "branch" ? "branch" : "company")} variant="ghost" size="sm" confirm="Remover a credencial do cofre?" label="Remover" />
                    </span>
                  ) : (
                    <Badge tone="neutral">{k === "pix_access_token" ? "Não gravada" : "Opcional — não gravado"}</Badge>
                  )}
                </div>
                <PixSecretForm kind={k} label={status[i].defined ? "Substituir (digite o novo valor)" : PIX_SECRET_LABEL[k]} branchAvailable={Boolean(ctx.branchId)} />
              </div>
            ))}
            <div className="space-y-2 border-t border-line pt-3 text-sm">
              <p className="font-medium">Endereço dos avisos de pagamento</p>
              {endpoint ? (
                <>
                  <code className="block break-all rounded bg-slate-50 p-2 text-xs">{origin}{pixNotificationPath(endpoint.key)}</code>
                  <p className="text-xs text-slate-500">Cadastre este endereço nas notificações (webhooks) do Mercado Pago da loja, evento “Pagamentos”. Cada aviso é conferido no provedor antes de dar o Pix como recebido.</p>
                  <ActionButton action={revokePixEndpointAction.bind(null, endpoint.id)} variant="ghost" size="sm" confirm="Revogar o endereço? Avisos nele passam a ser recusados." label="Revogar endereço" />
                </>
              ) : (
                <ActionButton action={createPixEndpointAction} size="sm" label="Criar endereço dos avisos" />
              )}
            </div>
          </div>
        </Card>
      )}

      {canReconcile && report && (
        <Card title="Conciliação Pix" description="Cada Pix do período, a situação no provedor e onde foi usado.">
          <form method="get" className="mb-3 flex flex-wrap items-end gap-2">
            <Input type="date" name="de" defaultValue={from} aria-label="De" />
            <Input type="date" name="ate" defaultValue={to} aria-label="Até" />
            <Button type="submit" size="sm" variant="secondary">Filtrar</Button>
            <ActionButton action={recheckPendingAction.bind(null, from, to)} size="sm" label="Consultar pendentes no provedor" />
          </form>
          <div className="mb-3 flex flex-wrap gap-2 text-sm">
            {(Object.keys(RECONCILE_LABEL) as ReconcileState[]).filter((k) => report.totals[k].count > 0).map((k) => (
              <Badge key={k} tone={TONE[k]}>{RECONCILE_LABEL[k]}: {report.totals[k].count} · {formatMoney(report.totals[k].amount)}</Badge>
            ))}
          </div>
          {report.rows.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-slate-500">
                  <tr><th className="py-1">Quando</th><th>Origem</th><th>Referência</th><th className="text-right">Valor</th><th>Situação</th><th>Observação</th></tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {report.rows.map((r) => (
                    <tr key={`${r.kind}-${r.id}`}>
                      <td className="py-1 whitespace-nowrap">{formatDateTime(r.at)}</td>
                      <td>{r.kind === "pdv" ? "Caixa" : r.kind === "title" ? "Título" : "Caixa (manual)"}</td>
                      <td>{r.link ? <Link className="text-brand-700 hover:underline" href={r.link}>{r.reference ?? "—"}</Link> : r.reference ?? "—"}</td>
                      <td className="text-right tabular-nums">{formatMoney(r.amount)}</td>
                      <td><Badge tone={TONE[r.state]}>{RECONCILE_LABEL[r.state]}</Badge></td>
                      <td className="text-xs text-slate-500">{r.note ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState title="Nenhum Pix no período" description="Mude as datas para ver outros dias." />
          )}
        </Card>
      )}
    </div>
  );
}
