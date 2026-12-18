import Link from "@/components/ui/link";
import { Bell, CheckSquare, ChevronRight, Smartphone } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Notice } from "@/components/ui/empty";
import { LinkButton } from "@/components/ui/button";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { mobilePanel } from "@/domain/mobile/panel";
import { approvalModules, mobileSession } from "./session";

export const metadata = { title: "App do gestor" };

/**
 * App do gestor no celular (37.05) — painel do dia. Cada bloco aparece só para quem já vê o mesmo bloco no Painel do
 * gestor do computador. Valores da filial da sessão (ou de todas, no consolidado).
 */
export default async function Page() {
  const { s, device } = await mobileSession();
  const branchIds = s.consolidated ? s.branches.map((b) => b.id as string) : [s.ctx.branchId as string];
  const p = await mobilePanel(s.ctx, { branchIds, consolidated: s.consolidated, modules: await approvalModules(s) });
  const where = s.consolidated ? "Todas as filiais" : (s.branch?.name as string) ?? "";

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <PageHeader title="App do gestor" description={`${where} · hoje, ${formatDate(p.ref)}`} />

      {!device && (
        <Notice tone="info" title="Cadastre este celular">
          Para aprovar pelo celular e receber avisos, cadastre este aparelho. <Link href="/celular/aparelho" className="font-medium underline">Cadastrar agora</Link>
        </Notice>
      )}

      <div className="grid grid-cols-2 gap-3">
        <Link href="/celular/aprovacoes" className="rounded-xl border bg-white p-4 shadow-sm">
          <div className="flex items-center gap-2 text-sm text-slate-500"><CheckSquare className="size-4" /> Aprovações</div>
          <div className="mt-1 text-2xl font-semibold">{p.approvals.total}</div>
          <div className="text-xs text-slate-500">{p.approvals.ready} para decidir agora</div>
        </Link>
        <Link href="/celular/avisos" className="rounded-xl border bg-white p-4 shadow-sm">
          <div className="flex items-center gap-2 text-sm text-slate-500"><Bell className="size-4" /> Avisos</div>
          <div className="mt-1 text-2xl font-semibold">{p.unread}</div>
          <div className="text-xs text-slate-500">não lidos</div>
        </Link>
      </div>

      {p.sales && (
        <Card title="Vendas de hoje">
          <div className="grid grid-cols-3 gap-3">
            <Stat label="Vendas" value={p.sales.count} />
            <Stat label="Receita" value={formatMoney(p.sales.net)} />
            <Stat label="Ticket médio" value={p.sales.ticket == null ? "—" : formatMoney(p.sales.ticket)} />
          </div>
        </Card>
      )}

      {p.openCash != null && (
        <Card title="Caixa">
          <Stat label="Caixas abertos agora" value={p.openCash} />
        </Card>
      )}

      {p.pixOffline && p.pixOffline.count > 0 && (
        <Notice tone="bad">
          {p.pixOffline.count} Pix de venda sem internet sem recebimento em 24 h ({formatMoney(p.pixOffline.amount)}). Confira no extrato do banco.{" "}
          <Link href="/celular/avisos" className="font-medium underline">Ver avisos</Link>
        </Notice>
      )}

      {p.finance && (
        <Card title="Financeiro">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Stat label="A receber vencido" value={formatMoney(p.finance.receivableOverdue.amount)} hint={`${p.finance.receivableOverdue.count} parcela(s)`} tone={p.finance.receivableOverdue.count ? "bad" : "default"} />
            <Stat label="A pagar hoje" value={formatMoney(p.finance.payableToday.amount)} hint={`${p.finance.payableToday.count} conta(s)`} tone={p.finance.payableToday.count ? "warn" : "default"} />
            <Stat label="A pagar vencido" value={formatMoney(p.finance.payableOverdue.amount)} hint={`${p.finance.payableOverdue.count} conta(s)`} tone={p.finance.payableOverdue.count ? "bad" : "default"} />
          </div>
        </Card>
      )}

      <div className="flex flex-col gap-2">
        <LinkButton href="/celular/aparelho" variant="secondary" className="justify-between">
          <span className="flex items-center gap-2"><Smartphone className="size-4" /> Este celular (cadastro, PIN e avisos)</span>
          <ChevronRight className="size-4" />
        </LinkButton>
        <LinkButton href="/dashboard" variant="ghost">Abrir o painel completo</LinkButton>
      </div>
    </div>
  );
}
