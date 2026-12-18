import Link from "@/components/ui/link";
import { requireSession } from "@/lib/server/session";
import { requireFeaturePage } from "@/lib/server/features";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { EmptyState, Notice } from "@/components/ui/empty";
import { buttonClass } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { can, canDo } from "@/lib/permissions";
import { sp, type SearchParams } from "@/lib/list";
import { formatDoc } from "@/lib/core/text";
import { VEHICLE_KINDS, listCarriers } from "@/domain/carriers";
import { CarrierForm, UnmarkCarrier } from "./carrier-form";

export const metadata = { title: "Transportadoras" };

/** Cadastro de transportadoras (01.10): fornecedores marcados como transportador, RNTRC e veículos. */
export default async function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const s = await requireSession("suppliers");
  await requireFeaturePage(s, "cadastroTransportadoras");
  const params = await searchParams;
  const manage = can(s.user, "suppliers", "edit") && canDo(s.user, "carriers.manage");
  const q = sp(params, "q").trim().toLowerCase();
  const { carriers, others } = await listCarriers(s.ctx, manage && q.length >= 2);
  const candidates = others.filter((o) => String(o.searchText ?? `${o.name} ${o.tradeName ?? ""}`).toLowerCase().includes(q)).slice(0, 20);
  const kinds = VEHICLE_KINDS.map((k) => ({ value: k.value, label: k.label }));
  const kindLabel = new Map<string, string>(kinds.map((k) => [k.value, k.label]));
  const editing = sp(params, "editar");
  return (
    <>
      <PageHeader
        title="Transportadoras"
        crumbs={[{ label: "Fornecedores", href: "/fornecedores" }, { label: "Transportadoras" }]}
        description="Fornecedores que fazem transporte: RNTRC e veículos. A NF-e (passo Transporte) e o MDF-e usam o mesmo cadastro."
        actions={can(s.user, "suppliers", "create") ? <Link href="/fornecedores/novo" className={buttonClass("secondary")}>Novo fornecedor</Link> : undefined}
      />
      <section aria-label="Resumo" className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Transportadoras" value={carriers.length} />
        <Stat label="Sem RNTRC" value={carriers.filter((c) => !c.rntrc).length} />
        <Stat label="Veículos" value={carriers.reduce((a, c) => a + (c.carrierVehicles ?? []).length, 0)} />
      </section>
      <div className="grid gap-4 2xl:grid-cols-3 [&>*]:min-w-0">
        <Card className="2xl:col-span-2" title="Transportadoras" bodyClass="p-0">
          {carriers.length === 0 ? (
            <EmptyState title="Nenhuma transportadora" description={manage ? "Busque ao lado um fornecedor para marcar como transportadora." : undefined} />
          ) : (
            <div className="overflow-x-auto">
              <table className="table-base w-full text-sm">
                <thead><tr><th>Transportadora</th><th>CNPJ/CPF</th><th>RNTRC</th><th>Veículos</th>{manage && <th className="no-print text-right">Ações</th>}</tr></thead>
                <tbody>
                  {carriers.map((c) => (
                    <tr key={c.id} className={editing === c.id ? "bg-brand-50/60" : undefined}>
                      <td><Link href={`/fornecedores/${c.id}`} className="font-medium text-ink">{c.tradeName || c.name}</Link></td>
                      <td>{c.doc ? formatDoc(c.doc) : "—"}</td>
                      <td>{c.rntrc ?? "—"}</td>
                      <td className="text-xs">{(c.carrierVehicles ?? []).map((v: { plate: string; uf: string; kind: string }) => `${v.plate} (${v.uf}, ${kindLabel.get(v.kind) ?? v.kind})`).join("; ") || "—"}</td>
                      {manage && (
                        <td className="no-print text-right">
                          <Link href={`/fornecedores/transportadoras?editar=${c.id}#form-transp`} className={buttonClass("ghost", "sm")}>Editar</Link>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <div id="form-transp" className="scroll-mt-20 space-y-4">
          {manage ? (
            <>
              {(() => {
                const c = carriers.find((x) => x.id === editing);
                return c ? (
                  <Card title={`Editar — ${c.tradeName || c.name}`} actions={<UnmarkCarrier supplierId={c.id} />}>
                    <CarrierForm key={c.id} supplierId={c.id} rntrc={c.rntrc ?? null} vehicles={c.carrierVehicles ?? []} kinds={kinds} />
                  </Card>
                ) : null;
              })()}
              <Card title="Marcar fornecedor como transportadora">
                <form className="flex items-end gap-2" role="search">
                  <Field label="Fornecedor" htmlFor="q" className="flex-1"><Input id="q" name="q" defaultValue={sp(params, "q")} placeholder="Nome ou CNPJ" /></Field>
                  <button type="submit" className={buttonClass("secondary")}>Buscar</button>
                </form>
                {candidates.map((o) => (
                  <div key={o.id} className="mt-3 rounded-md border border-line p-3">
                    <p className="mb-2 text-sm font-medium text-ink">{o.tradeName || o.name}</p>
                    <CarrierForm supplierId={o.id} rntrc={o.rntrc ?? null} vehicles={[]} kinds={kinds} mark />
                  </div>
                ))}
                {q.length >= 2 && candidates.length === 0 && <p className="mt-3 text-sm text-slate-500">Nenhum fornecedor encontrado (ou já é transportadora).</p>}
              </Card>
            </>
          ) : (
            <Notice tone="info">Para alterar transportadoras é preciso a permissão “Transportadoras”.</Notice>
          )}
        </div>
      </div>
    </>
  );
}
