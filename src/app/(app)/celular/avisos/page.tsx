import Link from "@/components/ui/link";
import { ChevronRight } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty";
import { LinkButton } from "@/components/ui/button";
import { formatDateTime } from "@/lib/dates";
import { TYPE_LABEL, noticeLevel, queryNotifications } from "@/domain/notifications";
import { mobileSession } from "../session";

export const metadata = { title: "Avisos — app do gestor" };

const MAX = 50;

/**
 * Avisos no celular (37.05): os mesmos avisos da Central de notificações desta pessoa, nesta empresa. O aviso que chega
 * ao celular não traz dado de cliente; o texto completo só aparece aqui, depois do login.
 */
export default async function Page() {
  const { s } = await mobileSession();
  const rows = (await queryNotifications(s.ctx, {})).slice(0, MAX);
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <PageHeader title="Avisos" description="Seus avisos mais recentes. Ler um aviso não resolve a pendência na origem." crumbs={[{ label: "App do gestor", href: "/celular" }, { label: "Avisos" }]} />
      {rows.length === 0 ? (
        <EmptyState title="Nenhum aviso" description="Quando surgir uma pendência para você, ela aparece aqui." />
      ) : (
        <ul className="divide-y overflow-hidden rounded-xl border bg-white">
          {rows.map((n) => {
            const level = noticeLevel(n);
            return (
              <li key={n.id}>
                <Link href={`/celular/avisos/${n.id}`} className="flex items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span>{TYPE_LABEL[n.type] ?? "Aviso"}</span>
                      {level.tone === "bad" && <Badge tone="bad">{level.label}</Badge>}
                      {!n.readAt && <Badge tone="info">Novo</Badge>}
                    </div>
                    <div className={`truncate text-sm ${n.readAt ? "text-slate-700" : "font-semibold"}`}>{n.title}</div>
                    <div className="text-xs text-slate-500">{formatDateTime(n.createdAt)}</div>
                  </div>
                  <ChevronRight className="size-4 shrink-0 text-slate-400" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      <LinkButton href="/notificacoes" variant="ghost" className="w-full">Abrir a Central de notificações completa</LinkButton>
    </div>
  );
}
