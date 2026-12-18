import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { Pencil, ShoppingCart } from "lucide-react";
import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Card, DefinitionList, Stat } from "@/components/ui/card";
import { Badge, SimBadge, StatusBadge } from "@/components/ui/badge";
import { LinkButton } from "@/components/ui/button";
import { LinkTabs } from "@/components/ui/tabs";
import { ActionButton } from "@/components/ui/action-form";
import { Timeline } from "@/components/ui/timeline";
import { EmptyState } from "@/components/ui/empty";
import { customerSummary } from "@/domain/customers";
import { dueState } from "@/domain/finance";
import { formatMoney } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatDoc, formatPhone } from "@/lib/core/text";
import { can } from "@/lib/permissions";
import { nameMap } from "@/lib/server/lookups";
import { setCustomerStatusAction, deleteCustomerAction } from "../actions";
import { listAll } from "@/lib/db";
import { today } from "@/lib/dates";
import { isFeatureOn } from "@/lib/core/settings";
import { Notice } from "@/components/ui/empty";
import { overdueParams } from "@/domain/delinquency";
import { overdueReceiveHref, overdueText, summarizeOverdue } from "@/domain/overdue";
import { collectionContext, collectionDraft } from "@/domain/collection";
import { WhatsAppCollectButton } from "../../financeiro/_components/whatsapp-collect";
import { CustomerPolicyForm } from "../../vendas/politicas/policy-form";
import { describePolicy } from "@/domain/commercial-policies";
import { canDo } from "@/lib/permissions";
import { ConsentForm } from "./consent-card";
import { CONSENT_CHANNELS, CONSENT_PURPOSES, CONSENT_SOURCES, consentHistory, consentState } from "@/domain/consents";
import { LOYALTY_MOVE_LABEL, loyaltyBalance, loyaltyEnabled, loyaltyStatement } from "@/domain/loyalty";

