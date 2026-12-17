import Link from "@/components/ui/link";
import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty";
import { formatDateTime } from "@/lib/dates";
import { nameMap } from "@/lib/server/lookups";
import { equipmentOverview, type Health } from "@/domain/equipment-monitor";
import { PRINTER_MODES } from "@/domain/terminals";

export const metadata = { title: "Monitoramento de equipamentos" };
export const dynamic = "force-dynamic";

const TONE: Record<Health, "good" | "warn" | "bad" | "neutral"> = { ok: "good", warn: "warn", bad: "bad", idle: "neutral" };
const LABEL: Record<Health, string> = { ok: "Normal", warn: "Atenção", bad: "Problema", idle: "Parado" };

/** Monitoramento de equipamentos (23.16): situação dos terminais do PDV e dos aparelhos de consulta de preços. Somente leitura. */
export default async function Page() {
  const s = await requireSession("admin");
  const [{ terminals, devices }, branches, users] = await Promise.all([equipmentOverview(s.ctx), nameMap(s.ctx, "branches"), nameMap(s.ctx, "users")]);
  const all = [...terminals.map((t) => t.health), ...devices.map((d) => d.health)];
  const printer = new Map(PRINTER_MODES.map((m) => [m.value, m.label.split(" (")[0]]));
  return (
    <>
      <PageHeader
        title="Monitoramento de equipamentos"
        crumbs={[{ label: "Administração" }, { label: "Terminais do PDV", href: "/administracao/terminais" }, { label: "Monitoramento" }]}
        description="Situação de cada caixa e de cada aparelho de consulta de preços, a partir do que o sistema já registra (caixa aberto, última venda, teste da impressora e vendas sem internet pendentes). Nada é enviado aos equipamentos."
      />
      <section aria-label="Resumo" className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Normais" value={all.filter((h) => h === "ok").length} />
        <Stat label="Com atenção" value={all.filter((h) => h === "warn").length} />
        <Stat label="Com problema" value={all.filter((h) => h === "bad").length} />
        <Stat label="Parados ou inativos" value={all.filter((h) => h === "idle").length} />
      </section>
      <div className="space-y-4">
        <Card title="Terminais do PDV" bodyClass="p-0">
          {terminals.length === 0 ? (
            <EmptyState title="Nenhum terminal cadastrado" />
          ) : (
            <div className="overflow-x-auto">
              <table className="table-base w-full text-sm">
                <thead>
                  <tr><th>Terminal</th><th>Situação</th><th>Caixa</th><th>Última venda (7 dias)</th><th>Impressora / último teste</th><th>Observações</th></tr>
                </thead>
                <tbody>
                  {terminals.map((t) => (
                    <tr key={t.id}>
                      <td>
                        <Link className="font-medium text-brand-700 hover:underline" href={`/administracao/terminais/${t.id}`}>{t.code} — {t.name}</Link>
                        <span className="block text-xs text-slate-500">{branches.get(t.branchId) ?? ""}</span>
                      </td>
                      <td><Badge tone={TONE[t.health]}>{LABEL[t.health]}</Badge></td>
                      <td className="text-xs">{t.session ? <>Aberto desde {formatDateTime(t.session.openedAt)}<span className="block text-slate-500">{users.get(t.session.operatorId) ?? ""}</span></> : <span className="text-slate-400">Fechado</span>}</td>
                      <td className="text-xs">{t.lastSaleAt ? formatDateTime(t.lastSaleAt) : <span className="text-slate-400">—</span>}</td>
                      <td className="text-xs">
                        {printer.get(t.printerMode) ?? t.printerMode}
                        <span className="block text-slate-500" title={t.lastPrinterTestResult ?? ""}>{t.lastPrinterTestAt ? formatDateTime(t.lastPrinterTestAt) : "Nunca testada"}</span>
                      </td>
                      <td className="text-xs text-slate-600">{t.issues.length ? t.issues.join(" · ") : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card title="Consulta de preços" bodyClass="p-0">
          {devices.length === 0 ? (
            <EmptyState title="Nenhum aparelho de consulta de preços" />
          ) : (
            <div className="overflow-x-auto">
              <table className="table-base w-full text-sm">
                <thead>
                  <tr><th>Aparelho</th><th>Situação</th><th>Último contato</th><th className="text-right">Consultas</th></tr>
                </thead>
                <tbody>
                  {devices.map((d) => (
                    <tr key={d.id}>
                      <td><span className="font-medium text-ink">{d.name}</span><span className="block text-xs text-slate-500">{branches.get(d.branchId) ?? ""}</span></td>
                      <td><Badge tone={TONE[d.health]}>{d.label}</Badge></td>
                      <td className="text-xs">{d.lastSeenAt ? formatDateTime(d.lastSeenAt) : "—"}</td>
                      <td className="tabular text-right">{d.queries}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
