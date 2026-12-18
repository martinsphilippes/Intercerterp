import QRCode from "qrcode";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ActionButton } from "@/components/ui/action-form";
import { formatDateTime } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import type { SessionInfo } from "@/lib/server/session";
import { listAll } from "@/lib/db";
import { cancelPixChargeAction, checkPixChargeAction, createPixChargeAction } from "../../pix/actions";

const LABEL: Record<string, string> = { pending: "Aguardando pagamento", unknown: "Sem resposta do provedor", confirmed: "Pago", cancelled: "Cancelada", expired: "Expirada", failed: "Recusada" };

/** 18.06 — cobrança Pix das parcelas em aberto (só com o recurso ligado e a permissão `pix.charge`). */
export async function PixChargePanel({ s, titleId }: { s: SessionInfo; titleId: string }) {
  const ctx = s.ctx;
  const insts = (await listAll(ctx.store, "installments", { filters: [["eq", "titleId", titleId]] })).sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
  const charges = await listAll(ctx.store, "pix_charges", { filters: [["eq", "companyId", ctx.companyId], ["eq", "titleId", titleId]] });
  const open = insts.filter((i) => ["open", "partial"].includes(i.status) && i.balance > 0);
  if (!open.length && !charges.length) return null;
  const qr = new Map<string, string>();
  for (const c of charges) if (c.qrCode && c.status === "pending") qr.set(c.id, await QRCode.toString(c.qrCode, { type: "svg", margin: 1, width: 160 }));
  return (
    <Card title="Cobrança Pix" description="Pix da parcela na conta da loja. A parcela é baixada sozinha quando o provedor confirma.">
      <ul className="divide-y divide-line text-sm">
        {insts.map((i) => {
          const mine = charges.filter((c) => c.installmentId === i.id).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
          const live = mine.find((c) => c.status === "pending" || c.status === "unknown");
          const canCreate = ["open", "partial"].includes(i.status) && i.balance > 0 && !live;
          if (!mine.length && !canCreate) return null;
          return (
            <li key={i.id} className="space-y-2 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>Parcela {i.number} — saldo {formatMoney(i.balance)}</span>
                {canCreate && <ActionButton action={createPixChargeAction.bind(null, titleId, i.id)} size="sm" label="Gerar cobrança Pix" />}
              </div>
              {mine.slice(0, 3).map((c) => (
                <div key={c.id} className="flex flex-wrap items-start gap-3 rounded border border-line p-2">
                  {qr.get(c.id) && <div className="size-40 shrink-0" dangerouslySetInnerHTML={{ __html: qr.get(c.id)! }} />}
                  <div className="min-w-0 flex-1 space-y-1">
                    <p><Badge tone={c.status === "confirmed" ? "good" : c.status === "pending" ? "info" : "neutral"}>{LABEL[c.status] ?? c.status}</Badge> {formatMoney(c.amount)} · {c.reference}{c.isSimulated && <Badge tone="sim">simulação</Badge>}</p>
                    {c.qrCode && c.status === "pending" && <code className="block break-all rounded bg-slate-50 p-1 text-xs">{c.qrCode}</code>}
                    {c.expiresAt && c.status === "pending" && <p className="text-xs text-slate-500">Vale até {formatDateTime(c.expiresAt)}</p>}
                    {c.errorMessage && <p className="text-xs text-amber-800">{c.errorMessage}</p>}
                    {(c.status === "pending" || c.status === "unknown") && (
                      <div className="flex gap-2">
                        <ActionButton action={checkPixChargeAction.bind(null, titleId, c.id)} size="sm" variant="secondary" label="Consultar pagamento" />
                        <ActionButton action={cancelPixChargeAction.bind(null, titleId, c.id)} size="sm" variant="ghost" confirm="Cancelar a cobrança no provedor?" label="Cancelar" />
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
