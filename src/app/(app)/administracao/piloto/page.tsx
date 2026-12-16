import Link from "next/link";
import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Notice } from "@/components/ui/empty";
import { Badge } from "@/components/ui/badge";
import { canDo } from "@/lib/permissions";
import { enabledSet, loadCompanyModules } from "@/lib/modules/access";
import { unscoped } from "@/lib/db/scoped-store";
import { pilotCandidates, pilotStatus } from "@/domain/release/pilot";
import { EndPilotForm, StartPilotForm } from "./forms";

export const metadata = { title: "Modo piloto" };
export const dynamic = "force-dynamic";

/**
 * Fase 7 — modo piloto: o administrador da plataforma liga, numa empresa, unidades ainda não vendáveis só para o teste
 * real (homologação). O catálogo não muda e nada é oferecido para venda.
 */
export default async function Page() {
  const s = await requireSession("admin", "view");
  const crumbs = [{ label: "Administração" }, { label: "Modo piloto" }];
  const header = <PageHeader title="Modo piloto (homologação)" crumbs={crumbs} description="Liga, nesta empresa, funções que ainda estão em teste, só para o teste real. Nada fica à venda e a emissão em produção continua bloqueada." />;
  if (!s.user.isAdmin || !canDo(s.user, "homologacao.pilot")) {
    return (
      <>
        {header}
        <Notice tone="warn" title="Só o administrador da plataforma">Entre com a conta de administrador da plataforma e escolha a empresa piloto no topo da tela.</Notice>
      </>
    );
  }
  if (s.company.isPlatform) {
    return (
      <>
        {header}
        <Notice tone="info" title="Escolha a empresa piloto">Troque, no topo da tela, para a empresa cliente que vai fazer o teste real.</Notice>
      </>
    );
  }
  const store = unscoped(s.ctx.store);
  const [pilot, doc] = await Promise.all([pilotStatus(store, s.ctx.companyId), loadCompanyModules(store, s.ctx.companyId)]);
  const on = enabledSet(doc);
  const active = pilot?.status === "active";
  const inPilot = new Set<string>(active ? ((pilot!.units as string[]) ?? []) : []);
  const units = pilotCandidates((s.company.kind as string | undefined) ?? "retail").map((u) => ({ code: u.code, name: u.name, on: on.has(u.key), inPilot: inPilot.has(u.key) }));
  return (
    <>
      {header}
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        <span>Empresa: <strong>{s.company.tradeName || s.company.name}</strong></span>
        <Badge tone={active ? "warn" : "neutral"}>{active ? "Em modo piloto" : "Sem modo piloto"}</Badge>
        {active && <span className="text-slate-500">desde {new Date(pilot!.startedAt).toLocaleString("pt-BR")} · {pilot!.startedBy}</span>}
      </div>
      <Notice tone="info" title="Como funciona">
        Só homologação: a configuração fiscal desta empresa precisa estar em homologação e não pode ir para produção enquanto durar o piloto. O Interos não desliga o que foi ligado aqui. Depois do teste, veja o resultado em <Link className="underline" href="/administracao/teste-real">Teste real</Link> e encerre o piloto.
      </Notice>
      <section className="my-4 rounded-xl border bg-white p-4">
        <h2 className="mb-3 font-semibold">{active ? "Incluir mais unidades" : "Ligar o modo piloto"}</h2>
        <StartPilotForm units={units} />
      </section>
      {active && (
        <section className="my-4 rounded-xl border bg-white p-4">
          <h2 className="mb-3 font-semibold">Encerrar o modo piloto</h2>
          <EndPilotForm />
        </section>
      )}
    </>
  );
}
