import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty";
import { canDo } from "@/lib/permissions";
import { TP_CAR_LABEL, TP_ROD_LABEL, listVehicles } from "@/domain/transport/fleet";
import { ActiveToggle, VehicleForm } from "../forms";

export const metadata = { title: "Veículos" };
export const dynamic = "force-dynamic";

/** Transporte (40.01): veículos próprios usados no MDF-e. */
export default async function Page() {
  const s = await requireSession("fiscal");
  const canManage = canDo(s.user, "transport.manage");
  const rows = await listVehicles(s.ctx);
  const uf = String(s.branch?.uf ?? s.branch?.address?.uf ?? "SP");
  return (
    <>
      <PageHeader title="Veículos" crumbs={[{ label: "Fiscal" }, { label: "Transporte", href: "/transporte/mdfe" }, { label: "Veículos" }]} description="Caminhões, vans e reboques da empresa. São usados para montar o MDF-e." />
      {canManage && (
        <section className="mb-6 rounded-xl border bg-white p-4">
          <h2 className="mb-3 font-semibold">Novo veículo</h2>
          <VehicleForm rodLabels={TP_ROD_LABEL} carLabels={TP_CAR_LABEL} defaultUf={uf} />
        </section>
      )}
      {rows.length === 0 ? (
        <EmptyState title="Nenhum veículo cadastrado" description="Cadastre o caminhão (tração) e, se houver, os reboques." />
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-slate-600">
              <tr><th className="px-3 py-2">Placa</th><th className="px-3 py-2">Tipo</th><th className="px-3 py-2">Rodado / carroceria</th><th className="px-3 py-2">Tara / capacidade</th><th className="px-3 py-2">UF</th><th className="px-3 py-2">Situação</th><th /></tr>
            </thead>
            <tbody>
              {rows.map((v) => (
                <tr key={v.id} className="border-t">
                  <td className="px-3 py-2 font-mono">{v.plate}{v.internalCode ? <span className="ml-1 text-xs text-slate-500">({v.internalCode})</span> : null}</td>
                  <td className="px-3 py-2">{v.kind === "trailer" ? "Reboque" : "Tração"}</td>
                  <td className="px-3 py-2">{v.kind === "traction" ? `${TP_ROD_LABEL[v.bodyType] ?? "-"} / ` : ""}{TP_CAR_LABEL[v.cargoBody] ?? "-"}</td>
                  <td className="px-3 py-2">{v.tareKg} kg{v.capacityKg != null ? ` / ${v.capacityKg} kg` : ""}{v.capacityM3 != null ? ` / ${v.capacityM3} m³` : ""}</td>
                  <td className="px-3 py-2">{v.uf}</td>
                  <td className="px-3 py-2">{v.active ? <Badge tone="good">Ativo</Badge> : <Badge>Desativado</Badge>}</td>
                  <td className="px-3 py-2 text-right">{canManage && <ActiveToggle kind="vehicle" id={v.id} active={Boolean(v.active)} label={`o veículo ${v.plate}`} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
