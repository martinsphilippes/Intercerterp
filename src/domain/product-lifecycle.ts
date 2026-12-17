/** Ciclo de vida do produto (09.23). Vazio = não informado (comportamento de antes). */
export const PRODUCT_LIFECYCLE = { launch: "Lançamento", regular: "Linha", phase_out: "Saindo de linha", discontinued: "Fora de linha" } as const;
export type ProductLifecycle = keyof typeof PRODUCT_LIFECYCLE;
/** Fora de linha ou saindo de linha: não entra em sugestão de compra/reposição. */
export const lifecycleBlocksReplenishment = (lc: unknown) => lc === "phase_out" || lc === "discontinued";
