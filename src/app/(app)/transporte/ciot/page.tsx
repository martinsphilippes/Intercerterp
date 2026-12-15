import Link from "next/link";
import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Notice, EmptyState } from "@/components/ui/empty";
import { LinkButton } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { canDo } from "@/lib/permissions";
import { formatMoney } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { getFiscalConfig } from "@/domain/fiscal/service";
import { CIOT_STATUS_LABEL, ciotSettings, listCiot } from "@/domain/transport/ciot";
import { CIOT_TYPE_LABEL, type CiotType } from "@/domain/transport/ciot-rules";
import { CiotSettingsForm } from "./forms";

export const metadata = { title: "CIOT" };
export const dynamic = "force-dynamic";

const CIOT_TONE: Record<string, "good" | "warn" | "bad" | "neutral" | "info"> = { declared: "good", closed: "info", cancelled: "neutral", rejected: "bad", unknown: "warn", draft: "neutral", discarded: "neutral" };

/** CIOT (04.27): operações de transporte declaradas na ANTT pela filial e configuração. */
export default async function Page() {
  const s = await requireSession("fiscal");
  const crumbs = [{ label: "Fiscal" }, { label: "Transporte" }, { label: "CIOT" }];
  if (!s.branch) {
    return (
      <>
        <PageHeader title="CIOT" crumbs={crumbs} />
        <Notice tone="warn" title="Selecione uma filial">O CIOT é declarado pela filial que contrata o transporte. Troque a unidade no topo da tela.</Notice>
      </>
    );
  }
  const canIssue = canDo(s.user, "ciot.issue");
  const canConfigure = canDo(s.user, "ciot.configure");
  const settings = await ciotSettings(s.ctx);
  const cfg = await getFiscalConfig(s.ctx.store, s.ctx.companyId, s.branch.id);
  const rows = (await listCiot(s.ctx)).filter((d) => d.status !== "discarded");
  return (
    <>
      <PageHeader
        title="CIOT"
        crumbs={crumbs}
        description="Código da operação de transporte na ANTT: obrigatório quando a empresa contrata um caminhoneiro ou transportadora para levar a carga."
        actions={
          <>
            <LinkButton href="/transporte/mdfe" size="sm">MDF-e</LinkButton>
            {canIssue && <LinkButton href="/transporte/ciot/novo" variant="primary" size="sm">Novo CIOT</LinkButton>}
          </>
        }
      />
      {settings.provider === "simulated" && <Notice tone="sim" title="Modo Simulação">Os CIOT daqui não vão para a ANTT e não valem para fiscalização. Servem para treinar e conferir o processo; o código começa com 9999.</Notice>}
      {settings.provider === "antt" && <Notice tone="info" title="ANTT direto — homologação">Informe o código de 12 dígitos gerado pelo programa oficial da ANTT. Produção só depois do teste real.</Notice>}
      {canConfigure && (
        <section className="my-4 rounded-xl border bg-white p-4">
          <h2 className="mb-2 font-semibold">Declaração nesta filial</h2>
          <CiotSettingsForm provider={settings.provider} hasCertificate={Boolean(cfg?.certificate?.fileId)} />
          <p className="mt-2 text-xs text-slate-500">ANTT direto usa o mesmo certificado A1 da NF-e, cadastrado na ANTT.</p>
        </section>
      )}
      {rows.length === 0 ? (
        <EmptyState title="Nenhum CIOT nesta filial" description="Crie um CIOT quando contratar um caminhoneiro (TAC) ou transportadora. Depois escolha o CIOT no MDF-e da viagem." />
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-slate-600">
              <tr><th className="px-3 py-2">CIOT</th><th className="px-3 py-2">Situação</th><th className="px-3 py-2">Tipo</th><th className="px-3 py-2">Contratado</th><th className="px-3 py-2">Viagem</th><th className="px-3 py-2 text-right">Frete</th><th className="px-3 py-2">Criado em</th></tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id} className="border-t hover:bg-slate-50">
                  <td className="px-3 py-2"><Link className="text-brand-700 underline" href={`/transporte/ciot/${d.id}`}>{d.ciot ? `${d.ciot}${d.verifier ? `/${d.verifier}` : ""}` : "Rascunho"}</Link>{d.isSimulated && <Badge tone="sim" className="ml-1">Simulação</Badge>}</td>
                  <td className="px-3 py-2"><Badge tone={CIOT_TONE[d.status] ?? "neutral"}>{CIOT_STATUS_LABEL[d.status] ?? d.status}</Badge></td>
                  <td className="px-3 py-2">{CIOT_TYPE_LABEL[d.type as CiotType]}</td>
                  <td className="px-3 py-2">{d.contracted?.name ?? "—"}</td>
                  <td className="px-3 py-2">{d.tripStart ? formatDate(d.tripStart) : "—"} a {formatDate(d.tripEnd)}</td>
                  <td className="px-3 py-2 text-right">{formatMoney(d.freight)}</td>
                  <td className="px-3 py-2">{formatDateTime(d.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
