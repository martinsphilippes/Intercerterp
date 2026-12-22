import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Notice } from "@/components/ui/empty";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { canDo } from "@/lib/permissions";
import { formatDate, today } from "@/lib/dates";
import { formatBps } from "@/lib/money";
import { nfse2027NoticeOn, pickRate, rateExpiring, REFORM_RATES_ACTION, reformRates } from "@/domain/fiscal/reform-rates";
import { DeleteRateButton, NoticeForm, RateForm } from "./forms";

export const metadata = { title: "Alíquotas do IBS e da CBS" };
export const dynamic = "force-dynamic";

/** Alíquotas do IBS e da CBS por data (§88) — só o administrador da plataforma; valem para todas as empresas que aderiram. */
export default async function Page() {
  const s = await requireSession("admin", "view");
  const header = <PageHeader title="Alíquotas do IBS e da CBS" crumbs={[{ label: "Administração" }, { label: "Alíquotas do IBS e da CBS" }]} description="Tabela por data, igual para todas as empresas. Só é usada por empresa que ligou o recurso e marcou a adesão, em notas de 2027 em diante. Notas de 2026 continuam com a regra de 2026." />;
  if (!s.user.isAdmin || !canDo(s.user, REFORM_RATES_ACTION))
    return (
      <>
        {header}
        <Notice tone="warn" title="Só o administrador da plataforma">Entre com a conta de administrador da plataforma.</Notice>
      </>
    );
  const [rates, noticeOn] = await Promise.all([reformRates(s.ctx.store), nfse2027NoticeOn(s.ctx.store)]);
  const current = pickRate(rates, today());
  const ends = rateExpiring(rates);
  return (
    <div className="space-y-4">
      {header}
      {ends && <Notice tone="warn" title={`O ato da última alíquota vale só até ${formatDate(ends)}`}>Cadastre a próxima com o ato oficial. Enquanto isso, a última continua sendo usada para as notas não pararem.</Notice>}
      <Card title="Alíquotas por data" description="Para corrigir uma linha, grave de novo com a mesma data de início.">
        <div className="overflow-x-auto">
          <table className="table-base w-full text-sm">
            <thead><tr><th>Vigência</th><th>IBS estado</th><th>IBS município</th><th>CBS</th><th>Ato oficial</th><th /></tr></thead>
            <tbody>
              {rates.map((r, i) => (
                <tr key={r.from}>
                  <td>{formatDate(r.from)} a {r.to ? formatDate(r.to) : "sem fim"} {current?.from === r.from && <Badge tone="good">em vigor</Badge>}</td>
                  <td className="tabular">{formatBps(r.ibsUfBps)}</td>
                  <td className="tabular">{formatBps(r.ibsMunBps)}</td>
                  <td className="tabular">{formatBps(r.cbsBps)}</td>
                  <td className="whitespace-normal text-xs">{r.source}</td>
                  <td>{i > 0 && <DeleteRateButton from={r.from} label={formatDate(r.from)} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <Card title="Incluir ou corrigir alíquota" description="Só com ato oficial. A mudança vale para as notas ainda não enviadas e fica no histórico."><RateForm /></Card>
      <Card title="Aviso às empresas que emitem nota de serviço" description="Quando ligado, a tela da nota de serviço mostra o que falta para janeiro de 2027, só na filial que emite em produção e ainda não está pronta. Não bloqueia nada."><NoticeForm on={noticeOn} /></Card>
    </div>
  );
}
