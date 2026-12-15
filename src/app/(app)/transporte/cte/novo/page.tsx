import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Notice } from "@/components/ui/empty";
import { canDo } from "@/lib/permissions";
import { addDays, toLocalDate } from "@/lib/dates";
import { listAll } from "@/lib/db";
import { cteSettings } from "@/domain/transport/cte";
import { NewCteForm } from "../forms";

export const metadata = { title: "Novo CT-e" };
export const dynamic = "force-dynamic";

/** Clientes com endereço completo (município IBGE e UF): só eles podem ser remetente ou destinatário. */
export default async function Page() {
  const s = await requireSession("fiscal", "create");
  const crumbs = [{ label: "Fiscal" }, { label: "CT-e", href: "/transporte/cte" }, { label: "Novo" }];
  if (!s.branch || !canDo(s.user, "cte.issue")) {
    return (
      <>
        <PageHeader title="Novo CT-e" crumbs={crumbs} />
        <Notice tone="warn" title={s.branch ? "Sem permissão" : "Selecione uma filial"}>{s.branch ? "Peça ao administrador a permissão “CT-e: montar e emitir”." : "O CT-e é emitido pela filial que presta o serviço."}</Notice>
      </>
    );
  }
  const settings = await cteSettings(s.ctx);
  const customers = await listAll(s.ctx.store, "customers", { filters: [["eq", "companyId", s.ctx.companyId]] });
  const parties = customers
    .filter((c) => c.status !== "inactive" && c.doc && Array.isArray(c.addresses) && c.addresses.some((a: any) => a?.cityCode && a?.uf))
    .map((c) => {
      const a = c.addresses.find((x: any) => x?.main) ?? c.addresses[0];
      return { id: c.id, label: `${c.name} — ${a?.cityName ?? ""}/${a?.uf ?? ""}` };
    })
    .sort((a, b) => a.label.localeCompare(b.label, "pt-BR"));
  return (
    <>
      <PageHeader title="Novo CT-e" crumbs={crumbs} description="Escolha remetente e destinatário, informe o frete e as notas da carga. Impostos e trajeto o sistema calcula." />
      {!settings.rntrc ? (
        <Notice tone="warn" title="Falta o RNTRC">Informe o RNTRC da empresa em Transporte → CT-e antes do primeiro CT-e.</Notice>
      ) : parties.length < 2 ? (
        <Notice tone="warn" title="Falta cadastro">Cadastre remetente e destinatário em Clientes, com endereço e código IBGE do município.</Notice>
      ) : (
        <div className="rounded-xl border bg-white p-4">
          <NewCteForm parties={parties} dueDate={addDays(toLocalDate(new Date()), settings.dueDays)} />
        </div>
      )}
    </>
  );
}
