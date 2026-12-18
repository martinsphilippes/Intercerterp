import { redirect } from "next/navigation";
import { requireSession } from "@/lib/server/session";
import { requireFeaturePage } from "@/lib/server/features";
import { PageHeader } from "@/components/ui/page-header";
import { Badge } from "@/components/ui/badge";
import { Stat } from "@/components/ui/card";
import { EmptyState, Notice } from "@/components/ui/empty";
import { ActionButton } from "@/components/ui/action-form";
import { formatDateTime } from "@/lib/dates";
import { canDo } from "@/lib/permissions";
import { listDevices } from "@/domain/mobile/devices";
import { revokeDeviceAction } from "../../celular/actions";

export const metadata = { title: "Celulares (app do gestor)" };

/**
 * Celulares cadastrados no app do gestor (37.05). Quem tem `mobile.devices` vê os aparelhos de todos e desconecta um
 * celular perdido: a sessão dele é encerrada, os avisos param e ele não aprova mais nada. Tudo fica na auditoria.
 */
export default async function Page() {
  const s = await requireSession("admin");
  await requireFeaturePage(s, "appGestor");
  if (!canDo(s.user, "mobile.devices")) redirect("/sem-permissao");
  const rows = await listDevices(s.ctx, { all: true });
  const active = rows.filter((d) => d.status === "active");
  return (
    <>
      <PageHeader
        title="Celulares (app do gestor)"
        crumbs={[{ label: "Administração" }, { label: "Celulares" }]}
        description="Aparelhos cadastrados para aprovar e receber avisos. Celular perdido ou roubado: desconecte aqui — a sessão dele é encerrada na hora."
      />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Conectados" value={active.length} />
        <Stat label="Com avisos ativos" value={active.filter((d) => d.pushActive).length} />
        <Stat label="Com PIN" value={active.filter((d) => d.hasPin).length} />
        <Stat label="Desconectados" value={rows.length - active.length} />
      </div>
      <Notice tone="info" title="Como funciona">
        O celular usa o mesmo login e as mesmas permissões do computador. Aprovar pelo celular pede a senha (ou o PIN do aparelho) de novo e fica na auditoria com o aparelho usado.
      </Notice>
      {rows.length === 0 ? (
        <EmptyState title="Nenhum celular cadastrado" description="Os aparelhos aparecem aqui quando alguém os cadastra em App do gestor → Este celular." />
      ) : (
        <div className="mt-4 overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500">
              <tr>
                <th className="px-3 py-2">Pessoa</th>
                <th className="px-3 py-2">Aparelho</th>
                <th className="px-3 py-2">Situação</th>
                <th className="px-3 py-2">Último acesso</th>
                <th className="px-3 py-2">PIN</th>
                <th className="px-3 py-2">Avisos</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((d) => (
                <tr key={d.id}>
                  <td className="px-3 py-2">{d.userName || "—"}</td>
                  <td className="px-3 py-2">
                    {d.label}
                    <div className="text-xs text-slate-500">{d.platform} · cadastrado em {formatDateTime(d.createdAt)}</div>
                  </td>
                  <td className="px-3 py-2">
                    {d.status === "active" ? (
                      <Badge tone="good">Conectado</Badge>
                    ) : (
                      <span>
                        <Badge>Desconectado</Badge>
                        <div className="text-xs text-slate-500">{formatDateTime(d.revokedAt)}{d.revokeReason ? ` · ${d.revokeReason}` : ""}</div>
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2">{formatDateTime(d.lastSeenAt)}</td>
                  <td className="px-3 py-2">{d.hasPin ? (d.pinLocked ? <Badge tone="warn">Bloqueado</Badge> : "Sim") : "Não"}</td>
                  <td className="px-3 py-2">{d.pushActive ? "Ativos" : d.pushError ? <span title={d.pushError}>Parados</span> : "—"}</td>
                  <td className="px-3 py-2 text-right">
                    {d.status === "active" && (
                      <ActionButton action={revokeDeviceAction.bind(null, d.id)} label="Desconectar" size="sm" variant="danger" askReason={`Desconectar o celular “${d.label}” de ${d.userName}? Informe o motivo (ex.: celular perdido).`} />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
