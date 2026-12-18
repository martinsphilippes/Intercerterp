import Link from "@/components/ui/link";
import { RefreshCw } from "lucide-react";
import { requireSession } from "@/lib/server/session";
import { requireFeaturePage } from "@/lib/server/features";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState, Notice } from "@/components/ui/empty";
import { ActionButton } from "@/components/ui/action-form";
import { formatMoney } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatDoc } from "@/lib/core/text";
import { canDo } from "@/lib/permissions";
import { dfeAccess, listDfe, MANIFEST_LABEL, SITUATION_LABEL, type ManifestKind } from "@/domain/fiscal/dfe";
import { importDfeAction, syncDfeAction } from "./actions";
import { ManifestForm } from "./manifest-form";

export const metadata = { title: "Notas recebidas (DF-e)" };

/** 03.03 + 03.04 dentro do recebimento (05.06): notas emitidas contra a filial e manifestação do destinatário. */
export default async function Page() {
  const s = await requireSession("purchases");
  await requireFeaturePage(s, "consultaDfe");
  const canQuery = canDo(s.user, "fiscal.dfe");
  const canManifest = canDo(s.user, "fiscal.dfe_manifest");
  if (!s.ctx.branchId)
    return (
      <>
        <PageHeader title="Notas recebidas (DF-e)" crumbs={[{ label: "Compras" }, { label: "Recebimentos", href: "/compras/recebimentos" }, { label: "Notas recebidas" }]} />
        <Notice tone="info" title="Selecione uma filial">As notas recebidas são consultadas pelo CNPJ de cada filial: escolha a filial no topo da tela.</Notice>
      </>
    );
  const [rows, access] = await Promise.all([canQuery || canManifest ? listDfe(s.ctx) : Promise.resolve([]), dfeAccess(s.ctx)]);
  const pendingManifest = rows.filter((r) => !r.manifest && r.situation !== "cancelada").length;
  return (
    <>
      <PageHeader
        title="Notas recebidas (DF-e)"
        crumbs={[{ label: "Compras" }, { label: "Recebimentos", href: "/compras/recebimentos" }, { label: "Notas recebidas" }]}
        description="Notas fiscais emitidas contra o CNPJ da filial, manifestação do destinatário e abertura do recebimento pela chave. A consulta só acontece quando você clica em “Consultar agora”."
        actions={canQuery && access.ok ? <ActionButton action={syncDfeAction} label="Consultar agora" variant="primary" icon={<RefreshCw className="size-4" />} /> : undefined}
      />
      {!canQuery && !canManifest && <Notice tone="warn" title="Sem permissão">Peça ao administrador a permissão “Notas recebidas: consultar”.</Notice>}
      {!access.ok && (
        <div className="mb-4">
          <Notice tone="info" title="Integração não configurada">{access.message}</Notice>
        </div>
      )}
      <section aria-label="Resumo" className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Notas recebidas" value={rows.length} />
        <Stat label="Sem manifestação" value={pendingManifest} />
        <Stat label="Com recebimento" value={rows.filter((r) => r.receiptId).length} />
        <Stat label="Última consulta" value={rows.length ? formatDateTime(rows.map((r) => String(r.fetchedAt ?? "")).sort().pop()) : "—"} />
      </section>
      <Card title="Notas" bodyClass="p-0">
        {rows.length === 0 ? (
          <EmptyState title="Nenhuma nota recebida consultada" description={canQuery && access.ok ? "Clique em “Consultar agora” para buscar no provedor." : undefined} />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base w-full text-sm">
              <thead><tr><th>Emissão</th><th>Emitente</th><th>Chave</th><th className="text-right">Valor</th><th>Situação</th><th>Manifestação</th><th className="no-print text-right">Ações</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>{r.issuedAt ? formatDate(r.issuedAt) : "—"}</td>
                    <td><div className="font-medium text-ink">{r.emitterName ?? "—"}</div><div className="text-xs text-ink-soft">{r.emitterDoc ? formatDoc(r.emitterDoc) : ""}</div></td>
                    <td className="font-mono text-xs">{r.accessKey}</td>
                    <td className="text-right">{r.total != null ? formatMoney(r.total) : "—"}</td>
                    <td><Badge tone={r.situation === "autorizada" ? "good" : r.situation === "cancelada" ? "bad" : "info"}>{SITUATION_LABEL[r.situation] ?? r.situation ?? "—"}</Badge></td>
                    <td className="text-xs">
                      {r.manifest ? <Badge tone="good">{MANIFEST_LABEL[r.manifest as ManifestKind] ?? r.manifest}</Badge> : <span className="text-ink-soft">—</span>}
                      {r.manifestError && <div className="text-red-700">{r.manifestError}</div>}
                    </td>
                    <td className="no-print">
                      <div className="flex flex-col items-end gap-2">
                        {r.receiptId ? (
                          <Link href={`/compras/recebimentos/${r.receiptId}`} className="text-sm font-medium">Ver recebimento</Link>
                        ) : (
                          canQuery && access.ok && r.situation !== "cancelada" && <ActionButton action={importDfeAction.bind(null, r.id)} label="Abrir recebimento" size="sm" />
                        )}
                        {canManifest && access.ok && r.situation !== "cancelada" && <ManifestForm id={r.id} />}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

