import Link from "next/link";
import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Notice } from "@/components/ui/empty";
import { Badge } from "@/components/ui/badge";
import { canDo } from "@/lib/permissions";
import { REAL_TEST_MODULES, realTestReadiness, type CheckItem } from "@/domain/release/real-test";
import { moduleDecision } from "@/lib/server/modules";
import { TestList } from "./test-list";

export const metadata = { title: "Teste real" };
export const dynamic = "force-dynamic";

function Items({ items }: { items: CheckItem[] }) {
  return (
    <ul className="space-y-1 text-sm">
      {items.map((i) => (
        <li key={i.label} className="flex items-start gap-2">
          <span aria-hidden className={i.ok ? "text-emerald-600" : "text-amber-600"}>{i.ok ? "✔" : "●"}</span>
          <span>
            {i.label}
            {!i.ok && i.href && <> — <Link className="text-brand-700 underline" href={i.href}>resolver</Link></>}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Fase 7: o que falta para o teste real (homologação) de cada entrega nova, nesta filial. Só leitura; nada é
 * liberado no catálogo por esta tela.
 */
export default async function Page() {
  const s = await requireSession("admin", "view");
  const crumbs = [{ label: "Administração" }, { label: "Teste real" }];
  if (!s.branch || !canDo(s.user, "homologacao.view")) {
    return (
      <>
        <PageHeader title="Teste real" crumbs={crumbs} />
        <Notice tone="warn" title={s.branch ? "Sem permissão" : "Selecione uma filial"}>{s.branch ? "Peça ao administrador a permissão “Teste real: ver o que falta para homologar as entregas novas”." : "O teste real é feito numa filial piloto. Troque a unidade no topo da tela."}</Notice>
      </>
    );
  }
  const modulesOn = Object.fromEntries(await Promise.all(REAL_TEST_MODULES.map(async (k) => [k, (await moduleDecision(s.ctx, s.company, k)).level === "full"] as const)));
  const r = await realTestReadiness(s.ctx, s.company, modulesOn);
  return (
    <>
      <PageHeader
        title="Teste real das entregas novas"
        crumbs={crumbs}
        description={`O que já está pronto e o que falta, na filial ${s.branch.name}, para testar de verdade (homologação). Só depois do teste cada função pode ser liberada para venda.`}
      />
      <Notice tone="info" title="Nunca mande senhas ou chaves pelo chat">O certificado A1 e a senha entram só pela tela Fiscal → Configurações → Certificado.</Notice>

      <section className="my-4 rounded-xl border bg-white p-4">
        <h2 className="mb-2 font-semibold">Cadastro da empresa e certificado</h2>
        <Items items={r.base} />
      </section>

      <div className="grid gap-4 md:grid-cols-2">
        {r.units.map((u) => (
          <section key={u.code} className="rounded-xl border bg-white p-4">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <h2 className="font-semibold">{u.code} — {u.name}</h2>
              {u.ready ? <Badge tone="good">Pronto para testar</Badge> : <Badge tone="warn">Falta preparar</Badge>}
              <Badge tone="neutral">{u.sellable ? "Vendável" : "Ainda não vendável"}</Badge>
            </div>
            <Items items={u.items} />
            {u.external.length > 0 && (
              <>
                <h3 className="mt-3 text-xs font-semibold uppercase text-slate-500">Depende de fora do sistema (confira à mão)</h3>
                <ul className="list-disc pl-5 text-sm text-slate-700">
                  {u.external.map((e) => <li key={e}>{e}</li>)}
                </ul>
              </>
            )}
          </section>
        ))}
      </div>
      <p className="mt-4 text-xs text-slate-500">O roteiro de cada teste e o lugar para anotar o resultado estão em docs/validacao.md (seção 6).</p>
      <TestList />
    </>
  );
}
