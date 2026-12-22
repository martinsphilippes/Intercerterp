import { detId, isConflict } from "../db";
import type { Store } from "../db/types";
import { CONTRACT_FEATURES, featureAllowedByContract } from "@/domain/tenancy/contract";

const scopeKey = (companyId: string, branchId: string | null | undefined, key: string) => `${companyId}|${branchId ?? "*"}|${key}`;

/** Lê parâmetro na filial e, se ausente, na empresa; senão retorna o padrão. */
export async function getSetting<T>(store: Store, companyId: string, branchId: string | null | undefined, key: string, fallback: T): Promise<T> {
  if (branchId) {
    const b = await store.get("settings", detId("setting", scopeKey(companyId, branchId, key)));
    if (b) return b.value as T;
  }
  const c = await store.get("settings", detId("setting", scopeKey(companyId, null, key)));
  return c ? (c.value as T) : fallback;
}

export async function setSetting(store: Store, companyId: string, branchId: string | null, key: string, value: unknown, userId?: string) {
  const sk = scopeKey(companyId, branchId, key);
  const id = detId("setting", sk);
  const existing = await store.get("settings", id);
  if (existing) return store.update("settings", id, { value, updatedBy: userId ?? null });
  try {
    return await store.create("settings", { companyId, branchId, scopeKey: sk, key, value, updatedBy: userId ?? null }, id);
  } catch (e) {
    if (isConflict(e)) return store.update("settings", id, { value, updatedBy: userId ?? null });
    throw e;
  }
}

/** Parâmetros comerciais/operacionais padrão (editáveis em Administração). */
export const DEFAULT_SETTINGS = {
  "sales.allowNegativeStock": false,
  "sales.consumerFinalAllowed": true,
  "sales.presaleExpiryHours": 72,
  "cash.requireJustificationAbove": 0,
  "cash.withdrawalApprovalAbove": 0,
  "cash.blindClose": false,
  /** venda em caixa aberto por outro operador: "warn" (padrão), "block" ou "allow" */
  "cash.operatorMismatch": "warn",
  "abc.limitA": 8000,
  "abc.limitB": 9500,
  "replenishment.coverageDays": 14,
  "replenishment.historyDays": 90,
  "purchase.revisionRequiresReview": "relevant",
  "purchase.monthlyBudget": 0,
  "purchase.receiptValueTolerance": 0,
  "backup.schedule": { enabled: true, frequency: "daily", time: "02:00", retentionDays: 30, includeFiles: true },
  "notifications.stockMin": true,
  "timezone": "America/Sao_Paulo",
} as const;

/**
 * Padrão de recursos que mudam a operação (nascem DESLIGADOS por empresa: fidelidade muda o cupom e o pagamento, lotes e
 * reserva na pré-venda mudam o estoque, a reforma tributária muda os documentos fiscais). Os demais recursos novos (telas aditivas) nascem ligados.
 */
