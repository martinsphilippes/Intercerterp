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
import { CTE_STATUS_LABEL, ICMS_CST_LABEL, cteSettings, listCte } from "@/domain/transport/cte";
import { CteSettingsForm } from "./forms";

export const metadata = { title: "CT-e" };
export const dynamic = "force-dynamic";

const CTE_TONE: Record<string, "good" | "warn" | "bad" | "neutral" | "info"> = { authorized: "good", cancelled: "neutral", rejected: "bad", unknown: "warn", draft: "neutral", discarded: "neutral" };

/** CT-e (04.04): conhecimentos de transporte emitidos pela filial e configuração da emissão. */
export default async function Page() {
  const s = await requireSession("fiscal");
  const crumbs = [{ label: "Fiscal" }, { label: "Transporte" }, { label: "CT-e" }];
  if (!s.branch) {
    return (
      <>
        <PageHeader title="CT-e" crumbs={crumbs} />
        <Notice tone="warn" title="Selecione uma filial">O CT-e é emitido pela filial que presta o serviço de transporte. Troque a unidade no topo da tela.</Notice>
      </>
    );
  }
  const canIssue = canDo(s.user, "cte.issue");
  const canConfigure = canDo(s.user, "cte.configure");
  const settings = await cteSettings(s.ctx);
  const cfg = await getFiscalConfig(s.ctx.store, s.ctx.companyId, s.branch.id);
  const simples = ["1", "4"].includes(String(s.company?.crt ?? ""));
  const rows = (await listCte(s.ctx)).filter((d) => d.status !== "discarded");
  return (
    <>
      <PageHeader
        title="CT-e"
        crumbs={crumbs}
        description="Conhecimento de transporte: o documento do frete que a empresa cobra de um cliente para levar a carga dele."
        actions={
          <>
            <LinkButton href="/transporte/mdfe" size="sm">MDF-e</LinkButton>
            {canIssue && settings.rntrc && <LinkButton href="/transporte/cte/novo" variant="primary" size="sm">Novo CT-e</LinkButton>}
          </>
        }
      />
      {settings.provider === "simulated" && <Notice tone="sim" title="Modo Simulação">Os CT-e daqui não vão para a SEFAZ, não têm valor fiscal e não geram título a receber. Servem para treinar e conferir o processo.</Notice>}
      {!settings.rntrc && <Notice tone="warn" title="Falta o RNTRC">Informe abaixo o RNTRC da empresa (registro na ANTT) antes do primeiro CT-e.</Notice>}
      {canConfigure && (
        <section className="my-4 rounded-xl border bg-white p-4">
          <h2 className="mb-2 font-semibold">Emissão nesta filial</h2>
          <CteSettingsForm s={settings} hasCertificate={Boolean(cfg?.certificate?.fileId)} simples={simples} cstLabels={ICMS_CST_LABEL} />
          <p className="mt-2 text-xs text-slate-500">SEFAZ direto usa o mesmo certificado A1 da NF-e e, por enquanto, só o ambiente de homologação (teste). Produção é liberada depois do teste real. {simples ? "Empresa do Simples Nacional: o ICMS vai como Simples Nacional." : ""}</p>
        </section>
      )}
      {rows.length === 0 ? (
        <EmptyState title="Nenhum CT-e nesta filial" description="Cadastre remetente e destinatário como clientes (com endereço e código IBGE) e crie o primeiro CT-e com as chaves das NF-e da carga." />
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-slate-600">
              <tr><th className="px-3 py-2">Número</th><th className="px-3 py-2">Situação</th><th className="px-3 py-2">Trajeto</th><th className="px-3 py-2">Tomador</th><th className="px-3 py-2">NF-e</th><th className="px-3 py-2 text-right">Frete</th><th className="px-3 py-2">Criado em</th></tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id} className="border-t hover:bg-slate-50">
                  <td className="px-3 py-2"><Link className="text-brand-700 underline" href={`/transporte/cte/${d.id}`}>{d.number ? `${d.series}/${d.number}` : "Rascunho"}</Link>{d.isSimulated && <Badge tone="sim" className="ml-1">Simulação</Badge>}</td>
                  <td className="px-3 py-2"><Badge tone={CTE_TONE[d.status] ?? "neutral"}>{CTE_STATUS_LABEL[d.status] ?? d.status}</Badge></td>
                  <td className="px-3 py-2">{d.start?.cityName}/{d.start?.uf} → {d.end?.cityName}/{d.end?.uf}</td>
                  <td className="px-3 py-2">{d.takerName}</td>
                  <td className="px-3 py-2">{d.nfeKeys?.length ?? 0}</td>
                  <td className="px-3 py-2 text-right">{formatMoney(d.serviceTotal)}</td>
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
