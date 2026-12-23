import { redirect } from "next/navigation";
import { requireSession } from "@/lib/server/session";
import { crediarioPdvOn, moduleDecision } from "@/lib/server/modules";
import { PageHeader } from "@/components/ui/page-header";
import { Notice } from "@/components/ui/empty";
import { LinkButton } from "@/components/ui/button";
import { listAll } from "@/lib/db";
import { sp, type SearchParams } from "@/lib/list";
import { today } from "@/lib/dates";
import { currentSession } from "@/domain/cash";
import { cartToSaleInput } from "@/domain/carts";
import { prepareSale } from "@/domain/sales";
import { getIntegration } from "@/domain/integrations";
import { pixProviderFrom } from "@/domain/payments/providers"; import { vaultPixProvider } from "@/domain/payments/pix-integrated";
import { cartIntents } from "@/domain/payments/intents";
import { nameMap } from "@/lib/server/lookups";
import { PaymentApp } from "./payment-app";
import type { NoteGate } from "./note-gate";
import { getFiscalConfig } from "@/domain/fiscal/service";
import { nfeInsteadReadiness, saleNoteRule } from "@/domain/fiscal/nfce-limit";
import { nfeBuyerMissing } from "@/domain/fiscal/nfce-rules";
import { customerOverdueStatus } from "@/domain/delinquency";
import { can, canDo } from "@/lib/permissions";
import { nonBusinessDayRule } from "@/domain/finance";
import { LOYALTY_METHOD_ID, LOYALTY_METHOD_NAME, loyaltyBalance, loyaltyEnabled, loyaltyParams } from "@/domain/loyalty";