export const FEATURE_DEFAULTS: Record<string, boolean> = {
  fidelidade: false,
  lotes: false,
  reservaPreVenda: false,
  bipagemContagem: true,
  // Fase 7: fechamento de período financeiro recusa lançamentos retroativos (muda a operação); taxas por bandeira e DRE são aditivos
  fechamentoPeriodo: false,
  taxasCartao: true,
  dre: true,
  /** reforma tributária (FIS-19): grupos IBS/CBS/IS nos documentos — exige também a adesão na configuração fiscal */
  reformaTributaria: false,
  /**
   * tributação completa (Fase 7 — FIS-12/FIS-16): ICMS próprio no CST 10/70, alíquota interestadual 4/7/12%, ICMS-ST com
   * MVA, FCP/FCP-ST, DIFAL e base do PIS/COFINS sem ICMS (parâmetro) — muda valores dos documentos fiscais
   */
  tributacaoCompleta: false,
  /** naturezas de operação cadastradas (FIS-11/07): CFOP e CST padrão por natureza no assistente de NF-e */
  naturezasOperacao: false,
  /** crédito do Simples Nacional (FIS-13): pCredSN/vCredICMSSN nos CSOSN 101/201 e mensagem do art. 23 da LC 123 */
  creditoSimples: false,
  /** etapa 7, grupo 2 (PDV): novidades que só aparecem quando a empresa liga */
  vendaGrade: false,
  balcao: false,
  politicasComerciais: false,
  confirmacaoPedido: false,
  envioDocumentos: false,
  /** etapa 7, grupo 3 (clientes, fornecedores e contas a receber): só aparecem quando a empresa liga */
  cadastroContatos: false,
  buscaCep: false,
  carteiraClientes: false,
  consentimentos: false,
  cadastroTransportadoras: false,
  alteracaoVencimento: false,
  reguaCobranca: false,
  /** etapa 7, grupo 4 (fiscal): só aparecem quando a empresa liga; a emissão de hoje não muda */
  notasDerivadas: false,
  controleRemessas: false,
  consultaDfe: false,
  monitorContingencia: false,
  // Etapa 7, grupo 5 (composição): tudo nasce desligado — inclusive a perda da ficha técnica, que baixa insumo a mais
  combos: false,
  fichaTecnica: false,
  composicaoMultinivel: false,
  simulacaoCustos: false,
  composicaoVariavel: false,
  // Etapa 7, grupo 6 (Pix integrado): tudo nasce desligado
  pixIntegrado: false,
  cobrancaPix: false,
  conciliacaoPix: false,
  // Etapa 7, grupo 7 (app do gestor no celular): tudo nasce desligado
  appGestor: false,
  avisosCelular: false,
  // Food, fase 1 (cardápio): nasce desligado; montar o cardápio não vende nada
  cardapioFood: false,
};

/**
 * Padrão por TIPO de empresa (sobrepõe FEATURE_DEFAULTS): a rede de certificação (§43) nasce ligada nos parceiros da
 * rede e nos escritórios contábeis (nó contador) e desligada no varejo — a plataforma pode ligá-la em Parâmetros.
 */
export const KIND_FEATURE_DEFAULTS: Record<string, Record<string, boolean>> = {
  redeCertificacao: { certification: true, accounting: true, retail: false },
  /** comércio digital (§49): loja própria das empresas de varejo; escritórios e parceiros da rede não vendem mercadoria */
  comercioDigital: { retail: true, accounting: false, certification: false },
};

/** Padrão do recurso para o tipo da empresa (sem regra por tipo: o padrão geral). */
export function featureDefaultFor(key: string, kind: string | null | undefined, fallback = true): boolean {
  const byKind = KIND_FEATURE_DEFAULTS[key];
  if (byKind) return byKind[kind || "retail"] ?? byKind.retail ?? false;
  return featureDefault(key, fallback);
}

/** Recursos novos desligados por padrão (derivado de FEATURE_DEFAULTS). */
export const FEATURES_OFF_BY_DEFAULT = Object.entries(FEATURE_DEFAULTS).filter(([, on]) => !on).map(([k]) => k);

/** Padrão do recurso: o do catálogo acima ou, sem registro, o informado (padrão: ligado). */
export const featureDefault = (key: string, fallback = true) => FEATURE_DEFAULTS[key] ?? fallback;

/**
 * Chave de liga/desliga de recursos novos (evolução por fases). Lê o parâmetro `feature.<key>` (filial → empresa);
 * sem valor gravado, vale o padrão informado, o que permite reverter uma fase sem reimplantar.
 */
/**
 * Recurso ligado? Recursos governados por contrato (loja virtual, rede de certificação — multiempresa, contrato §9) só
 * valem se o módulo estiver contratado: fora do contrato ficam desligados mesmo que alguém os ligue em Parâmetros.
 * Empresa sem contrato registrado (anterior ao multiempresa) segue só o parâmetro.
 */
export async function isFeatureOn(store: Store, companyId: string, branchId: string | null | undefined, key: string, fallback = false): Promise<boolean> {
  const on = Boolean(await getSetting(store, companyId, branchId, `feature.${key}`, fallback));
  if (!on || !companyId || !CONTRACT_FEATURES.has(key)) return on;
  const company = await store.get("companies", companyId).catch(() => null);
  return featureAllowedByContract(company, key);
}

