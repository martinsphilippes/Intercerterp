import Link from "@/components/ui/link";
import { requireSession } from "@/lib/server/session";
import { featureOn, requireFeaturePage } from "@/lib/server/features";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState, Notice } from "@/components/ui/empty";
import { can, canDo } from "@/lib/permissions";
import { sp, type SearchParams } from "@/lib/list";
import { nameMap } from "@/lib/server/lookups";
import { formatDate, formatDateTime } from "@/lib/dates";
import { COLLECTION_CHANNELS, DEFAULT_STEPS, collectionEvents, getCollectionRule } from "@/domain/collection-rule";
import { RuleForm } from "./rule-form";

export const metadata = { title: "Régua de cobrança" };

const STATUS: Record<string, { label: string; tone: "good" | "bad" | "warn" | "neutral" | "info" }> = {
  sent: { label: "Enviado", tone: "good" },
  failed: { label: "Falhou", tone: "bad" },
  no_consent: { label: "Sem consentimento", tone: "neutral" },
  no_email: { label: "Sem e-mail", tone: "warn" },
  pending_manual: { label: "Enviar pelo WhatsApp", tone: "info" },
};

/** Régua de cobrança automática (38.01), dentro do contas a receber. */
export default async function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const s = await requireSession("finance");
  await requireFeaturePage(s, "reguaCobranca");
  const params = await searchParams;
  const rule = await getCollectionRule(s.ctx.store, s.ctx.companyId);
  const wa = await featureOn(s, "cobrancaWhatsapp");
  const manage = can(s.user, "finance", "edit") && canDo(s.user, "finance.collection_rule");
  const status = sp(params, "situacao");
  const events = await collectionEvents(s.ctx, { status: status || null, limit: 200 });
  const customers = await nameMap(s.ctx, "customers");
  const channels = COLLECTION_CHANNELS.filter((c) => c.value !== "whatsapp" || wa).map((c) => ({ value: c.value, label: c.label }));
  const chLabel = new Map<string, string>(COLLECTION_CHANNELS.map((c) => [c.value, c.label]));
  return (
    <>
      <PageHeader
        title="Régua de cobrança"
        crumbs={[{ label: "Financeiro" }, { label: "Contas a receber", href: "/financeiro/receber" }, { label: "Régua de cobrança" }]}
        description="Lembretes automáticos antes e depois do vencimento, sem custo por mensagem: e-mail ao cliente (só com consentimento) e aviso na tela para a equipe. Cada passo sai uma vez por parcela. Nada é enviado com a régua desligada."
        badges={<Badge tone={rule?.active ? "good" : "neutral"}>{rule?.active ? "Ligada" : "Desligada"}</Badge>}
      />
      <div className="mb-4">
        <Notice tone="info">{wa ? "WhatsApp: a régua separa a lista do dia; o envio continua manual pelo botão “Cobrar no WhatsApp” (envio automático depende de provedor)." : "O WhatsApp só entra na régua para quem tem a cobrança pelo WhatsApp ligada."}</Notice>
      </div>
      <section aria-label="Resumo" className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="E-mails enviados" value={events.filter((e) => e.channel === "email" && e.status === "sent").length} href="/financeiro/receber/regua?situacao=sent" />
        <Stat label="Sem consentimento" value={events.filter((e) => e.status === "no_consent").length} href="/financeiro/receber/regua?situacao=no_consent" />
        <Stat label="Falhas" value={events.filter((e) => e.status === "failed").length} tone={events.some((e) => e.status === "failed") ? "bad" : "default"} href="/financeiro/receber/regua?situacao=failed" />
        <Stat label="Para enviar pelo WhatsApp" value={events.filter((e) => e.status === "pending_manual").length} href="/financeiro/receber/regua?situacao=pending_manual" />
      </section>
      <div className="grid gap-4 2xl:grid-cols-3 [&>*]:min-w-0">
        <Card className="2xl:col-span-2" title={status ? `Envios — ${STATUS[status]?.label ?? status}` : "Últimos envios"} bodyClass="p-0" actions={status ? <Link href="/financeiro/receber/regua">Todos</Link> : undefined}>
          {events.length === 0 ? (
            <EmptyState title="Nenhum envio ainda" description="A rotina diária executa os passos da régua quando ela está ligada." />
          ) : (
            <div className="overflow-x-auto">
              <table className="table-base w-full text-sm">
                <thead><tr><th>Quando</th><th>Cliente</th><th>Passo</th><th>Canal</th><th>Situação</th><th /></tr></thead>
                <tbody>
                  {events.map((e) => (
                    <tr key={e.id}>
                      <td>{formatDateTime(e.at)}</td>
                      <td>{customers.get(e.customerId) ?? "—"}</td>
                      <td>{e.step > 0 ? `${e.step} dia(s) depois` : e.step < 0 ? `${-e.step} dia(s) antes` : "No vencimento"} <span className="text-xs text-slate-500">({formatDate(e.refDate)})</span></td>
                      <td>{chLabel.get(e.channel) ?? e.channel}</td>
                      <td><Badge tone={STATUS[e.status]?.tone ?? "neutral"}>{STATUS[e.status]?.label ?? e.status}</Badge></td>
                      <td className="text-right"><Link href={`/financeiro/receber/${e.titleId}`}>Título</Link></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <div>
          {manage ? (
            <Card title="Configuração">
              <RuleForm
                channels={channels}
                value={{ active: Boolean(rule?.active), steps: rule?.steps ?? DEFAULT_STEPS, consentMode: rule?.consentMode ?? "explicit", emailSubject: rule?.emailSubject ?? "", emailMessage: rule?.emailMessage ?? "" }}
              />
            </Card>
          ) : (
            <Notice tone="info">Para configurar a régua é preciso a permissão “Régua de cobrança”.</Notice>
          )}
        </div>
      </div>
    </>
  );
}
