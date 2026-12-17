import { notFound } from "next/navigation";
import { canViewBranch } from "../../queries";
import { requireSession } from "@/lib/server/session";
import { listAll } from "@/lib/db";
import { formatMoney, formatQty } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatDoc } from "@/lib/core/text";
import { nameMap } from "@/lib/server/lookups";
import { LinkButton } from "@/components/ui/button";
import { AutoPrint } from "../../sale-widgets";
import { PrintStyles } from "../../print-styles";
import { MODEL_NAME } from "../../labels";
import { DOC_STATUS_LABEL } from "@/domain/fiscal/service";
import { loyaltyBalance, loyaltyEnabled } from "@/domain/loyalty";
import { receiptText } from "@/domain/receipt-text";
import { ConnectorPrint } from "./connector-print";

export const metadata = { title: "Recibo da venda" };

/** Recibo (comprovante não fiscal) para impressora térmica 80 mm via navegador. */
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ print?: string }> }) {
  const s = await requireSession("sales");
  const { id } = await params;
  const { print } = await searchParams;
  const store = s.ctx.store;
  const sale = await store.get("sales", id);
  if (!sale || sale.companyId !== s.ctx.companyId || !canViewBranch(s.ctx, sale.branchId)) notFound();
  const [items, payments, users, terminals] = await Promise.all([
    listAll(store, "sale_items", { filters: [["eq", "saleId", id]], orderBy: [{ field: "seq" }] }),
    listAll(store, "sale_payments", { filters: [["eq", "saleId", id]], orderBy: [{ field: "seq" }] }),
    nameMap(s.ctx, "users"),
    nameMap(s.ctx, "terminals"),
  ]);
  const company = await store.get("companies", sale.companyId);
  const branch = await store.get("branches", sale.branchId);
  const doc = sale.fiscalDocumentId ? await store.get("fiscal_documents", sale.fiscalDocumentId) : null;
  const installments = payments.some((p) => p.titleId && ["crediario", "boleto"].includes(p.methodKind)) ? await listAll(store, "installments", { filters: [["eq", "titleId", payments.filter((p) => ["crediario", "boleto"].includes(p.methodKind)).map((p) => p.titleId)]], orderBy: [{ field: "dueDate" }] }) : [];
  const c = sale.customerSnapshot;
  // saldo de pontos no cupom só com o programa ligado (CAD-21)
  const loyalty = sale.customerId && sale.loyaltyPoints != null && (await loyaltyEnabled(store, sale.companyId, sale.branchId)) ? await loyaltyBalance(store, sale.companyId, sale.customerId) : null;
  const addr = branch?.address;
  // 23.01: terminal com "recibo pelo conector" ligado imprime direto na térmica; os demais seguem pelo navegador
  const term = sale.terminalId ? await store.get("terminals", sale.terminalId) : null;
  const viaConnector = Boolean(term && term.status === "active" && term.printerMode === "connector" && term.connectorPrint && term.connectorUrl);
  const connectorContent = viaConnector
    ? receiptText(
        {
          companyName: company?.tradeName || company?.name || "",
          legalName: company?.name ?? null,
          cnpj: branch?.cnpj ?? company?.cnpj ?? null,
          address: addr ? `${addr.street}, ${addr.number} - ${addr.district} - ${addr.cityName}/${addr.uf}` : null,
          saleNumber: sale.number,
          when: formatDateTime(sale.completedAt),
          branchName: branch?.name ?? null,
          terminalName: sale.terminalId ? terminals.get(sale.terminalId) ?? null : null,
          operatorName: users.get(sale.operatorId) ?? null,
          customer: c ? `${c.name}${c.doc ? ` - ${formatDoc(c.doc)}` : ""}` : null,
          cancelled: sale.status === "cancelled",
          items: items.map((i) => ({ seq: i.seq, description: i.description, qty: i.qty, unitCode: i.unitCode, unitPrice: i.unitPrice, discount: Math.max(0, i.itemDiscount + i.globalDiscount), total: i.total })),
          subtotal: sale.subtotal,
          discountTotal: sale.discountTotal ?? 0,
          surchargeTotal: sale.surchargeTotal ?? 0,
          total: sale.total,
          payments: payments.map((p) => ({ label: `${p.methodName}${p.installments > 1 ? ` ${p.installments}x` : ""}`, amount: p.methodKind === "cash" ? p.received : p.amount })),
          change: sale.changeAmount ?? 0,
          fiscalLine: doc ? `${MODEL_NAME[doc.model] ?? doc.model}${doc.number ? ` n ${doc.number} serie ${doc.series}` : ""} - ${doc.status === "authorized" ? "autorizada" : DOC_STATUS_LABEL[doc.status] ?? doc.status}${doc.isSimulated ? " (SIMULACAO)" : ""}${doc.accessKey ? ` Chave: ${doc.accessKey}` : ""}` : "Sem documento fiscal vinculado.",
        },
        term?.paperWidth ?? 80,
      )
    : "";
  return (
    <div className="flex flex-col items-center gap-4">
      <PrintStyles paper="80mm" />
      <div className="no-print flex gap-2">
        {viaConnector ? <ConnectorPrint url={term!.connectorUrl} jobId={`venda-${sale.id}-recibo`} paperWidth={term!.paperWidth ?? 80} content={connectorContent} auto={print === "1"} /> : null}
        <AutoPrint enabled={print === "1" && !viaConnector} />
        <LinkButton href={`/vendas/${id}`}>Voltar à venda</LinkButton>
      </div>
      <article className="print-doc w-[80mm] bg-white p-3 font-mono text-[11px] leading-snug text-black shadow" aria-label="Recibo">
        <header className="text-center">
          <p className="text-[13px] font-bold">{company?.tradeName || company?.name}</p>
          <p>{company?.name}</p>
          <p>CNPJ {formatDoc(branch?.cnpj ?? company?.cnpj)} {branch?.ie ? `IE ${branch.ie}` : ""}</p>
          {addr && <p>{addr.street}, {addr.number} — {addr.district} — {addr.cityName}/{addr.uf}</p>}
          <p className="mt-1 border-y border-dashed border-black py-1 font-bold">COMPROVANTE DE VENDA — NÃO É DOCUMENTO FISCAL</p>
        </header>
        <p className="mt-1">Venda nº {sale.number} · {formatDateTime(sale.completedAt)}</p>
        <p>{branch?.name} · {sale.terminalId ? terminals.get(sale.terminalId) : ""} · Op.: {users.get(sale.operatorId) ?? "—"}</p>
        <p>Cliente: {c ? `${c.name}${c.doc ? " — " + formatDoc(c.doc) : ""}` : "Consumidor final"}</p>
        {sale.origin === "exchange" && <p>Troca: vale da devolução aplicado no pagamento.</p>}
        {sale.status === "cancelled" && <p className="my-1 border border-black p-1 text-center font-bold">VENDA CANCELADA em {formatDateTime(sale.cancelledAt)}</p>}
        <table className="mt-2 w-full">
          <thead>
            <tr className="border-b border-dashed border-black"><th className="text-left">Item</th><th className="text-right">Total</th></tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.id} className="align-top">
                <td className="py-0.5 pr-1">
                  {String(i.seq).padStart(3, "0")} {i.description}
                  <br />
                  {formatQty(i.qty)} {i.unitCode} × {formatMoney(i.unitPrice)}
                  {i.itemDiscount + i.globalDiscount - (i.promoDiscount ?? 0) > 0 ? ` (−${formatMoney(i.itemDiscount + i.globalDiscount - (i.promoDiscount ?? 0))})` : ""}
                  {i.promoDiscount ? (
                    <>
                      <br />
                      PROMOÇÃO {i.promoName}: −{formatMoney(i.promoDiscount)}
                    </>
                  ) : null}
                  {i.surcharge > 0 ? ` (+${formatMoney(i.surcharge)})` : ""}
                </td>
                <td className="py-0.5 text-right">{formatMoney(i.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="mt-1 border-t border-dashed border-black pt-1">
          <p className="flex justify-between"><span>Subtotal</span><span>{formatMoney(sale.subtotal)}</span></p>
          {sale.discountTotal > 0 && <p className="flex justify-between"><span>Descontos</span><span>−{formatMoney(sale.discountTotal)}</span></p>}
          {items.some((i) => i.promoDiscount) && <p className="flex justify-between"><span>· economia em promoções</span><span>{formatMoney(items.reduce((a, i) => a + (i.promoDiscount ?? 0), 0))}</span></p>}
          {sale.surchargeTotal > 0 && <p className="flex justify-between"><span>Acréscimos</span><span>+{formatMoney(sale.surchargeTotal)}</span></p>}
          <p className="flex justify-between text-[13px] font-bold"><span>TOTAL</span><span>{formatMoney(sale.total)}</span></p>
        </div>
        <div className="mt-1 border-t border-dashed border-black pt-1">
          {payments.map((p) => (
            <p key={p.id} className="flex justify-between">
              <span>{p.methodName}{p.installments > 1 ? ` ${p.installments}x` : ""}{p.nsu ? ` NSU ${p.nsu}` : ""}{p.loyaltyPoints ? ` (${p.loyaltyPoints} pts)` : ""}</span>
              <span>{formatMoney(p.methodKind === "cash" ? p.received : p.amount)}</span>
            </p>
          ))}
          {sale.changeAmount > 0 && <p className="flex justify-between font-bold"><span>Troco</span><span>{formatMoney(sale.changeAmount)}</span></p>}
        </div>
        {sale.loyaltyPoints != null && sale.customerId && (
          <div className="mt-1 border-t border-dashed border-black pt-1">
            <p className="font-bold">Programa de fidelidade</p>
            <p className="flex justify-between"><span>Pontos nesta compra</span><span>{sale.loyaltyPoints}</span></p>
            {loyalty && <p className="flex justify-between"><span>Saldo atual</span><span>{loyalty.points} ({formatMoney(loyalty.value)})</span></p>}
            {loyalty?.nextExpiry && <p>{loyalty.nextExpiry.points} pontos vencem em {formatDate(loyalty.nextExpiry.date)}</p>}
          </div>
        )}
        {installments.length > 0 && (
          <div className="mt-1 border-t border-dashed border-black pt-1">
            <p className="font-bold">Parcelas a prazo</p>
            {installments.map((i) => <p key={i.id} className="flex justify-between"><span>{i.number}ª — venc. {formatDate(i.dueDate)}</span><span>{formatMoney(i.amount)}</span></p>)}
            <p className="mt-3 border-t border-black pt-1 text-center">Assinatura do cliente</p>
          </div>
        )}
        <footer className="mt-2 border-t border-dashed border-black pt-1 text-center">
          {doc ? (
            <p>
              {MODEL_NAME[doc.model] ?? doc.model} {doc.number ? `nº ${doc.number} série ${doc.series}` : ""} — {doc.status === "authorized" ? "autorizada" : `situação: ${DOC_STATUS_LABEL[doc.status] ?? doc.status}`}
              {doc.isSimulated ? " (SIMULAÇÃO, sem validade fiscal)" : ""}
              {doc.accessKey && <span className="block break-all">Chave: {doc.accessKey.replace(/(\d{4})(?=\d)/g, "$1 ")}</span>}
            </p>
          ) : (
            <p>Sem documento fiscal vinculado.</p>
          )}
          <p className="mt-1">Obrigado pela preferência!</p>
          <p className="text-[9px]">Impresso em {formatDateTime(new Date().toISOString())}</p>
        </footer>
      </article>
    </div>
  );
}
