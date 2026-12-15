import { listAll } from "@/lib/db";
import type { Store } from "@/lib/db/types";
import { notify, resolveOccurrence } from "@/lib/core/notify";
import { registerRoutine } from "../scheduler";
import { OPEN_ALERT_DAYS, openManifests } from "../transport/mdfe";

/**
 * mdfe.open_alert (MDF-e, 04.05/04.23): MDF-e autorizado e não encerrado há OPEN_ALERT_DAYS dias ou mais vira
 * ocorrência `mdfe_open:<id>` (a SEFAZ trava novos manifestos da mesma placa — MOC F85/F87). Resolvida quando o
 * manifesto é encerrado ou cancelado. Idempotente; roda com as rotinas diárias.
 */
export async function notifyOpenManifests(store: Store, companyId: string, ref = new Date()) {
  const docs = await listAll(store, "mdfe_documents", { filters: [["eq", "companyId", companyId], ["eq", "status", "authorized"]] });
  let notified = 0;
  for (const { doc, days } of openManifests(docs, ref)) {
    if (days < OPEN_ALERT_DAYS) continue;
    notified += await notify(store, {
      companyId, branchId: doc.branchId ?? null, type: "deadline", priority: "high",
      title: `MDF-e nº ${doc.number} sem encerramento há ${days} dias`,
      body: `Veículo ${doc.vehicle?.plate ?? ""}, ${doc.ufStart} → ${doc.ufEnd}. Enquanto não for encerrado, a SEFAZ recusa novo MDF-e para esta placa.`,
      link: `/transporte/mdfe/${doc.id}`, originType: "mdfe_document", originId: doc.id, occurrenceKey: `mdfe_open:${doc.id}`, audience: { module: "fiscal" },
    });
  }
  const open = await listAll(store, "notifications", { filters: [["eq", "companyId", companyId], ["eq", "type", "deadline"], ["eq", "occurrenceStatus", "open"]] });
  let resolved = 0;
  for (const k of new Set(open.map((n) => n.occurrenceKey).filter((k): k is string => Boolean(k) && k.startsWith("mdfe_open:")))) {
    const d = await store.get("mdfe_documents", k.slice("mdfe_open:".length));
    if (!d || d.status !== "authorized") resolved += await resolveOccurrence(store, k);
  }
  return { notified, resolved };
}

registerRoutine("mdfe.open_alert", (store, companyId) => notifyOpenManifests(store, companyId));
