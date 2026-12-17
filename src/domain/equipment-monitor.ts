import { listAll } from "@/lib/db";
import type { Doc } from "@/lib/db/types";
import { requirePerm, type Ctx } from "@/lib/core/ctx";

/**
 * Monitoramento de equipamentos (23.16): painel somente leitura com a situação de cada terminal do PDV (caixa, última
 * venda, último teste da impressora/conector, vendas sem internet pendentes) e de cada aparelho de consulta de preços
 * (último contato). Não envia nada aos equipamentos: lê o que o sistema já registra.
 */

export type Health = "ok" | "warn" | "bad" | "idle";

export interface TerminalSignals {
  status: string;
  printerMode: string;
  lastPrinterTestAt?: string | null;
  lastPrinterTestResult?: string | null;
  sessionOpenedAt?: string | null;
  lastSaleAt?: string | null;
  offlinePending: number;
}

const HOUR = 3_600_000;

/** Classificação pura do terminal. */
export function terminalHealth(t: TerminalSignals, now = new Date()): { health: Health; issues: string[] } {
  if (t.status !== "active") return { health: "idle", issues: ["Terminal inativo"] };
  const issues: string[] = [];
  let health: Health = "ok";
  const bump = (h: Health) => {
    const rank = { ok: 0, idle: 0, warn: 1, bad: 2 } as const;
    if (rank[h] > rank[health]) health = h;
  };
  if (t.offlinePending > 0) {
    issues.push(`${t.offlinePending} venda(s) sem internet aguardando o gerente`);
    bump("warn");
  }
  const result = String(t.lastPrinterTestResult ?? "");
  if (t.printerMode === "connector") {
    if (!t.lastPrinterTestAt) {
      issues.push("Conector da impressora nunca testado");
      bump("warn");
    } else if (/falha/i.test(result)) {
      issues.push("Último teste do conector falhou");
      bump("bad");
    } else if (now.getTime() - new Date(t.lastPrinterTestAt).getTime() > 30 * 24 * HOUR) {
      issues.push("Conector sem teste há mais de 30 dias");
      bump("warn");
    }
  }
  if (t.sessionOpenedAt && now.getTime() - new Date(t.sessionOpenedAt).getTime() > 24 * HOUR) {
    issues.push("Caixa aberto há mais de 24 horas");
    bump("warn");
  }
  if (!t.sessionOpenedAt && !t.lastSaleAt) health = health === "ok" ? "idle" : health;
  return { health, issues };
}

/** Aparelho de consulta de preços: online quando falou com o sistema nos últimos 10 minutos. */
export function deviceHealth(d: { status: string; lastSeenAt?: string | null }, now = new Date()): { health: Health; label: string } {
  if (d.status !== "active") return { health: "idle", label: d.status === "revoked" ? "Revogado" : "Aguardando pareamento" };
  if (!d.lastSeenAt) return { health: "warn", label: "Sem contato" };
  const min = (now.getTime() - new Date(d.lastSeenAt).getTime()) / 60_000;
  if (min <= 10) return { health: "ok", label: "Em uso" };
  if (min <= 24 * 60) return { health: "warn", label: "Sem contato recente" };
  return { health: "bad", label: "Sem contato há mais de 1 dia" };
}

export async function equipmentOverview(ctx: Ctx) {
  requirePerm(ctx, "admin", "view");
  const byBranch = (rows: Doc[]) => rows.filter((r) => !ctx.branchId || r.branchId === ctx.branchId);
  const [terminals, sessions, devices, pending] = await Promise.all([
    listAll(ctx.store, "terminals", { filters: [["eq", "companyId", ctx.companyId]] }),
    listAll(ctx.store, "cash_sessions", { filters: [["eq", "companyId", ctx.companyId], ["eq", "status", ["open", "reopened"]]] }),
    listAll(ctx.store, "price_check_devices", { filters: [["eq", "companyId", ctx.companyId]] }),
    listAll(ctx.store, "pdv_offline_sales", { filters: [["eq", "companyId", ctx.companyId], ["eq", "status", "pending"]] }),
  ]);
  const now = new Date();
  const since = new Date(now.getTime() - 7 * 24 * HOUR).toISOString();
  // última venda (últimos 7 dias) de cada terminal ativo: uma leitura de 1 linha por terminal
  const lastSale = new Map<string, string>();
  await Promise.all(
    byBranch(terminals)
      .filter((t) => t.status === "active")
      .map(async (t) => {
        const r = await ctx.store.list("sales", { filters: [["eq", "terminalId", t.id], ["gte", "completedAt", since]], orderBy: [{ field: "completedAt", dir: "desc" }], limit: 1 });
        if (r.items[0]?.completedAt) lastSale.set(t.id, r.items[0].completedAt);
      }),
  );
  const term = byBranch(terminals)
    .map((t) => {
      const session = sessions.find((x) => x.terminalId === t.id) ?? null;
      const signals: TerminalSignals = { status: t.status, printerMode: t.printerMode, lastPrinterTestAt: t.lastPrinterTestAt, lastPrinterTestResult: t.lastPrinterTestResult, sessionOpenedAt: session?.openedAt ?? null, lastSaleAt: lastSale.get(t.id) ?? null, offlinePending: pending.filter((p) => p.terminalId === t.id).length };
      return { id: t.id, code: t.code, name: t.name, branchId: t.branchId, session, ...signals, ...terminalHealth(signals, now) };
    })
    .sort((a, b) => String(a.code).localeCompare(String(b.code)));
  const dev = byBranch(devices).map((d) => ({ id: d.id, name: d.name, branchId: d.branchId, lastSeenAt: d.lastSeenAt ?? null, queries: d.queries ?? 0, ...deviceHealth({ status: String(d.status ?? ""), lastSeenAt: d.lastSeenAt ?? null }, now) }));
  return { terminals: term, devices: dev };
}
