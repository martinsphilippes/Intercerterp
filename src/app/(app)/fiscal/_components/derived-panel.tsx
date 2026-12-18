import Link from "@/components/ui/link";
import type { Doc } from "@/lib/db/types";
import type { SessionInfo } from "@/lib/server/session";
import { Card } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/badge";
import { ActionButton } from "@/components/ui/action-form";
import { featureOn } from "@/lib/server/features";
import { canDo } from "@/lib/permissions";
import { derivedOf } from "@/domain/fiscal/derived-nfe";
import { createDerivedAction } from "../nfe/[id]/actions";

/**
 * NF-e complementar (04.15) e de ajuste (04.16) a partir desta NF-e autorizada. Só aparece com o recurso
 * `notasDerivadas` ligado e a permissão própria; cria um rascunho no assistente de hoje (nada é transmitido aqui).
 */
export async function DerivedPanel({ s, doc, canIssue }: { s: SessionInfo; doc: Doc; canIssue: boolean }) {
  if (doc.model !== "nfe" || doc.status !== "authorized" || !doc.accessKey) return null;
  if (!(await featureOn(s, "notasDerivadas"))) return null;
  const allowed = canIssue && canDo(s.user, "fiscal.derived_nfe");
  const derived = await derivedOf(s.ctx, doc.id);
  if (!allowed && derived.length === 0) return null;
  return (
    <div className="mb-4">
      <Card title="Nota complementar ou de ajuste">
        <p className="mb-3 text-sm text-ink-soft">Cria um rascunho já com a chave desta NF-e referenciada, sem pagamento e sem mexer em estoque ou financeiro. No assistente, deixe nos itens só a diferença a complementar ou ajustar e transmita como hoje.</p>
        {allowed && (
          <div className="flex flex-wrap gap-2">
            <ActionButton action={createDerivedAction.bind(null, doc.id, "complementar")} label="Criar NF-e complementar" size="sm" />
            <ActionButton action={createDerivedAction.bind(null, doc.id, "ajuste")} label="Criar NF-e de ajuste" size="sm" />
          </div>
        )}
        {derived.length > 0 && (
          <ul className="mt-3 space-y-1 text-sm">
            {derived.map((d) => (
              <li key={d.id} className="flex items-center gap-2">
                <Link href={`/fiscal/nfe/${d.id}`} className="font-medium">{d.purpose === "ajuste" ? "Ajuste" : "Complementar"} {d.number ? `nº ${d.number}` : `(${d.ref})`}</Link>
                <StatusBadge kind="fiscal" status={d.status} />
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
