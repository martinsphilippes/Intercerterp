import Link from "@/components/ui/link";
import { Pencil, Trash2 } from "lucide-react";
import { requireSession } from "@/lib/server/session";
import { requireFeaturePage } from "@/lib/server/features";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { ActionButton } from "@/components/ui/action-form";
import { EmptyState, Notice } from "@/components/ui/empty";
import { Checkbox, Field, Input, Select } from "@/components/ui/form";
import { can, canDo } from "@/lib/permissions";
import { sp, type SearchParams } from "@/lib/list";
import { listAll } from "@/lib/db";
import { formatPhone } from "@/lib/core/text";
import { listContacts, type ContactOwner } from "@/domain/contacts";
import { removeContactAction } from "../grupo3-actions";
import { ContactForm, type ContactFormValue } from "./contact-form";

export const metadata = { title: "Contatos" };

/** Tela única de contatos (01.17): clientes e fornecedores, com busca e manutenção. */
export default async function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const s = await requireSession("customers");
  await requireFeaturePage(s, "cadastroContatos");
  const params = await searchParams;
  const q = sp(params, "q");
  const type = (["customer", "supplier"].includes(sp(params, "tipo")) ? sp(params, "tipo") : null) as ContactOwner | null;
  const billingOnly = sp(params, "cobranca") === "1";
  const rows = await listContacts(s.ctx, { q, type, billingOnly });
  const manageFor = (t: ContactOwner) => canDo(s.user, "contacts.manage") && can(s.user, t === "customer" ? "customers" : "suppliers", "edit");
  // edição (?editar=tipo:id:índice) ou inclusão (?incluir=tipo:id)
  let form: ContactFormValue | null = null;
  const [et, eid, eidx] = sp(params, "editar").split(":");
  const [it, iid] = sp(params, "incluir").split(":");
  if ((et === "customer" || et === "supplier") && eid && manageFor(et)) {
    const r = rows.find((x) => x.ownerType === et && x.ownerId === eid && x.index === Number(eidx)) ?? (await listContacts(s.ctx, { type: et })).find((x) => x.ownerId === eid && x.index === Number(eidx));
    if (r) form = { ownerType: r.ownerType, ownerId: r.ownerId, ownerName: r.ownerName, index: r.index, name: r.name, role: r.role, email: r.email, phone: r.phone, billing: r.billing, notes: r.notes };
  } else if ((it === "customer" || it === "supplier") && iid && manageFor(it)) {
    const d = await s.ctx.store.get(it === "customer" ? "customers" : "suppliers", iid);
    if (d && d.companyId === s.ctx.companyId) form = { ownerType: it, ownerId: d.id, ownerName: String(d.tradeName || d.name), index: null };
  }
  // busca de cadastro para incluir contato
  const oq = sp(params, "dono").trim().toLowerCase();
  const owners: Array<{ type: ContactOwner; id: string; name: string }> = [];
  if (oq.length >= 2) {
    for (const t of ["customer", "supplier"] as ContactOwner[]) {
      if (!manageFor(t)) continue;
      for (const d of await listAll(s.ctx.store, t === "customer" ? "customers" : "suppliers", { filters: [["eq", "companyId", s.ctx.companyId]] }))
        if (String(d.searchText ?? `${d.name} ${d.tradeName ?? ""}`).toLowerCase().includes(oq) && owners.length < 20) owners.push({ type: t, id: d.id, name: String(d.tradeName || d.name) });
    }
  }
  const canAny = manageFor("customer") || manageFor("supplier");
  return (
    <>
      <PageHeader title="Contatos" crumbs={[{ label: "Clientes", href: "/clientes" }, { label: "Contatos" }]} description="Todos os contatos de clientes e fornecedores numa lista só. As alterações valem no cadastro do cliente ou do fornecedor." />
      <section aria-label="Resumo" className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Contatos" value={rows.length} />
        <Stat label="Contatos de cobrança" value={rows.filter((r) => r.billing).length} />
      </section>
      <form className="mb-4 flex flex-wrap items-end gap-2" role="search">
        <Field label="Buscar" htmlFor="q" className="min-w-[220px] flex-1"><Input id="q" name="q" defaultValue={q} placeholder="Nome, e-mail, telefone ou empresa" /></Field>
        <Field label="Cadastro" htmlFor="tipo"><Select id="tipo" name="tipo" defaultValue={type ?? ""} options={[{ value: "", label: "Clientes e fornecedores" }, { value: "customer", label: "Só clientes" }, { value: "supplier", label: "Só fornecedores" }]} /></Field>
        <Checkbox name="cobranca" value="1" defaultChecked={billingOnly} label="Só de cobrança" />
        <button type="submit" className={buttonClass("secondary")}>Filtrar</button>
      </form>
      <div className="grid gap-4 2xl:grid-cols-3 [&>*]:min-w-0">
        <Card className="2xl:col-span-2" title="Contatos" bodyClass="p-0">
          {rows.length === 0 ? (
            <EmptyState title="Nenhum contato encontrado" />
          ) : (
            <div className="overflow-x-auto">
              <table className="table-base w-full text-sm">
                <thead>
                  <tr><th>Contato</th><th>Cargo</th><th>E-mail</th><th>Telefone</th><th>Cadastro</th>{canAny && <th className="no-print text-right">Ações</th>}</tr>
                </thead>
                <tbody>
                  {rows.slice(0, 500).map((r) => (
                    <tr key={`${r.ownerType}:${r.ownerId}:${r.index}`}>
                      <td className="font-medium text-ink">{r.name} {r.billing && <Badge tone="info">Cobrança</Badge>}</td>
                      <td>{r.role ?? "—"}</td>
                      <td>{r.email ?? "—"}</td>
                      <td>{r.phone ? formatPhone(r.phone) : "—"}</td>
                      <td>
                        <Link href={r.ownerType === "customer" ? `/clientes/${r.ownerId}` : `/fornecedores/${r.ownerId}`}>{r.ownerName}</Link>{" "}
                        <span className="text-xs text-slate-500">({r.ownerType === "customer" ? "cliente" : "fornecedor"})</span>
                      </td>
                      {canAny && (
                        <td className="no-print text-right whitespace-nowrap">
                          {manageFor(r.ownerType) && (
                            <>
                              <Link href={`/clientes/contatos?editar=${r.ownerType}:${r.ownerId}:${r.index}#form-contato`} className={buttonClass("ghost", "sm")} aria-label={`Editar ${r.name}`}><Pencil className="size-4" /></Link>
                              <ActionButton action={removeContactAction.bind(null, r.ownerType, r.ownerId, r.index, r.name)} label={<Trash2 className="size-4" />} variant="ghost" size="sm" confirm={`Remover o contato ${r.name}?`} title={`Remover ${r.name}`} />
                            </>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
              {rows.length > 500 && <p className="px-4 py-2 text-xs text-slate-500">Mostrando 500 de {rows.length}. Refine a busca.</p>}
            </div>
          )}
        </Card>
        <div id="form-contato" className="scroll-mt-20 space-y-4">
          {form ? (
            <Card title={form.index == null ? "Novo contato" : `Editar — ${form.name}`}>
              <ContactForm key={`${form.ownerId}:${form.index}`} value={form} />
            </Card>
          ) : canAny ? (
            <Card title="Incluir contato">
              <form className="flex items-end gap-2" role="search">
                <Field label="Cliente ou fornecedor" htmlFor="dono" className="flex-1"><Input id="dono" name="dono" defaultValue={sp(params, "dono")} placeholder="Nome, CPF/CNPJ" /></Field>
                <button type="submit" className={buttonClass("secondary")}>Buscar</button>
              </form>
              {owners.length > 0 && (
                <ul className="mt-3 divide-y divide-line text-sm">
                  {owners.map((o) => (
                    <li key={`${o.type}:${o.id}`} className="flex items-center justify-between py-2">
                      <span>{o.name} <span className="text-xs text-slate-500">({o.type === "customer" ? "cliente" : "fornecedor"})</span></span>
                      <Link href={`/clientes/contatos?incluir=${o.type}:${o.id}#form-contato`} className={buttonClass("ghost", "sm")}>Incluir aqui</Link>
                    </li>
                  ))}
                </ul>
              )}
              {oq.length >= 2 && owners.length === 0 && <p className="mt-3 text-sm text-slate-500">Nenhum cadastro encontrado.</p>}
            </Card>
          ) : (
            <Notice tone="info">Para incluir ou alterar contatos é preciso a permissão “Contatos”.</Notice>
          )}
        </div>
      </div>
    </>
  );
}
