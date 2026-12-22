import "server-only";
import { after } from "next/server";
import { configuredBackend } from "../db";

const g = globalThis as { __intercertPostDeploy?: boolean };

/**
 * Tarefa única logo depois da publicação (pedido do titular, 18/12/2026): cria a empresa da plataforma e escreve no
 * registro do servidor a linha dos números (src/domain/maintenance/platform-setup.ts) sem esperar o ciclo diário.
 *  - Roda depois da resposta da primeira página aberta no servidor novo (por exemplo, a tela de login), sem atrasá-la.
 *  - A marca no banco garante UMA execução no sistema inteiro; nas seguintes, cada servidor só lê a marca uma vez.
 *  - Só na publicação de produção com banco de verdade: nunca em prévia, no build, em desenvolvimento ou nos testes.
 */
export function schedulePostDeployOnce() {
  if (g.__intercertPostDeploy) return;
  if (process.env.NODE_ENV !== "production" || process.env.NEXT_PHASE === "phase-production-build") return;
  if (process.env.VERCEL && process.env.VERCEL_ENV !== "production") return;
  if (configuredBackend() !== "postgres") return;
  g.__intercertPostDeploy = true;
  try {
    after(async () => {
      try {
        const [{ getStore }, { runPlatformSetup }] = await Promise.all([import("../db"), import("@/domain/maintenance/platform-setup")]);
        await runPlatformSetup(getStore(), "");
      } catch (e) {
        g.__intercertPostDeploy = false; // falha passageira (banco fora do ar): a próxima página tenta de novo
        console.error(`[platform_setup] não concluída: ${e instanceof Error ? e.message : "erro"}`);
      }
      // etapa 10 (20/12/2026): conferência só de leitura da Focus em produção — uma linha de números por servidor
      try {
        const [{ getStore }, { logFocusProductionCensus }] = await Promise.all([import("../db"), import("@/domain/maintenance/focus-production-census")]);
        await logFocusProductionCensus(getStore());
      } catch (e) {
        console.error(`[focus_producao] não concluída: ${e instanceof Error ? e.message : "erro"}`);
      }
      // pagamento simulado em loja real (22/12/2026): conferência só de leitura — uma linha de números por servidor
      try {
        const [{ getStore }, { logSimulatedPaymentCensus }] = await Promise.all([import("../db"), import("@/domain/maintenance/simulated-payment-census")]);
        await logSimulatedPaymentCensus(getStore());
      } catch (e) {
        console.error(`[pagamento_simulado] não concluída: ${e instanceof Error ? e.message : "erro"}`);
      }
    });
  } catch {
    g.__intercertPostDeploy = false; // fora de uma requisição: nada a fazer
  }
}
