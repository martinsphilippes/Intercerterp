import Link from "@/components/ui/link";
import { Pencil } from "lucide-react";
import { requireSession } from "@/lib/server/session";
import { requireFeaturePage } from "@/lib/server/features";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { EmptyState, Notice } from "@/components/ui/empty";
import { can, canDo } from "@/lib/permissions";
import { sp, type SearchParams } from "@/lib/list";
import { listAll } from "@/lib/db";
import { METHOD_KINDS } from "@/domain/finance";
import { describePolicy, listPolicies } from "@/domain/commercial-policies";
import { PolicyForm, type PolicyFormValue } from "./policy-form";

export const metadata = { title: "Políticas comerciais" };

/** Políticas comerciais (06.23): desconto máximo, formas de pagamento e pedido mínimo por grupo de clientes. */
export default async function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const s = await requireSession("sales");
  await requireFeaturePage(s, "politicasComerciais");
  const params = await searchParams;
  const manage = can(s.user, "sales", "edit") && canDo(s.user, "sales.policies");
  const policies = await listPolicies(s.ctx);
  const linked = policies.length === 0 ? [] : await listAll(s.ctx.store, "customers", { filters: [["eq", "companyId", s.ctx.companyId], ["eq", "policyId", policies.map((p) => p.id)]] });
  const count = new Map<string, number>();
  for (const c of linked) if (c.policyId) count.set(c.policyId, (count.get(c.policyId) ?? 0) + 1);
  const toForm = (p: (typeof policies)[number]): PolicyFormValue => ({ id: p.id, name: p.name, maxDiscountBps: p.maxDiscountBps ?? null, allowedMethodKinds: p.allowedMethodKinds ?? [], minTotal: p.minTotal ?? null, notes: p.notes ?? null, active: p.active !== false });
  const editId = sp(params, "editar");
  const editing = manage && editId ? policies.find((p) => p.id === editId) : undefined;
  return (
    <>
      <PageHeader
        title="Políticas comerciais"
        crumbs={[{ label: "Vendas" }, { label: "Políticas comerciais" }]}
        description="Regras de venda por cliente: desconto manual máximo, formas de pagamento aceitas e pedido mínimo. Vincule a política no cadastro do cliente; o PDV confere ao finalizar a venda. Cliente sem política vende como sempre."
      />
      <section aria-label="Resumo" className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Políticas ativas" value={policies.filter((p) => p.active !== false).length} />
        <Stat label="Clientes com política" value={linked.length} />
      </section>
      <div className="grid gap-4 2xl:grid-cols-3 [&>*]:min-w-0">
        <Card className="2xl:col-span-2" title="Políticas" bodyClass="p-0">
          {policies.length === 0 ? (
            <EmptyState title="Nenhuma política cadastrada" description={manage ? "Cadastre ao lado a primeira política." : undefined} />
          ) : (
            <div className="overflow-x-auto">
              <table className="table-base w-full text-sm">
                <thead>
                  <tr>
                    <th>Política</th>
                    <th>Regras</th>
                    <th className="text-right">Clientes</th>
                    <th>Situação</th>
                    {manage && <th className="no-print text-right">Ações</th>}
                  </tr>
                </thead>
                <tbody>
                  {policies.map((p) => (
                    <tr key={p.id} className={editId === p.id ? "bg-brand-50/60" : undefined}>
                      <td className="font-medium text-ink">{p.name}</td>
                      <td className="text-xs text-slate-600">{describePolicy(p)}</td>
                      <td className="tabular text-right">{count.get(p.id) ?? 0}</td>
                      <td>
                        <Badge tone={p.active !== false ? "good" : "neutral"}>{p.active !== false ? "Ativa" : "Inativa"}</Badge>
                      </td>
                      {manage && (
                        <td className="no-print text-right">
                          <Link href={`/vendas/politicas?editar=${p.id}#form-politica`} className={buttonClass("ghost", "sm")} aria-label={`Editar ${p.name}`}>
                            <Pencil className="size-4" />
                          </Link>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="border-t border-line px-4 py-2 text-xs text-slate-500">
            Quem tem a permissão de desconto acima do limite (ou a autorização do gerente no caixa) pode passar do desconto máximo. Formas de pagamento e pedido mínimo valem sempre.
          </p>
        </Card>
        <div id="form-politica" className="scroll-mt-20">
          {editing ? (
            <Card title={`Editar — ${editing.name}`}>
              <PolicyForm key={editing.id} policy={toForm(editing)} methods={METHOD_KINDS} />
            </Card>
          ) : manage ? (
            <Card title="Nova política">
              <PolicyForm methods={METHOD_KINDS} />
            </Card>
          ) : (
            <Notice tone="info">Para cadastrar políticas é preciso a permissão “Políticas comerciais”.</Notice>
          )}
        </div>
      </div>
    </>
  );
}
