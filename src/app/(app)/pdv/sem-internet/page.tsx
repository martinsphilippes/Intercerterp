import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Notice } from "@/components/ui/empty";
import { LinkButton } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { listAll } from "@/lib/db";
import { canDo } from "@/lib/permissions";
import { formatMoney } from "@/lib/money";
import { formatDateTime } from "@/lib/dates";
import { currentSession } from "@/domain/cash";
import { NFCE_BRANCH, OFFLINE_HARD_BLOCKS, OFFLINE_MAX_HOURS, listOfflineSales, offlineBlockReason, pdvOfflineSettings, realNfceBranch } from "@/domain/pdv-offline";
import { OfflinePixForm, OfflineSwitch, PendingActions } from "./forms";

export const metadata = { title: "PDV sem internet" };
export const dynamic = "force-dynamic";

const STATUS: Record<string, { label: string; tone: "warn" | "good" | "neutral" }> = {
  pending: { label: "Pendente", tone: "warn" },
  synced: { label: "Concluída", tone: "good" },
  discarded: { label: "Descartada", tone: "neutral" },
};

/** PDV sem internet (07.18): preparar o caixa, ligar na filial e resolver as pendências de sincronização. */
export default async function Page() {
  const s = await requireSession("pdv");
  const crumbs = [{ label: "Vendas e caixa" }, { label: "PDV", href: "/pdv" }, { label: "Sem internet" }];
  if (!s.branch) {
    return (
      <>
        <PageHeader title="PDV sem internet" crumbs={crumbs} />
        <Notice tone="warn" title="Selecione uma filial">A venda sem internet é preparada por filial e por caixa. Troque a unidade no topo da tela.</Notice>
      </>
    );
  }
  const store = s.ctx.store;
  const branchId = s.branch.id;
  const canSell = canDo(s.user, "pdv.offline");
  const canManage = canDo(s.user, "pdv.offline_manage");
  const settings = await pdvOfflineSettings(store, s.ctx.companyId, branchId);
  const block = await offlineBlockReason(store, s.ctx.companyId, branchId);
  const realNfce = await realNfceBranch(store, s.ctx.companyId, branchId);
  const terminals = (await listAll(store, "terminals", { filters: [["eq", "branchId", branchId]] })).filter((t) => t.active !== false && t.companyId === s.ctx.companyId);
  const sessions = new Map(await Promise.all(terminals.map(async (t) => [t.id, await currentSession(s.ctx, t.id)] as const)));
  const rows = canManage ? await listOfflineSales(s.ctx, { limit: 300 }) : [];
  const pending = rows.filter((r) => r.status === "pending");
  const recent = rows.filter((r) => r.status !== "pending").slice(0, 30);

  return (
    <>
      <PageHeader title="PDV sem internet" crumbs={crumbs} description={`Venda no caixa mesmo sem internet, por até ${OFFLINE_MAX_HOURS} horas. As vendas ficam guardadas no aparelho e são enviadas sozinhas quando a internet volta.`} />

      {canManage && (
        <section className="mb-6 rounded-xl border bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold">Nesta filial ({s.branch.name})</h2>
              <p className="text-sm text-slate-600">{settings.enabled ? "Venda sem internet ligada." : "Venda sem internet desligada (padrão)."} {realNfce && "Esta filial emite NFC-e de verdade: o caixa não vende sem internet. A saída é a internet reserva (chip ou roteador 4G)."}</p>
            </div>
            <OfflineSwitch branchId={branchId} enabled={settings.enabled} />
          </div>
          <div className="mt-4 border-t pt-4">
            <h3 className="font-medium">Pix sem internet (“Pix a conferir”)</h3>
            <p className="mb-2 text-sm text-slate-600">
              {settings.pixEnabled ? `Ligado: o caixa registra Pix sem internet até ${formatMoney(settings.pixMaxPerSale)} por venda.` : "Desligado (padrão). Para ligar, defina o valor máximo por venda."}{" "}
              O cliente paga na chave ou no QR Code fixo da loja e o caixa registra como “Pix a conferir”. Quando a internet volta, a venda entra na conferência de 24 horas (Financeiro › Pix) e, no fechamento do caixa, aparece em linha separada. Exige o Pix integrado ligado.
            </p>
            <OfflinePixForm branchId={branchId} enabled={settings.pixEnabled} maxPerSale={settings.pixMaxPerSale} />
          </div>
        </section>
      )}

      {canSell ? (
        <section className="mb-6 rounded-xl border bg-white p-4">
          <h2 className="font-semibold">Preparar o caixa</h2>
          <p className="mt-1 text-sm text-slate-600">Com internet e com o seu caixa aberto, prepare o aparelho do caixa. Se a internet cair, abra o endereço <strong>/pdv-offline</strong> neste aparelho (ou o link na página “sem conexão”).</p>
          {block ? (
            <Notice tone="warn" title="Indisponível nesta filial">{block}</Notice>
          ) : (
            <ul className="mt-3 divide-y">
              {terminals.map((t) => {
                const sess = sessions.get(t.id);
                const mine = sess && sess.operatorId === s.user.id;
                return (
                  <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span>{t.name} <span className="text-sm text-slate-500">{sess ? (mine ? "— seu caixa está aberto" : "— caixa aberto por outro operador") : "— caixa fechado"}</span></span>
                    {mine ? <LinkButton href={`/pdv-offline?terminal=${encodeURIComponent(t.id)}`} size="sm" variant="primary">Preparar este caixa</LinkButton> : <LinkButton href={`/pdv?terminal=${encodeURIComponent(t.id)}`} size="sm">Abrir o caixa no PDV</LinkButton>}
                  </li>
                );
              })}
              {!terminals.length && <li className="py-2 text-sm text-slate-500">Nenhum terminal ativo nesta filial.</li>}
            </ul>
          )}
        </section>
      ) : (
        !canManage && <Notice tone="warn" title="Sem permissão">Peça ao administrador a permissão “PDV sem internet: baixar o pacote do caixa, vender sem internet e sincronizar”.</Notice>
      )}

      {canManage && (
        <section className="rounded-xl border bg-white p-4">
          <h2 className="font-semibold">Pendências de sincronização ({pending.length})</h2>
          <p className="mt-1 text-sm text-slate-600">Vendas feitas sem internet que não puderam ser concluídas sozinhas: o preço mudou, faltou estoque, o caixa estava fechado, a venda saiu da janela de {OFFLINE_MAX_HOURS} horas, a forma de pagamento não vale sem internet ou a filial passou a emitir NFC-e (aí só o gerente decide).</p>
          <ul className="mt-3 divide-y">
            {pending.map((r) => (
              <li key={r.id} className="space-y-2 py-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Badge tone="warn">Pendente</Badge>
                  <span>{formatDateTime(r.occurredAt)}</span>
                  <span>Cobrado: <strong>{formatMoney(r.expectedTotal)}</strong></span>
                  {r.serverTotal != null && r.serverTotal !== r.expectedTotal && <span>Regra atual: <strong>{formatMoney(r.serverTotal)}</strong></span>}
                  <span className="text-slate-600">{r.message}</span>
                </div>
                <PendingActions id={r.id} canAccept={!OFFLINE_HARD_BLOCKS.has(String(r.problem ?? ""))} nfceBranch={r.problem === NFCE_BRANCH} />
              </li>
            ))}
            {!pending.length && <li className="py-2 text-sm text-slate-500">Nenhuma pendência.</li>}
          </ul>
          {recent.length > 0 && (
            <>
              <h3 className="mt-6 font-medium">Últimas vendas sem internet</h3>
              <ul className="mt-2 divide-y text-sm">
                {recent.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-2 py-1.5">
                    <Badge tone={STATUS[r.status]?.tone ?? "neutral"}>{STATUS[r.status]?.label ?? r.status}</Badge>
                    <span>{formatDateTime(r.occurredAt)}</span>
                    <span>{formatMoney(r.expectedTotal)}</span>
                    {r.saleId && <a className="text-blue-700 underline" href={`/vendas/${r.saleId}`}>Venda nº {r.saleNumber}</a>}
                    {r.reason && <span className="text-slate-600">Motivo: {r.reason}</span>}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
    </>
  );
}
