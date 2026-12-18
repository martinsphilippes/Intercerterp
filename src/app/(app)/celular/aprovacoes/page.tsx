import Link from "@/components/ui/link";
import { ChevronRight } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Badge } from "@/components/ui/badge";
import { EmptyState, Notice } from "@/components/ui/empty";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { pendingApprovals } from "@/domain/mobile/approvals";
import { approvalModules, mobileSession } from "../session";

export const metadata = { title: "Aprovações — App do gestor" };

/** Aprovações que ESTA pessoa decide — as mesmas das telas do computador, com as mesmas permissões. */
export default async function Page() {
  const { s, device } = await mobileSession();
  const items = await pendingApprovals(s.ctx, await approvalModules(s));
  const branchName = new Map(s.branches.map((b) => [b.id as string, b.name as string]));
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <PageHeader title="Aprovações" description="Compras e contas a pagar que aguardam você." />
      {!device && <Notice tone="warn" title="Celular não cadastrado">Para decidir por aqui, cadastre este celular em <Link href="/celular/aparelho" className="underline">Este celular</Link>.</Notice>}
      {items.length === 0 ? (
        <EmptyState title="Nada para aprovar" description="Quando chegar uma compra ou uma conta a pagar para você, ela aparece aqui." />
      ) : (
        <ul className="divide-y rounded-xl border bg-white">
          {items.map((a) => (
            <li key={`${a.kind}:${a.id}`}>
              <Link href={`/celular/aprovacoes/${a.kind}/${a.id}`} className="flex items-center justify-between gap-3 p-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Badge tone={a.kind === "purchase" ? "info" : "warn"}>{a.kind === "purchase" ? "Compra" : "A pagar"}</Badge>
                    {!a.ready && <Badge tone="neutral">outra filial</Badge>}
                  </div>
                  <div className="mt-1 truncate text-sm font-medium">{a.title}</div>
                  <div className="text-xs text-slate-500">{formatMoney(a.amount)}{a.branchId ? ` · ${branchName.get(a.branchId) ?? ""}` : ""}{a.createdAt ? ` · ${formatDate(String(a.createdAt).slice(0, 10))}` : ""}</div>
                </div>
                <ChevronRight className="size-4 shrink-0 text-slate-400" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
