import { registerRoutine } from "../scheduler";
import { purgeRateRows } from "../price-check";

/**
 * pricecheck.maintenance (consulta de preços, 46.11): apaga as janelas de limite por minuto já vencidas (tabela
 * descartável). Idempotente; roda uma vez por dia junto com as demais rotinas.
 */
registerRoutine("pricecheck.maintenance", async (store) => ({ purged: await purgeRateRows(store) }));
