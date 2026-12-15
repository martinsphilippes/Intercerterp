import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty";
import { canDo } from "@/lib/permissions";
import { listDrivers, maskCpf } from "@/domain/transport/fleet";
import { ActiveToggle, DriverForm } from "../forms";

export const metadata = { title: "Motoristas" };
export const dynamic = "force-dynamic";

/** Transporte (40.02): motoristas. O CPF aparece mascarado na lista (dado pessoal). */
export default async function Page() {
  const s = await requireSession("fiscal");
  const canManage = canDo(s.user, "transport.manage");
  const rows = await listDrivers(s.ctx);
  return (
    <>
      <PageHeader title="Motoristas" crumbs={[{ label: "Fiscal" }, { label: "Transporte", href: "/transporte/mdfe" }, { label: "Motoristas" }]} description="Quem dirige os veículos da empresa. Nome e CPF vão no MDF-e, como exige a SEFAZ." />
      {canManage && (
        <section className="mb-6 rounded-xl border bg-white p-4">
          <h2 className="mb-3 font-semibold">Novo motorista</h2>
          <DriverForm />
        </section>
      )}
      {rows.length === 0 ? (
        <EmptyState title="Nenhum motorista cadastrado" />
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-slate-600">
              <tr><th className="px-3 py-2">Nome</th><th className="px-3 py-2">CPF</th><th className="px-3 py-2">Situação</th><th /></tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id} className="border-t">
                  <td className="px-3 py-2">{d.name}</td>
                  <td className="px-3 py-2 font-mono">{maskCpf(d.cpf)}</td>
                  <td className="px-3 py-2">{d.active ? <Badge tone="good">Ativo</Badge> : <Badge>Desativado</Badge>}</td>
                  <td className="px-3 py-2 text-right">{canManage && <ActiveToggle kind="driver" id={d.id} active={Boolean(d.active)} label={`o motorista ${d.name}`} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
