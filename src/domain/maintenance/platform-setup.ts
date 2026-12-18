import { listAll, isConflict } from "@/lib/db";
import { detId } from "@/lib/db/ids";
import type { Doc, Store } from "@/lib/db/types";
import { unscoped } from "@/lib/db/scoped-store";
import { getSetting } from "@/lib/core/settings";
import { nowIso } from "@/lib/dates";

/**
 * Autorização do titular (18/12/2026):
 *  1. Cria UMA empresa nova "Intercert (plataforma)", só para a plataforma, sem dados de cliente, marcada como empresa
 *     da plataforma (`companies.isPlatform`). Nenhuma empresa existente é marcada ou alterada. Nenhum usuário recebe
 *     vínculo: só quem é administrador da plataforma (isAdmin) a enxerga (src/lib/auth/users.ts:107).
 *     Se já existir uma empresa da plataforma, nada é criado.
 *  2. Escreve no registro do servidor UMA linha só com números: empresas cadastradas, empresas com acesso nos últimos
 *     30 dias, empresas que a limpeza do Financeiro processou, quantos administradores da plataforma existem e o e-mail
 *     do primeiro (instalação inicial) mascarado.
 * Roda uma única vez no sistema inteiro (marca com id fixo); as chamadas seguintes não fazem nada.
 * Pedido do titular (18/12/2026): roda também logo depois da publicação, sem esperar o ciclo diário
 * (src/lib/server/post-deploy.ts). A linha traz ainda a conferência da empresa da plataforma: quantos usuários vinculados,
 * se o CNPJ está vazio e quantos clientes, produtos e vendas ela tem — só números, nenhum nome.
 * Falhou no meio (banco fora do ar): a marca é liberada e a próxima chamada tenta de novo. Servidor que caiu no meio
 * deixa a marca sem fim: depois de 15 minutos outra chamada retoma (a criação da empresa usa ids fixos: nunca duplica).
 */

export const PLATFORM_COMPANY_NAME = "Intercert (plataforma)";
const ONCE_ID = detId("maintenance", "platform-setup", "v1");

/** E-mail mascarado para o registro do servidor: 3 primeiros caracteres + domínio. */
export function maskEmail(email: string | null | undefined): string | null {
  const e = String(email ?? "").trim().toLowerCase();
  const at = e.indexOf("@");
  if (at < 1) return null;
  return `${e.slice(0, Math.min(3, at))}***${e.slice(at)}`;
}

export interface PlatformCensus {
  empresas: number;
  empresasDemonstracao: number;
  empresasComAcesso30d: number;
  limpezaProcessou: number;
  empresaPlataforma: "criada" | "ja_existia";
  administradoresPlataforma: number;
  emailAdministradorInstalacao: string | null;
  verificacaoEmpresaPlataforma: { usuariosVinculados: number; cnpj: "vazio" | "preenchido"; clientes: number; produtos: number; vendas: number };
}

const STALE_MS = 15 * 60_000;

export async function runPlatformSetup(store: Store, _companyId: string, now = new Date()): Promise<PlatformCensus | { skipped: string }> {
  const base = unscoped(store);
  // uma única vez no sistema inteiro
  try {
    await base.create("maintenance_markers", { key: "platform-setup-v1", startedAt: nowIso() }, ONCE_ID);
  } catch (e) {
    if (!isConflict(e)) throw e;
    const m = await base.get("maintenance_markers", ONCE_ID);
    if (!m || m.finishedAt || !(Date.parse(String(m.startedAt ?? "")) < Date.now() - STALE_MS)) return { skipped: "já executada" };
    await base.update("maintenance_markers", ONCE_ID, { startedAt: nowIso() });
  }
  try {
    return await census(base, now);
  } catch (e) {
    await base.delete("maintenance_markers", ONCE_ID).catch(() => undefined);
    throw e;
  }
}

async function census(base: Store, now: Date): Promise<PlatformCensus> {
  const companies = await listAll(base, "companies");
  let status: PlatformCensus["empresaPlataforma"] = "ja_existia";
  let platform = companies.find((c) => c.isPlatform === true) ?? null;
  if (!platform) {
    const { createCompanyWithDefaults } = await import("../setup");
    const { company } = await createCompanyWithDefaults(base, { name: PLATFORM_COMPANY_NAME, tradeName: PLATFORM_COMPANY_NAME, kind: "certification", key: "intercert-platform-v1" });
    platform = await base.update("companies", company.id, { isPlatform: true, isDemo: false });
    status = "criada";
  }
  const users = await listAll(base, "users");
  const since = new Date(now.getTime() - 30 * 86400000).toISOString();
  const real = companies.filter((c) => !c.isDemo);
  const accessed = new Set<string>();
  for (const u of users) if (!u.isDemo && u.lastAccessAt && String(u.lastAccessAt) >= since) for (const c of u.companyIds ?? []) accessed.add(c);
  let cleaned = 0;
  for (const c of companies) if (await getSetting<string | null>(base, c.id, null, "maintenance.financeP1Cleanup", null)) cleaned += 1;
  const admins = users.filter((u: Doc) => u.isAdmin === true && !u.isDemo && u.status !== "inactive").sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")));
  const result: PlatformCensus = {
    empresas: real.length,
    empresasDemonstracao: companies.length - real.length,
    empresasComAcesso30d: real.filter((c) => accessed.has(c.id)).length,
    limpezaProcessou: cleaned,
    empresaPlataforma: status,
    administradoresPlataforma: admins.length,
    emailAdministradorInstalacao: maskEmail(admins[0]?.email),
    verificacaoEmpresaPlataforma: await verifyPlatform(base, platform!, users),
  };
  await base.update("maintenance_markers", ONCE_ID, { finishedAt: nowIso(), result });
  console.info(`[platform_setup] ${JSON.stringify(result)}`);
  return result;
}

/** Conferência da empresa da plataforma: só contagens (nenhum nome, CNPJ ou dado de cliente vai para o registro). */
async function verifyPlatform(base: Store, platform: Doc, users: Doc[]): Promise<PlatformCensus["verificacaoEmpresaPlataforma"]> {
  const count = async (collection: string) => (await listAll(base, collection, { filters: [["eq", "companyId", platform.id]] })).length;
  return {
    usuariosVinculados: users.filter((u) => (u.companyIds ?? []).includes(platform.id)).length,
    cnpj: String(platform.cnpj ?? "").trim() ? "preenchido" : "vazio",
    clientes: await count("customers"),
    produtos: await count("products"),
    vendas: await count("sales"),
  };
}
