import { ActionButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/dates";
import { docLinkState } from "@/domain/fiscal-doc-links";
import { revokeDocLinkAction } from "./doc-link-actions";

/** Links da nota já enviados nesta venda, com aberturas e revogação (13.09). */
export function DocLinkList({ saleId, links }: { saleId: string; links: Array<{ id: string; createdAt: string; expiresAt: string; revokedAt: string | null; views: number }> }) {
  if (!links.length) return null;
  const label = { active: "Válido", revoked: "Revogado", expired: "Vencido" } as const;
  const tone = { active: "good", revoked: "neutral", expired: "warn" } as const;
  return (
    <ul className="mt-2 space-y-1 text-xs text-slate-600">
      {links.map((l) => {
        const st = docLinkState(l);
        return (
          <li key={l.id} className="flex flex-wrap items-center gap-2">
            <Badge tone={tone[st]}>{label[st]}</Badge>
            <span>criado {formatDateTime(l.createdAt)} · vale até {formatDateTime(l.expiresAt)} · aberto {l.views}×</span>
            {st === "active" && <ActionButton action={revokeDocLinkAction.bind(null, saleId, l.id)} label="Revogar" variant="ghost" size="sm" confirm="Revogar este link? O cliente não conseguirá mais abrir a nota por ele." />}
          </li>
        );
      })}
    </ul>
  );
}
