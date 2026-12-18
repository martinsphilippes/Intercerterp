import { registerRoutine } from "../scheduler";
import { scheduleDailyBackup } from "../backup";
import { syncSystemRoles } from "@/lib/auth/role-sync";

/**
 * Rotinas diárias do módulo (admin).
 *  - admin.backup: aplica a retenção (remove artefatos vencidos), marca execuções abandonadas como falha
 *    e agenda a cópia automática do dia no horário configurado (parâmetro backup.schedule).
 */
registerRoutine("admin.backup", (store, companyId) => scheduleDailyBackup(store, companyId));

/** admin.roles: perfis de sistema recebem as operações novas dos modelos padrão (idempotente, auditado). */
registerRoutine("admin.roles", (store, companyId) => syncSystemRoles(store, companyId));

/** admin.finance_p1_cleanup: limpeza única autorizada pelo titular em 18/12/2026 (ver domain/maintenance/finance-p1-cleanup). */
registerRoutine("admin.finance_p1_cleanup", async (store, companyId) => (await import("../maintenance/finance-p1-cleanup")).runFinanceP1Cleanup(store, companyId));

/** Empresa da plataforma e contagem de empresas (autorização do titular, 18/12/2026): uma única vez no sistema. */
registerRoutine("admin.platform_setup", async (store, companyId) => (await import("../maintenance/platform-setup")).runPlatformSetup(store, companyId));
