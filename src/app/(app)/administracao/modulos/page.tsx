import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { unscoped } from "@/lib/db/scoped-store";
import { companyModulesStatus, moduleHistory } from "@/domain/modules/changes";
import { CATALOG_VERSION, FAMILIES, MODULE_MAP } from "@/lib/modules/catalog";
import { CATALOG_V2_VERSION } from "@/lib/modules/units-v2.generated";
import { loadCompanyModules } from "@/lib/modules/access";
import { baselineSummary } from "@/domain/modules/baseline";
import { licenseId } from "@/domain/licensing/license";

export const metadata = { title: "Módulos contratados" };

const STATE: Record<string, { label: string; tone: "good" | "warn" | "bad" | "neutral" | "info" }> = {
  enabled: { label: "Habilitado", tone: "good" },
  scheduled_off: { label: "Desligamento agendado", tone: "info" },
  draining: { label: "Em desligamento", tone: "warn" },
  disabled: { label: "Desligado", tone: "neutral" },
  absent: { label: "Não contratado", tone: "neutral" },
};
const MODE: Record<string, string> = { legacy: "Sem controle (comportamento anterior)", shadow: "Simulação (registra, não bloqueia)", enforced: "Controle aplicado" };
const ACCESS: Record<string, string> = { full: "operação completa", drain: "concluir pendências", read: "consulta histórica", none: "indisponível" };

/**
 * Administração › Módulos contratados (somente consulta): o que a empresa tem habilitado, o efeito em cada área,
 * a configuração pendente e o histórico. Quem altera é o Interos (fonte comercial); o ERP é a fonte operacional.
 */
export default async function Page() {
  const s = await requireSession("admin", "view");
  const store = unscoped(s.ctx.store);
  const [st, history, doc, lic] = await Promise.all([
    companyModulesStatus(store, s.ctx.companyId),
    moduleHistory(store, s.ctx.companyId, 10),
    loadCompanyModules(store, s.ctx.companyId),
    store.get("company_licenses", licenseId(s.ctx.companyId)),
  ]);
  const baseline = baselineSummary(doc, st.baseline);
  const families = [...new Set(st.modules.map((m) => MODULE_MAP.get(m.module)!.family))];
  return (
    <>
      <PageHeader title="Módulos contratados" crumbs={[{ label: "Administração" }, { label: "Módulos contratados" }]} description="Módulos habilitados para esta empresa. Alterações chegam pelo Interos; os dados de módulos desligados ficam preservados." />
      {/* a versão dos módulos conta cada alteração aplicada no ERP; a da licença é a do último retrato do Interos */}
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Controle" value={MODE[st.mode] ?? st.mode} />
        <Stat label="Versão dos módulos" value={st.version} hint={lic ? `Licença do Interos: versão ${lic.licenseVersion}` : "Nenhuma licença recebida do Interos."} />
        <Stat label="Catálogo" value={CATALOG_V2_VERSION} hint={`Comercial, o do Interos · interno ${CATALOG_VERSION}`} />
        <Stat label="Linha de base" value={baseline.value} hint={baseline.hint} tone={baseline.tone} />
      </div>
      {st.baseline?.divergences?.length ? (
        <Card title="Divergências da linha de base" className="mb-4" description="Direitos que não puderam ser determinados com segurança: continuam habilitados até a revisão.">
          <ul className="list-disc space-y-1 pl-5 text-sm">{(st.baseline.divergences as Array<{ message: string }>).map((d, i) => <li key={i}>{d.message}</li>)}</ul>
        </Card>
      ) : null}
      {families.map((f) => (
        <Card key={f} title={FAMILIES[f] ?? f} className="mb-4" bodyClass="p-0">
          <table className="w-full text-sm">
            <tbody>
              {st.modules.filter((m) => MODULE_MAP.get(m.module)!.family === f).map((m) => {
                const def = MODULE_MAP.get(m.module)!;
                const state = STATE[m.state] ?? STATE.absent;
                return (
                  <tr key={m.module} className="border-t border-line first:border-t-0">
                    <td className="px-4 py-2 align-top">
                      <p className="font-medium text-ink">{def.name}{def.parent ? <span className="font-normal text-slate-500"> · função de {MODULE_MAP.get(def.parent)?.name}</span> : null}</p>
                      <p className="text-xs text-slate-500">{def.description}</p>
                      {!m.configuration.ready && <p className="mt-1 text-xs text-amber-700">Configuração pendente: {m.configuration.missing.join("; ")}</p>}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2 align-top text-right">
                      <Badge tone={state.tone}>{state.label}</Badge>
                      <p className="mt-1 text-xs text-slate-500">{ACCESS[m.access]}{st.mode === "shadow" && m.accessIfEnforced !== m.access ? ` (com controle: ${ACCESS[m.accessIfEnforced]})` : ""}</p>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      ))}
      <Card title="Histórico de alterações">
        <ul className="space-y-2 text-sm">
          {history.map((h) => (
            <li key={h.version}><span className="font-medium">Versão {h.version}</span> · {new Date(h.at).toLocaleString("pt-BR")} · {h.actor} ({h.actorType}) — {h.reason}</li>
          ))}
          {!history.length && <li className="text-slate-500">Sem alterações registradas.</li>}
        </ul>
      </Card>
    </>
  );
}