export const metadata = { title: "Pagamento da venda" };
export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const s = await requireSession("pdv", "create");
  const params = await searchParams;
  const cartId = sp(params, "carrinho");
  if (!s.branch || !cartId) redirect("/pdv");
  const store = s.ctx.store;
  const cart = await store.get("carts", cartId);
  if (!cart || cart.companyId !== s.ctx.companyId || cart.branchId !== s.ctx.branchId) redirect("/pdv");
  if (cart.status === "converted" && cart.saleId) redirect(`/vendas/${cart.saleId}/conclusao`);
  const header = <PageHeader title="Pagamento da venda" crumbs={[{ label: "PDV", href: "/pdv" }, { label: "Pagamento" }]} />;
  if (cart.status !== "open") {
    return (
      <>
        {header}
        <Notice tone="warn" title="Atendimento indisponível">Este atendimento está {cart.status === "parked" ? "salvo como pré-venda — retome-o no PDV" : "cancelado"}.</Notice>
        <div className="mt-3"><LinkButton href="/pdv">Voltar ao PDV</LinkButton></div>
      </>
    );
  }
  const terminal = await store.getOrThrow("terminals", cart.terminalId);
  const session = await currentSession(s.ctx, terminal.id);
  // validação e total oficiais do servidor (preços vigentes, limites de desconto, estoque)
  let prep: Awaited<ReturnType<typeof prepareSale>> | null = null;
  let problem: string | null = null;
  let needsApproval = false;
  try {
    prep = await prepareSale(s.ctx, cartToSaleInput(cart, []));
  } catch (e: any) {
    problem = e?.message ?? String(e);
    // desconto acima do limite do operador: recalcula como se autorizado e pede a autorização do supervisor na conclusão
    if (e?.code === "discount_limit") {
      needsApproval = true;
      prep = await prepareSale(s.ctx, cartToSaleInput(cart, []), { approver: { ...s.user, isAdmin: true } }).catch((e2: any) => {
        problem = `${problem} ${e2?.message ?? ""}`.trim();
        return null;
      });
    }
  }
  if (!prep) {
    return (
      <>
        {header}
        <Notice tone="bad" title="O atendimento precisa de ajustes antes do pagamento">{problem}</Notice>
        <div className="mt-3"><LinkButton href="/pdv" variant="primary">Voltar ao PDV (Esc)</LinkButton></div>
      </>
    );
  }
  const crediarioOn = await crediarioPdvOn(s.ctx, s.company);
  const methods = (await listAll(store, "payment_methods", { filters: [["eq", "companyId", s.ctx.companyId], ["eq", "active", true]] }))
    .filter((m) => m.availablePdv !== false)
    // 07.27: sem a unidade do crediário, a forma de pagamento crediário não aparece no PDV
    .filter((m) => m.kind !== "crediario" || crediarioOn)
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  const terms = (await listAll(store, "payment_terms", { filters: [["eq", "companyId", s.ctx.companyId], ["eq", "active", true]] })).sort((a, b) => (a.installments ?? 1) - (b.installments ?? 1) || (a.firstDueDays ?? 0) - (b.firstDueDays ?? 0));
  const pixInteg = await getIntegration(store, s.ctx.companyId, s.ctx.branchId, "pix");
  const pixProvider = (await vaultPixProvider(store, s.ctx.companyId, s.ctx.branchId)) ?? pixProviderFrom(pixInteg);
  const cardInteg = await getIntegration(store, s.ctx.companyId, s.ctx.branchId, "card_tef");
  const intents = await cartIntents(s.ctx, cart.id);
  const customer = prep.customer;
  let creditAvailable = 0;
  if (customer?.creditLimit) {
    const open = await listAll(store, "installments", { filters: [["eq", "partyId", customer.id], ["eq", "kind", "receivable"], ["eq", "status", ["open", "partial"]]] });
    creditAvailable = Math.max(0, customer.creditLimit - open.reduce((a, i) => a + i.balance, 0));
  }
  const overdue = customer ? await customerOverdueStatus(store, s.ctx.companyId, s.ctx.branchId, customer.id) : null;
  // fidelidade (CAD-21): resgate de pontos como forma de pagamento sintética, só com o programa ligado e cliente identificado
  let loyalty: { points: number; pointValue: number; minRedeemPoints: number; nextExpiry: { date: string; points: number } | null } | null = null;
  if (customer && (await loyaltyEnabled(store, s.ctx.companyId, s.ctx.branchId))) {
    const [bal, lp] = await Promise.all([loyaltyBalance(store, s.ctx.companyId, customer.id), loyaltyParams(store, s.ctx.companyId)]);
    loyalty = { points: bal.points, pointValue: lp.pointValue, minRedeemPoints: lp.minRedeemPoints, nextExpiry: bal.nextExpiry };
  }
  let exchangeVoucher: { code: string; balance: number; returnNumber: number } | null = null;
  if (cart.exchangeReturnId) {
    const ret = await store.get("returns", cart.exchangeReturnId);
    const v = ret?.creditVoucherId ? await store.get("credit_vouchers", ret.creditVoucherId) : null;
    if (ret && v && v.status === "active") exchangeVoucher = { code: v.code, balance: v.balance, returnNumber: ret.number };
  }
  const users = await nameMap(s.ctx, "users");
  const fiscalCfg = await getFiscalConfig(store, s.ctx.companyId, s.ctx.branchId);
  const fiscalLabel = !fiscalCfg ? "Fiscal não configurado" : fiscalCfg.provider === "simulated" ? "Simulação (sem validade fiscal)" : fiscalCfg.environment === "producao" ? "Produção" : "Homologação";
  // valor acima do limite da NFC-e no estado (§89): a tela só libera o pagamento com a NF-e escolhida e o cliente completo
  const nfceOn = (await moduleDecision(s.ctx, s.company, "fiscal.nfce")).level === "full";
  const noteRule = nfceOn ? await saleNoteRule(store, s.ctx.companyId, s.ctx.branchId!, prep.calc.total) : null;
  let noteGate: NoteGate | null = null;
  if (noteRule === "buyer") noteGate = { kind: "buyer", ok: Boolean(cart.cpfOnInvoice || customer?.doc) };
  else if (noteRule === "nfe") {
    const nfeModule = await moduleDecision(s.ctx, s.company, "fiscal.nfe");
    const ready = nfeModule.level === "full" ? await nfeInsteadReadiness(store, s.ctx.companyId, s.ctx.branchId!) : { blocked: "A unidade NF-e não está habilitada para a empresa. Chame o gerente.", warning: null };
    const uf = customer?.addresses?.[0]?.uf ?? null;
    noteGate = {
      kind: "nfe", chosen: cart.noteModel === "nfe", missing: nfeBuyerMissing(customer), blocked: ready.blocked, warning: ready.warning,
      otherState: Boolean(uf && uf !== (s.branch.uf ?? s.branch.address?.uf)),
      editHref: customer && can(s.user, "customers", "edit") ? `/clientes/${customer.id}/editar` : null,
    };
  }
  return (
    <PaymentApp
      noteGate={noteGate}
      noNoteRequired={nfceOn && Boolean(fiscalCfg && fiscalCfg.nfceEnabled !== false)}
      canSkipNote={canDo(s.user, "sale.no_note")}
      cartId={cart.id}
      total={prep.calc.total}
      summary={{ subtotal: prep.calc.subtotal, discount: prep.calc.discountTotal, promo: prep.calc.promoDiscount, surcharge: prep.calc.surchargeTotal, items: prep.lines.map((l, i) => ({ name: l.sku.name ?? l.product.name, sku: l.sku.sku, qty: l.input.qty, unitCode: l.sku.unitCode ?? l.product.unitCode, total: prep!.calc.items[i].total, promoName: l.promoName })) }}
      stockWarnings={prep.stockWarnings}
      terminal={{ id: terminal.id, name: terminal.name }}
      session={session ? { id: session.id, number: session.number, operatorName: users.get(session.operatorId) ?? "—" } : null}
      customer={customer ? { id: customer.id, name: customer.name, doc: customer.doc ?? null, email: customer.email ?? null, creditLimit: customer.creditLimit ?? 0, creditAvailable } : null}
      cpfOnInvoice={cart.cpfOnInvoice ?? null}
      methods={[
        ...methods.map((m) => ({ id: m.id, name: m.name, kind: m.kind, maxInstallments: m.maxInstallments ?? 1, requiresCustomer: Boolean(m.requiresCustomer), allowsChange: Boolean(m.allowsChange) || m.kind === "cash", feeBps: m.feeBps ?? 0, hasAccount: Boolean(m.accountId) })),
        ...(loyalty ? [{ id: LOYALTY_METHOD_ID, name: LOYALTY_METHOD_NAME, kind: "loyalty", maxInstallments: 1, requiresCustomer: true, allowsChange: false, feeBps: 0, hasAccount: false }] : []),
      ]}
      loyalty={loyalty}
      terms={terms.map((t) => ({ id: t.id, name: t.name, installments: t.installments ?? 1, firstDueDays: t.firstDueDays ?? 30, intervalDays: t.intervalDays ?? 30, interestBps: t.interestBps ?? 0 }))}
      pix={{ configured: Boolean(pixProvider), provider: pixInteg?.provider ?? null, simulated: Boolean(pixProvider?.simulated), status: pixInteg?.status ?? "not_configured", label: pixProvider?.label ?? null }}
      card={{ provider: cardInteg?.provider ?? null, acquirer: cardInteg?.config?.acquirer ?? null }}
      intents={intents.map((i) => ({ id: i.id, status: i.status, amount: i.amount, reference: i.reference, qrCode: i.qrCode ?? null, qrCodeImage: i.qrCodeImage ?? null, expiresAt: i.expiresAt ?? null, isSimulated: Boolean(i.isSimulated), saleId: i.saleId ?? null }))}
      drafts={(cart.payments ?? []) as any[]}
      exchangeVoucher={exchangeVoucher}
      today={today()}
      dueRule={await nonBusinessDayRule(store, s.ctx.companyId, s.ctx.branchId)}
      initialMethodId={sp(params, "meio") || null}
      approvalNeeded={needsApproval ? problem : null}
      emitFiscal={cart.emitFiscal !== false}
      fiscalLabel={fiscalLabel}
      itemsCount={prep.lines.length}
      unitsCount={prep.lines.reduce((a, l) => a + l.input.qty, 0)}
      discountLimitBps={s.user.discountLimitBps ?? 0}
      overdue={overdue}
      canOverrideOverdue={canDo(s.user, "sale.overdue_override")}
      canViewFinance={can(s.user, "finance")}
    />
  );
}
