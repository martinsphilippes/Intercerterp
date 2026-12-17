import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState, Notice } from "@/components/ui/empty";
import { canDo } from "@/lib/permissions";
import { formatDateTime } from "@/lib/dates";
import { actionLabel, permissionAuditReport } from "@/domain/permission-audit";

export const metadata = { title: "Conferência de permissões" };
export const dynamic = "force-dynamic";

/** Conferência das 5 permissões do Financeiro sem a equivalência (somente leitura; administrador da plataforma). */
export default async function Page() {
  const s = await requireSession("admin", "view");
  const header = (
    <PageHeader
      title="Conferência de permissões"
      crumbs={[{ label: "Administração" }, { label: "Conferência de permissões" }]}
      description="Perfis, em todas as empresas, que têm alguma das 5 permissões do Financeiro (recorrentes, empréstimos, orçamento, tesouraria e rateio) sem ter “Autorizar contas a pagar”. Só leitura: nada é alterado nem removido aqui."
    />
  );
  if (!s.user.isAdmin || !s.company.isPlatform || !canDo(s.user, "platform.permission_audit")) {
    return (
      <>
        {header}
        <Notice tone="warn" title="Só o administrador da plataforma">Entre com a conta de administrador da plataforma, na empresa da plataforma.</Notice>
      </>
    );
  }
  const r = await permissionAuditReport(s.ctx.store);
  const companies = new Set(r.rows.map((x) => x.companyId)).size;
  return (
    <>
      {header}
      <section aria-label="Resumo" className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Perfis conferidos" value={r.checkedRoles} />
        <Stat label="Perfis sem equivalência" value={r.rows.length} />
        <Stat label="Empresas afetadas" value={companies} />
        <Stat label="Usuários nesses perfis" value={r.rows.reduce((a, x) => a + x.users, 0)} />
      </section>
      <Card title="Perfis com permissão sem a equivalência" bodyClass="p-0">
        {r.rows.length === 0 ? (
          <EmptyState title="Nenhum perfil encontrado" description="Nenhum perfil tem as permissões do Financeiro sem “Autorizar contas a pagar”." />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base w-full text-sm">
              <thead>
                <tr><th>Empresa</th><th>Perfil</th><th>Permissões sem equivalência</th><th>Falta</th><th className="text-right">Usuários</th><th>Gravada em (auditoria)</th></tr>
              </thead>
              <tbody>
                {r.rows.map((x) => (
                  <tr key={`${x.roleId}-${x.missingEquivalent}`}>
                    <td>{x.companyName}{x.companyIsPlatform && <Badge tone="info" className="ml-1">plataforma</Badge>}</td>
                    <td>{x.roleName}{x.system && <Badge tone="neutral" className="ml-1">sistema</Badge>}</td>
                    <td className="text-xs">{x.actions.map(actionLabel).join(" · ")}</td>
                    <td className="text-xs">{actionLabel(x.missingEquivalent)}</td>
                    <td className="tabular text-right">{x.users}</td>
                    <td className="text-xs">{x.grantedAt ? `${formatDateTime(x.grantedAt)} (${x.grantedBy === "role.template_sync" ? "sincronização do modelo" : "equivalência"})` : "sem registro (configurado na tela de perfis ou antes)"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
