import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { Card, DefinitionList } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { LinkButton } from "@/components/ui/button";
import { formatDateTime } from "@/lib/dates";
import { can, type ModuleKey } from "@/lib/permissions";
import { NEXT_ACTION, TYPE_LABEL, moduleOfLink, noticeLevel } from "@/domain/notifications";
import { mobileSession } from "../../session";
import { MarkRead } from "./mark-read";

export const metadata = { title: "Aviso — app do gestor" };

/**
 * Detalhe de um aviso no celular (37.05). Só a própria pessoa vê o seu aviso, depois do login; é aqui (e não na
 * notificação do celular) que aparece o texto completo. Ao abrir, o aviso fica como lido.
 */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { s } = await mobileSession();
  const { id } = await params;
  const n = await s.ctx.store.get("notifications", id);
  if (!n || n.userId !== s.user.id || n.companyId !== s.ctx.companyId) notFound();
  const level = noticeLevel(n);
  const mod = moduleOfLink(n.link);
  const allowed = Boolean(n.link) && (!mod || can(s.user, mod as ModuleKey));
  const next = NEXT_ACTION[n.type] ?? NEXT_ACTION.info;
  return (
    <div className="mx-auto max-w-xl space-y-4">
      {!n.readAt && <MarkRead id={n.id} />}
      <PageHeader title={n.title} crumbs={[{ label: "App do gestor", href: "/celular" }, { label: "Avisos", href: "/celular/avisos" }, { label: "Detalhe" }]} badges={<Badge tone={level.tone}>{level.label}</Badge>} />
      <Card>
        {n.body && <p className="mb-4 whitespace-pre-line text-sm text-slate-700">{n.body}</p>}
        <DefinitionList
          cols={1}
          items={[
            { label: "Área", value: TYPE_LABEL[n.type] ?? n.type },
            { label: "Quando", value: formatDateTime(n.createdAt) },
            { label: "Situação na origem", value: n.occurrenceStatus === "open" ? "Pendente" : n.occurrenceStatus === "resolved" ? "Resolvida" : "Informativa" },
            { label: "Próxima ação", value: next.text },
          ]}
        />
      </Card>
      <div className="flex flex-col gap-2">
        {allowed && <LinkButton href={n.link} variant="accent" className="w-full">{next.cta}</LinkButton>}
        <LinkButton href="/celular/avisos" variant="secondary" className="w-full">Voltar aos avisos</LinkButton>
      </div>
    </div>
  );
}
