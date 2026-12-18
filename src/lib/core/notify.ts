import { resolveRoleId } from "@/lib/auth/users";
import { unscoped } from "../db/scoped-store";
import { detId, isConflict, listAll } from "../db";
import type { Store } from "../db/types";
import { can, canDo, PLATFORM_ACTIONS, type ModuleKey, type SpecialAction } from "../permissions";

export interface NotifyInput {
  companyId: string;
  branchId?: string | null;
  type: "stock_min" | "receivable_overdue" | "purchase_review" | "fiscal_rejected" | "integration_failure" | "deadline" | "ticket" | "cash" | "info" | "payable_due" | "backup" | "pix_offline";
  priority?: "low" | "normal" | "high" | "critical";
  title: string;
  body?: string;
  link?: string;
  originType?: string;
  originId?: string;
  /** chave da ocorrência na origem: resolver a origem resolve todas as notificações dela */
  occurrenceKey?: string;
  informative?: boolean;
  responsibleName?: string;
  audience: { userIds?: string[]; module?: ModuleKey; action?: SpecialAction; all?: boolean };
}

async function resolveAudience(store: Store, input: NotifyInput): Promise<string[]> {
  if (input.audience.userIds) {
    // destinatários informados: só quem é vinculado à empresa da notificação (ou administrador da plataforma)
    const wanted = [...new Set(input.audience.userIds.filter(Boolean))];
    const found = await Promise.all(wanted.map((id) => unscoped(store).get("users", id)));
    return found.filter((u): u is NonNullable<typeof u> => Boolean(u && ((u.companyIds ?? []).includes(input.companyId) || u.isAdmin))).map((u) => u.id);
  }
  // identidades são globais: a lista sai sem escopo e é filtrada pelo vínculo com a empresa da notificação
  const users = await listAll(unscoped(store), "users", { filters: [["eq", "status", "active"]] });
  // perfis lidos sem restrição de empresa: o perfil legado do usuário pode ser de outra empresa (perfil de sistema equivalente)
  const roleList = await listAll(unscoped(store), "roles");
  const roles = new Map(roleList.map((r) => [r.id, r]));
  return users
    .filter((u) => (u.companyIds ?? []).includes(input.companyId) || u.isAdmin)
    .filter((u) => !input.branchId || u.isAdmin || (u.branchIds ?? []).length === 0 || u.branchIds.includes(input.branchId))
    .filter((u) => {
      if (input.audience.all) return true;
      // perfil do usuário NA empresa da notificação (perfil por empresa)
      const roleId = resolveRoleId(u, input.companyId, roles, roleList);
      const role = roleId ? roles.get(roleId) : null;
      const subject = { isAdmin: Boolean(u.isAdmin), permissions: role?.permissions ?? {}, actions: role?.actions ?? [] };
      if (input.audience.action) return canDo(subject, input.audience.action);
      if (input.audience.module) return can(subject, input.audience.module, "view");
      return false;
    })
    .map((u) => u.id);
}

/** Preferências por tipo (Central de notificações): user_prefs "notifications" = { muted: [tipos] }. */
export const NOTIFICATION_PREFS_KEY = "notifications";

/** Remove destinatários que silenciaram o tipo (prioridade crítica sempre é entregue). */
async function withoutMuted(store: Store, input: NotifyInput, userIds: string[]): Promise<string[]> {
  if (input.priority === "critical") return userIds;
  const out: string[] = [];
  for (const uid of userIds) {
    const p = await store.get("user_prefs", detId("pref", uid, NOTIFICATION_PREFS_KEY)).catch(() => null);
    if (!(Array.isArray(p?.value?.muted) && p!.value.muted.includes(input.type))) out.push(uid);
  }
  return out;
}

/** Cria notificações por destinatário, deduplicadas pela ocorrência. */
export async function notify(store: Store, input: NotifyInput): Promise<number> {
  // multiempresa: avisos para operações da PLATAFORMA (equipe de certificação, gestão da rede) vão para a empresa da
  // plataforma — é lá que essas pessoas trabalham — e não para a empresa dona do registro
  if (input.audience.action && (PLATFORM_ACTIONS as string[]).includes(input.audience.action)) {
    const platforms = await listAll(unscoped(store), "companies", { filters: [["eq", "isPlatform", true]] });
    if (platforms.length) {
      let n = 0;
      for (const p of platforms) n += await notifyCompany(unscoped(store), { ...input, companyId: p.id, branchId: null });
      return n;
    }
  }
  return notifyCompany(store, input);
}

async function notifyCompany(store: Store, input: NotifyInput): Promise<number> {
  const userIds = await withoutMuted(store, input, await resolveAudience(store, input));
  const occ = input.occurrenceKey ?? `${input.type}:${input.originType ?? ""}:${input.originId ?? ""}:${Date.now()}`;
  let created = 0; const pushed: Array<{ id: string; userId: string; type: string; priority: string }> = [];
  for (const userId of userIds) {
    const dedupeKey = `${occ}|${userId}`;
    try {
      await store.create(
        "notifications",
        {
          companyId: input.companyId,
          branchId: input.branchId ?? null,
          userId,
          type: input.type,
          priority: input.priority ?? "normal",
          title: input.title,
          body: input.body ?? "",
          link: input.link ?? null,
          originType: input.originType ?? null,
          originId: input.originId ?? null,
          occurrenceKey: occ,
          occurrenceStatus: input.informative ? "informative" : "open",
          responsibleName: input.responsibleName ?? null,
          dedupeKey,
        },
        detId("notif", dedupeKey),
      );
      created++; pushed.push({ id: detId("notif", dedupeKey), userId, type: input.type, priority: input.priority ?? "normal" });
    } catch (e) {
      if (!isConflict(e)) throw e;
    }
  }
  // app do gestor (37.05): com os avisos no celular ligados, enfileira o envio (nunca falha a notificação)
  if (pushed.length) await (await import("@/domain/mobile/devices")).queueMobilePush(store, input.companyId, input.branchId ?? null, pushed).catch(() => undefined); return created;
}

/** Marca a ocorrência como resolvida na origem (as notificações deixam de ser pendência). */
export async function resolveOccurrence(store: Store, occurrenceKey: string) {
  const items = await listAll(store, "notifications", { filters: [["eq", "occurrenceKey", occurrenceKey], ["eq", "occurrenceStatus", "open"]] });
  for (const n of items) await store.update("notifications", n.id, { occurrenceStatus: "resolved" });
  return items.length;
}

export async function reopenOccurrence(store: Store, occurrenceKey: string) {
  const items = await listAll(store, "notifications", { filters: [["eq", "occurrenceKey", occurrenceKey], ["eq", "occurrenceStatus", "resolved"]] });
  for (const n of items) await store.update("notifications", n.id, { occurrenceStatus: "open", readAt: null, archivedAt: null });
}