export const metadata = { title: "Cliente" };

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const s = await requireSession("customers");
  const { id } = await params;
  const { tab = "resumo" } = await searchParams;
  const c = await s.ctx.store.get("customers", id);
  if (!c || c.companyId !== s.ctx.companyId) notFound();
  const sum = await customerSummary(s.ctx, id);
  const users = await nameMap(s.ctx, "users");
  const addr = c.addresses?.[0];
  const base = `/clientes/${id}`;
  const t0 = today();
  // inadimplência pela política da filial (VEN-07) e cobrança pelo WhatsApp (PLA-27) nas parcelas em aberto
  const overdue = summarizeOverdue(sum.installments, await overdueParams(s.ctx.store, s.ctx.companyId, s.ctx.branchId), t0);
  const openInsts = sum.installments.filter((i) => ["open", "partial"].includes(i.status));
  const canCollect = can(s.user, "finance", "edit") && openInsts.length > 0 && (await isFeatureOn(s.ctx.store, s.ctx.companyId, s.ctx.branchId, "cobrancaWhatsapp", true));
  const waContext = canCollect && tab === "financeiro" ? await collectionContext(s.ctx.store, s.ctx.companyId, s.ctx.branchId, t0) : null;
  // fidelidade (CAD-21): saldo e extrato com o programa ligado (ou quando o cliente já tem pontos registrados)
  const loyaltyOn = await loyaltyEnabled(s.ctx.store, s.ctx.companyId, s.ctx.branchId);
  const loyalty = loyaltyOn ? await loyaltyBalance(s.ctx.store, s.ctx.companyId, id) : null;
  const statement = loyaltyOn && tab === "fidelidade" ? await loyaltyStatement(s.ctx.store, s.ctx.companyId, id, 50) : null;
  // políticas comerciais (06.23): só com o recurso ligado
  const policiesOn = await isFeatureOn(s.ctx.store, s.ctx.companyId, s.ctx.branchId, "politicasComerciais", false);
  const policyList = policiesOn ? (await listAll(s.ctx.store, "commercial_policies", { filters: [["eq", "companyId", s.ctx.companyId]], orderBy: [{ field: "name" }] })) : [];
  const currentPolicy = c.policyId ? policyList.find((p) => p.id === c.policyId) : undefined;
  const canPolicy = policiesOn && can(s.user, "customers", "edit") && canDo(s.user, "sales.policies");
  // consentimentos (24.22): só com o recurso ligado
  const consentsOn = await isFeatureOn(s.ctx.store, s.ctx.companyId, s.ctx.branchId, "consentimentos", false);
  const consents = consentsOn && tab === "resumo" ? await consentHistory(s.ctx.store, s.ctx.companyId, id) : [];
  const canConsent = consentsOn && can(s.user, "customers", "edit") && canDo(s.user, "customers.consent");
  const titles = waContext ? new Map((await listAll(s.ctx.store, "titles", { filters: [["eq", "id", [...new Set(openInsts.map((i) => i.titleId))]]] })).map((x) => [x.id, x])) : new Map();
  return (
    <>
      <PageHeader
        title={c.name}
        crumbs={[{ label: "Clientes", href: "/clientes" }, { label: c.name }]}
        badges={
          <>
            <StatusBadge kind="generic" status={c.status} />
            {c.vip && <Badge tone="accent">VIP</Badge>}
            {overdue.delinquent && <Badge tone="bad" title={overdueText(overdue)}>Inadimplente</Badge>}
            <Badge>{c.personType === "PF" ? "Pessoa física" : "Pessoa jurídica"}</Badge>
          </>
        }
        description={[c.doc ? formatDoc(c.doc) : "Sem documento", c.code].filter(Boolean).join(" · ")}
        actions={
          <>
            {can(s.user, "pdv", "create") && c.status === "active" && (
              <LinkButton href={`/pdv?cliente=${c.id}`}>
                <ShoppingCart className="size-4" /> Nova venda
              </LinkButton>
            )}
            {can(s.user, "customers", "edit") && (
              <LinkButton href={`${base}/editar`} variant="primary">
                <Pencil className="size-4" /> Editar
              </LinkButton>
            )}
            {can(s.user, "customers", "edit") &&
              (c.status === "inactive" ? (
                <ActionButton action={setCustomerStatusAction.bind(null, id, "active")} label="Reativar" />
              ) : (
                <ActionButton action={setCustomerStatusAction.bind(null, id, "inactive")} label="Inativar" confirm="Inativar o cliente? O histórico é preservado." />
              ))}
            {can(s.user, "customers", "delete") && sum.sales.length === 0 && sum.installments.length === 0 && (
              <ActionButton action={deleteCustomerAction.bind(null, id)} label="Excluir" variant="danger" confirm="Excluir definitivamente? Só é permitido sem operações." />
            )}
          </>
        }
      />
      <div className={`mb-5 grid grid-cols-2 gap-3 ${loyalty ? "lg:grid-cols-6" : "lg:grid-cols-5"}`}>
        <Stat label="Compras" value={sum.salesCount} href={`${base}?tab=compras`} />
        <Stat label="Total comprado (líquido)" value={formatMoney(sum.netTotal)} hint="Vendas − devoluções" />
        <Stat label="Ticket médio" value={formatMoney(sum.ticket)} />
        <Stat label="Em aberto" value={formatMoney(sum.openBalance)} hint={sum.overdueBalance ? `${formatMoney(sum.overdueBalance)} vencido` : "Nada vencido"} tone={sum.overdueBalance ? "bad" : "default"} href={`${base}?tab=financeiro`} />
        <Stat label="Saldo de vale-crédito" value={formatMoney(sum.voucherBalance)} href={`${base}?tab=creditos`} />
        {loyalty && <Stat label="Pontos de fidelidade" value={loyalty.points.toLocaleString("pt-BR")} hint={`${formatMoney(loyalty.value)} em resgate${loyalty.nextExpiry ? ` · ${loyalty.nextExpiry.points.toLocaleString("pt-BR")} vencem em ${formatDate(loyalty.nextExpiry.date)}` : ""}`} href={`${base}?tab=fidelidade`} />}
      </div>
      <LinkTabs
        basePath={base}
        active={tab}
        tabs={[
          { key: "resumo", label: "Cadastro" },
          { key: "compras", label: "Compras", count: sum.sales.length },
          { key: "financeiro", label: "Títulos", count: sum.installments.length },
          { key: "creditos", label: "Créditos", count: sum.vouchers.length },
          ...(loyalty ? [{ key: "fidelidade", label: "Fidelidade" }] : []),
          { key: "documentos", label: "Documentos fiscais", count: sum.documents.length },
          { key: "historico", label: "Histórico" },
        ]}
      />
      {tab === "resumo" && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Identificação e contato">
            <DefinitionList
              items={[
                { label: c.personType === "PF" ? "Nome" : "Razão social", value: c.name },
                c.personType === "PJ" && { label: "Nome fantasia", value: c.tradeName },
                { label: c.personType === "PF" ? "CPF" : "CNPJ", value: c.doc ? formatDoc(c.doc) : "—" },
                { label: "E-mail", value: c.email },
                { label: "Celular", value: formatPhone(c.mobile) || "—" },
                { label: "Telefone", value: formatPhone(c.phone) || "—" },
                c.personType === "PF" && { label: "Nascimento", value: formatDate(c.birthDate) },
                c.personType === "PF" && { label: "Gênero", value: c.gender },
                c.personType === "PF" && { label: "Estado civil", value: c.maritalStatus },
                c.personType === "PF" && { label: "Profissão", value: c.profession },
                { label: "Vendedor responsável", value: c.sellerId ? users.get(c.sellerId) : "—" },
                { label: "Promoções", value: c.acceptsPromotions ? `Aceita (${(c.promoChannels ?? []).join(", ") || "—"})` : "Não aceita" },
              ]}
            />
          </Card>
          <Card title="Endereço, fiscal e crédito">
            <DefinitionList
              items={[
                { label: "Endereço", value: addr ? `${addr.street ?? ""}, ${addr.number ?? "s/n"} ${addr.complement ?? ""} — ${addr.district ?? ""}, ${addr.cityName ?? ""}/${addr.uf ?? ""} ${addr.zip ?? ""}` : "—" },
                { label: "Inscrição estadual", value: c.ie },
                { label: "Indicador IE", value: c.ieIndicator },
                { label: "Inscrição municipal", value: c.im },
                { label: "Consumidor final", value: c.finalConsumer ? "Sim" : "Não" },
                { label: "Limite de crédito", value: formatMoney(c.creditLimit) },
                { label: "Disponível no crediário", value: c.creditLimit ? formatMoney(Math.max(0, c.creditLimit - sum.openBalance)) : "Sem limite concedido" },
                { label: "Prazo padrão", value: c.paymentTermDays ? `${c.paymentTermDays} dias` : "À vista" },
                { label: "Observações", value: c.notes },
              ]}
            />
            {(c.addresses ?? []).length > 1 && <p className="mt-3 text-xs text-slate-500">+ {(c.addresses ?? []).length - 1} endereço(s) adicional(is) — veja em Editar.</p>}
          </Card>
          {policiesOn && (
            <Card title="Política comercial">
              <p className="mb-3 text-sm text-slate-600">
                {currentPolicy ? <><span className="font-medium text-ink">{currentPolicy.name}</span>{currentPolicy.active === false ? " (inativa — não vale)" : ""}: {describePolicy(currentPolicy)}</> : "Sem política: vende como sempre."}
              </p>
              {canPolicy && <CustomerPolicyForm customerId={c.id} current={c.policyId ?? null} policies={policyList.filter((p) => p.active !== false).map((p) => ({ value: p.id, label: p.name }))} />}
            </Card>
          )}
          {consentsOn && (
            <Card title="Consentimentos (LGPD)">
              <table className="table-base mb-3 w-full text-sm">
                <thead><tr><th>Finalidade</th><th>Canal</th><th>Situação</th><th>Desde</th></tr></thead>
                <tbody>
                  {consentState(consents).map((st) => (
                    <tr key={`${st.purpose}:${st.channel}`}>
                      <td>{CONSENT_PURPOSES.find((p) => p.value === st.purpose)?.label}</td>
                      <td>{CONSENT_CHANNELS.find((p) => p.value === st.channel)?.label}</td>
                      <td>{st.granted === null ? <span className="text-slate-500">Não registrado</span> : <Badge tone={st.granted ? "good" : "bad"}>{st.granted ? "Aceitou" : "Recusou"}</Badge>}</td>
                      <td>{st.at ? formatDateTime(st.at) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {consents.length > 0 && (
                <details className="mb-3 text-xs text-slate-600">
                  <summary className="cursor-pointer">Histórico ({consents.length})</summary>
                  <ul className="mt-2 space-y-1">
                    {consents.map((h) => (
                      <li key={h.id}>{formatDateTime(h.at)} — {h.granted ? "aceite" : "recusa"}: {CONSENT_PURPOSES.find((p) => p.value === h.purpose)?.label} por {CONSENT_CHANNELS.find((p) => p.value === h.channel)?.label} ({CONSENT_SOURCES.find((p) => p.value === h.source)?.label ?? h.source}) por {users.get(h.userId) ?? "—"}{h.note ? ` — ${h.note}` : ""}</li>
                    ))}
                  </ul>
                </details>
              )}
              {canConsent && <ConsentForm customerId={c.id} purposes={[...CONSENT_PURPOSES]} channels={[...CONSENT_CHANNELS]} sources={[...CONSENT_SOURCES]} />}
            </Card>
          )}
        </div>
      )}
      {tab === "compras" && (
        <Card bodyClass="p-0">
          {sum.sales.length === 0 ? (
            <EmptyState title="Sem compras registradas" />
          ) : (
            <table className="table-base w-full text-sm">
              <thead>
                <tr><th>Venda</th><th>Data</th><th>Situação</th><th>Fiscal</th><th className="text-right">Total</th><th className="text-right">Devolvido</th></tr>
              </thead>
              <tbody>
                {sum.sales.map((x) => (
                  <tr key={x.id}>
                    <td><Link className="text-brand-700 hover:underline" href={`/vendas/${x.id}`}>nº {x.number}</Link></td>
                    <td>{formatDateTime(x.completedAt)}</td>
                    <td><StatusBadge kind="sale" status={x.status} /></td>
                    <td><StatusBadge kind="fiscal" status={x.fiscalStatus} /></td>
                    <td className="tabular text-right">{formatMoney(x.total)}</td>
                    <td className="tabular text-right">{x.returnedTotal ? formatMoney(x.returnedTotal) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}
      {tab === "financeiro" && overdue.delinquent && (
        <Notice tone="bad" title="Cliente inadimplente">
          {overdueText(overdue)} (tolerância de {overdue.graceDays} dia(s)).{" "}
          {can(s.user, "finance") && <Link className="font-medium text-brand-700 underline" href={overdueReceiveHref(id)}>Receber parcelas vencidas</Link>}
        </Notice>
      )}
      {tab === "financeiro" && (
        <Card bodyClass="p-0">
          {sum.installments.length === 0 ? (
            <EmptyState title="Sem títulos" />
          ) : (
            <table className="table-base w-full text-sm">
              <thead>
                <tr><th>Título / parcela</th><th>Vencimento</th><th>Situação</th><th className="text-right">Valor</th><th className="text-right">Saldo</th>{waContext && <th className="text-right">Cobrança</th>}</tr>
              </thead>
              <tbody>
                {sum.installments.map((i) => (
                  <tr key={i.id}>
                    <td><Link className="text-brand-700 hover:underline" href={`/financeiro/receber/${i.titleId}`}>{i.description} — {i.number}</Link></td>
                    <td>{formatDate(i.dueDate)}</td>
                    <td><StatusBadge kind="title" status={dueState(i)} /></td>
                    <td className="tabular text-right">{formatMoney(i.amount)}</td>
                    <td className="tabular text-right">{formatMoney(i.balance)}</td>
                    {waContext && (
                      <td className="text-right">
                        {["open", "partial"].includes(i.status) && titles.get(i.titleId) && (
                          <WhatsAppCollectButton draft={collectionDraft(waContext, i, titles.get(i.titleId)!, c)} title={`Cobrar no WhatsApp — ${i.description} — parcela ${i.number}`} />
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}
      {tab === "creditos" && (
        <Card bodyClass="p-0">
          {sum.vouchers.length === 0 ? (
            <EmptyState title="Sem vales-crédito" description="Vales são gerados em devoluções e trocas." />
          ) : (
            <table className="table-base w-full text-sm">
              <thead>
                <tr><th>Código</th><th>Origem</th><th>Situação</th><th>Validade</th><th className="text-right">Emitido</th><th className="text-right">Saldo</th></tr>
              </thead>
              <tbody>
                {sum.vouchers.map((v) => (
                  <tr key={v.id}>
                    <td className="font-mono">{v.code}</td>
                    <td>{v.returnId ? <Link className="text-brand-700 hover:underline" href={`/vendas/devolucoes/${v.returnId}`}>Devolução</Link> : "—"}</td>
                    <td><StatusBadge kind="generic" status={v.status === "used" ? "completed" : v.status} /></td>
                    <td>{formatDate(v.expiresAt)}</td>
                    <td className="tabular text-right">{formatMoney(v.originalAmount)}</td>
                    <td className="tabular text-right">{formatMoney(v.balance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}
      {tab === "fidelidade" && statement && loyalty && (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card title="Saldo de pontos">
            <DefinitionList
              cols={1}
              items={[
                { label: "Pontos disponíveis", value: loyalty.points.toLocaleString("pt-BR") },
                { label: "Valor em resgate", value: formatMoney(loyalty.value) },
                { label: "Próximo vencimento", value: loyalty.nextExpiry ? `${loyalty.nextExpiry.points.toLocaleString("pt-BR")} pontos em ${formatDate(loyalty.nextExpiry.date)}` : "—" },
              ]}
            />
            <p className="mt-3 text-xs text-slate-500">Pontos são acumulados nas compras identificadas e resgatados no PDV como forma de pagamento. Regras em Administração › Parâmetros › Fidelidade.</p>
          </Card>
          <Card title="Extrato de pontos" className="lg:col-span-2" bodyClass="p-0">
            {statement.moves.length === 0 ? (
              <EmptyState title="Sem movimentos de pontos" description="Os pontos aparecem aqui depois da primeira compra identificada com o programa ligado." />
            ) : (
              <table className="table-base w-full text-sm">
                <thead>
                  <tr><th>Data</th><th>Movimento</th><th>Venda</th><th>Registro (validade)</th><th className="text-right">Pontos</th></tr>
                </thead>
                <tbody>
                  {statement.moves.map((m) => {
                    const v = statement.vouchers.find((x) => x.id === m.voucherId);
                    return (
                      <tr key={m.id}>
                        <td>{formatDateTime(m.createdAt)}</td>
                        <td>{LOYALTY_MOVE_LABEL[m.kind] ?? m.kind}{m.returnId ? <Link className="ml-1 text-xs text-brand-700 hover:underline" href={`/vendas/devolucoes/${m.returnId}`}>(devolução)</Link> : null}</td>
                        <td>{m.saleId ? <Link className="text-brand-700 hover:underline" href={`/vendas/${m.saleId}`}>Ver venda</Link> : "—"}</td>
                        <td className="text-xs text-slate-600"><span className="font-mono">{v?.code ?? "—"}</span>{v?.expiresAt ? ` · vence ${formatDate(v.expiresAt)}` : ""}</td>
                        <td className={`tabular text-right ${m.amount < 0 ? "text-red-700" : "text-emerald-700"}`}>{m.amount > 0 ? "+" : ""}{m.amount.toLocaleString("pt-BR")}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </Card>
        </div>
      )}
      {tab === "documentos" && (
        <Card bodyClass="p-0">
          {sum.documents.length === 0 ? (
            <EmptyState title="Sem documentos fiscais emitidos com este CPF/CNPJ" />
          ) : (
            <table className="table-base w-full text-sm">
              <thead>
                <tr><th>Documento</th><th>Emissão</th><th>Situação</th><th className="text-right">Valor</th></tr>
              </thead>
              <tbody>
                {sum.documents.map((d) => (
                  <tr key={d.id}>
                    <td><Link className="text-brand-700 hover:underline" href={`/fiscal/${d.model}/${d.id}`}>{d.model.toUpperCase()} {d.number ? `nº ${d.number}` : d.ref}</Link></td>
                    <td>{formatDateTime(d.issuedAt)}</td>
                    <td><span className="flex flex-wrap gap-1"><StatusBadge kind="fiscal" status={d.status} /><SimBadge show={Boolean(d.isSimulated)} /></span></td>
                    <td className="tabular text-right">{formatMoney(d.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}
      {tab === "historico" && (
        <Card title="Linha do tempo">
          <Timeline store={s.ctx.store} refs={[`customer:${id}`]} />
        </Card>
      )}
    </>
  );
}
