import Link from "@/components/ui/link";
import type { SessionInfo } from "@/lib/server/session";
import { Card, Stat } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { featureOn } from "@/lib/server/features";
import { canDo } from "@/lib/permissions";
import { formatDateTime } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { contingencySnapshot } from "@/domain/fiscal/contingency-monitor";

/** 04.13 (dentro da NFC-e, 04.02) — monitor somente leitura das NFC-e ainda em contingência na filial. */
export async function ContingencyMonitor({ s }: { s: SessionInfo }) {
  if (!s.ctx.branchId || !canDo(s.user, "fiscal.contingency_monitor")) return null;
  if (!(await featureOn(s, "monitorContingencia"))) return null;
  const snap = await contingencySnapshot(s.ctx);
  return (
    <div className="mb-4">
      <Card title="Monitor de contingência">
        <section aria-label="Contingência" className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-3">
          <Stat label="NFC-e em contingência" value={snap.total} />
          <Stat label={`Há ${snap.alertHours} horas ou mais`} value={snap.overdue} />
          <Stat label="Mais antiga" value={snap.total ? `${snap.oldestHours} h` : "—"} />
        </section>
        {snap.total === 0 ? (
          <p className="text-sm text-ink-soft">Nenhuma NFC-e pendente por contingência nesta filial.</p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="table-base w-full text-sm">
                <thead><tr><th>NFC-e</th><th>Emissão</th><th>Onde está</th><th className="text-right">Valor</th><th>Horas</th></tr></thead>
                <tbody>
                  {snap.rows.slice(0, 20).map((r) => (
                    <tr key={r.doc.id}>
                      <td><Link href={`/fiscal/nfce/${r.doc.id}`} className="font-medium text-ink">nº {r.doc.number ?? "—"}</Link></td>
                      <td>{formatDateTime(r.doc.issuedAt ?? r.doc.createdAt)}</td>
                      <td>{r.where === "fila" ? "Fila do sistema (contingência ativa)" : "No provedor (contingência offline)"}</td>
                      <td className="text-right">{formatMoney(r.doc.total ?? 0)}</td>
                      <td>{r.hours >= snap.alertHours ? <Badge tone="bad">{r.hours}</Badge> : r.hours}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-ink-soft">A NFC-e emitida em contingência precisa chegar à SEFAZ dentro do prazo legal do estado (em geral 24 horas). Encerre a contingência ou use a retransmissão em lote assim que a conexão voltar. Este monitor só mostra: não transmite nem altera nada.</p>
          </>
        )}
      </Card>
    </div>
  );
}
