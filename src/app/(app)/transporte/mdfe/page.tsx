import Link from "next/link";
import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Notice, EmptyState } from "@/components/ui/empty";
import { LinkButton } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { canDo } from "@/lib/permissions";
import { formatMoney } from "@/lib/money";
import { formatDateTime } from "@/lib/dates";
import { getFiscalConfig } from "@/domain/fiscal/service";
import { MDFE_STATUS_LABEL, OPEN_ALERT_DAYS, listMdfe, mdfeSettings, openManifests } from "@/domain/transport/mdfe";
import { MdfeSettingsForm } from "../forms";

export const metadata = { title: "MDF-e" };
export const dynamic = "force-dynamic";

const TONE: Record<string, "good" | "warn" | "bad" | "neutral" | "info"> = { authorized: "info", closed: "good", cancelled: "neutral", rejected: "bad", unknown: "warn", draft: "neutral", discarded: "neutral" };

/** MDF-e (04.05/04.23): manifestos da filial, viagens em aberto e configuração do modo de emissão. */
export default async function Page() {
  const s = await requireSession("fiscal");
  const crumbs = [{ label: "Fiscal" }, { label: "Transporte" }, { label: "MDF-e" }];
  if (!s.branch) {
    return (
      <>
        <PageHeader title="MDF-e" crumbs={crumbs} />
        <Notice tone="warn" title="Selecione uma filial">O MDF-e é emitido pela filial de onde a carga sai. Troque a unidade no topo da tela.</Notice>
      </>
    );
  }
  const canIssue = canDo(s.user, "mdfe.issue");
  const canConfigure = canDo(s.user, "mdfe.configure");
  const settings = await mdfeSettings(s.ctx);
  const cfg = await getFiscalConfig(s.ctx.store, s.ctx.companyId, s.branch.id);
  const rows = (await listMdfe(s.ctx)).filter((d) => d.status !== "discarded");
  const open = openManifests(rows);
  const late = open.filter((o) => o.days >= OPEN_ALERT_DAYS);
  return (
    <>
      <PageHeader
        title="MDF-e"
        crumbs={crumbs}
        description="Manifesto da carga própria levada no caminhão da empresa: emita antes de sair e encerre quando a carga chegar."
        actions={
          <>
            <LinkButton href="/transporte/veiculos" size="sm">Veículos</LinkButton>
            <LinkButton href="/transporte/motoristas" size="sm">Motoristas</LinkButton>
            {canIssue && <LinkButton href="/transporte/mdfe/novo" variant="primary" size="sm">Novo MDF-e</LinkButton>}
          </>
        }
      />
      {settings.provider === "simulated" && <Notice tone="sim" title="Modo Simulação">Os manifestos daqui não vão para a SEFAZ e não têm valor fiscal. Servem para treinar e conferir o processo.</Notice>}
      {late.length > 0 && (
        <Notice tone="warn" title={`${late.length} viagem(ns) sem encerramento há ${OPEN_ALERT_DAYS} dias ou mais`}>
          A SEFAZ recusa novo MDF-e para a mesma placa enquanto o anterior não for encerrado. Encerre: {late.map((o) => `nº ${o.doc.number} (${o.doc.vehicle?.plate}, ${o.days} dias)`).join("; ")}.
        </Notice>
      )}
      {canConfigure && (
        <section className="my-4 rounded-xl border bg-white p-4">
          <h2 className="mb-2 font-semibold">Emissão nesta filial</h2>
          <MdfeSettingsForm provider={settings.provider} series={settings.series} hasCertificate={Boolean(cfg?.certificate?.fileId)} />
          <p className="mt-2 text-xs text-slate-500">SEFAZ direto usa o mesmo certificado A1 da NF-e e, por enquanto, só o ambiente de homologação (teste). Produção é liberada depois do teste real.</p>
        </section>
      )}
      <div className="mb-3 flex flex-wrap gap-4 text-sm text-slate-600">
        <span>Em viagem: <strong>{open.length}</strong></span>
        <span>Encerrados: <strong>{rows.filter((r) => r.status === "closed").length}</strong></span>
        <span>Pendentes (rascunho, rejeitado ou sem resposta): <strong>{rows.filter((r) => ["draft", "rejected", "unknown"].includes(r.status)).length}</strong></span>
      </div>
      {rows.length === 0 ? (
        <EmptyState title="Nenhum MDF-e nesta filial" description="Cadastre veículo e motorista e crie o primeiro manifesto a partir das NF-e autorizadas." />
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-slate-600">
              <tr><th className="px-3 py-2">Número</th><th className="px-3 py-2">Situação</th><th className="px-3 py-2">Trajeto</th><th className="px-3 py-2">Veículo</th><th className="px-3 py-2">NF-e</th><th className="px-3 py-2 text-right">Valor da carga</th><th className="px-3 py-2">Criado em</th></tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id} className="border-t hover:bg-slate-50">
                  <td className="px-3 py-2"><Link className="text-brand-700 underline" href={`/transporte/mdfe/${d.id}`}>{d.number ? `${d.series}/${d.number}` : "Rascunho"}</Link>{d.isSimulated && <Badge tone="sim" className="ml-1">Simulação</Badge>}</td>
                  <td className="px-3 py-2"><Badge tone={TONE[d.status] ?? "neutral"}>{MDFE_STATUS_LABEL[d.status] ?? d.status}</Badge></td>
                  <td className="px-3 py-2">{d.ufStart} → {d.ufEnd}</td>
                  <td className="px-3 py-2 font-mono">{d.vehicle?.plate}</td>
                  <td className="px-3 py-2">{d.nfeCount}</td>
                  <td className="px-3 py-2 text-right">{formatMoney(d.cargoValue)}</td>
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
