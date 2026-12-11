import { detId, isConflict, listAll } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { nowIso } from "@/lib/dates";
import { BusinessError, assert } from "@/lib/core/errors";
import { unscoped } from "@/lib/db/scoped-store";
import { requireAction, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";

/**
 * Central de integrações (Tela 40). Estados medidos:
 *  not_configured → configured_untested → operational | unavailable | error  (simulated = provedor de simulação respondendo)
 * Credenciais nunca são gravadas no banco: guardamos apenas o NOME da variável de ambiente (secretRefs).
 * Configuração preenchida não equivale a conexão operacional: o estado só muda com um teste real.
 */

export type IntegrationKind =
  | "pix"
  | "card_tef"
  | "fiscal_nfe"
  | "fiscal_nfse"
  | "bank"
  | "accounting"
  | "accounting_dominio"
  | "email"
  | "store_gateway"
  | "store_bank"
  | "store_logistics"
  | "store_domains";

/** Integrações do comércio digital (Telas 49–64): sempre por empresa (a loja é uma por empresa). */
export const STORE_INTEGRATION_KINDS: IntegrationKind[] = ["store_gateway", "store_bank", "store_logistics", "store_domains"];

export interface CatalogProvider {
  id: string;
  label: string;
  secrets: string[];
  config: string[];
  /** variável de ambiente sugerida por segredo */
  defaultRefs?: Record<string, string>;
  /**
   * Prefixos aceitos para o NOME das variáveis de credencial deste provedor: o servidor envia o VALOR da variável
   * ao provedor, então só variáveis "do provedor" podem ser vinculadas (nunca segredos do próprio sistema).
   */
  refPrefixes?: string[];
  /** o que o teste faz (ou por que não há teste) */
  test: string;
  simulated?: boolean;
}

/** Variáveis aceitas para o token da Focus NFe (NF-e, NFC-e e NFS-e). */
export const FOCUS_REF_PREFIXES = ["FOCUSNFE_", "FOCUS_", "NFE_", "NFCE_", "NFSE_"];
/** Variáveis aceitas para o código do CSC da NFC-e. */
export const CSC_REF_PREFIXES = ["NFCE_", "CSC_", "FOCUSNFE_", "FOCUS_"];

export const INTEGRATION_CATALOG: Record<IntegrationKind, { label: string; description: string; providers: CatalogProvider[]; consumer: string; consumers: Array<{ label: string; href: string }> }> = {
  pix: {
    label: "Pix",
    description: "Cobranças Pix com QR Code dinâmico e confirmação pelo provedor.",
    providers: [
      { id: "mercadopago", label: "Mercado Pago", secrets: ["accessToken"], config: [], defaultRefs: { accessToken: "MERCADOPAGO_ACCESS_TOKEN" }, refPrefixes: ["MERCADOPAGO_", "MP_"], test: "Consulta autenticada à API do provedor (provider.test)." },
      { id: "simulated", label: "Simulação (sem valor financeiro)", secrets: [], config: [], test: "Verifica o provedor de simulação (sem instituição real).", simulated: true },
    ],
    consumer: "PDV → Pagamento da venda",
    consumers: [{ label: "PDV — pagamento Pix", href: "/pdv" }, { label: "Histórico de vendas", href: "/vendas" }],
  },
  card_tef: {
    label: "Cartões / TEF",
    description: "Cartões de débito e crédito. Sem TEF integrado, o PDV registra NSU/autorização da maquininha como pagamento manual.",
    providers: [
      { id: "manual_pos", label: "Maquininha (registro manual de NSU)", secrets: [], config: ["acquirer", "debitFeeBps", "creditFeeBps", "debitDays", "creditDays"], test: "Sem teste: não há conexão remota — o operador registra NSU/autorização manualmente." },
      { id: "tef_connector", label: "TEF via conector local", secrets: [], config: [], test: "Resultado medido pelo navegador de cada caixa (Administração → Terminais → Testar conector). O servidor não acessa o conector, que roda no computador do caixa." },
    ],
    consumer: "PDV → Pagamento da venda; Financeiro → Liquidação de cartões",
    consumers: [{ label: "PDV — cartões", href: "/pdv" }, { label: "Recebíveis de cartão", href: "/financeiro/cartoes" }],
  },
  fiscal_nfe: {
    label: "NF-e / NFC-e",
    description: "Emissão, consulta, cancelamento, CC-e e inutilização de NF-e e NFC-e (configuração fiscal por filial).",
    providers: [
      { id: "focusnfe", label: "Focus NFe", secrets: ["token"], config: [], defaultRefs: { token: "FOCUSNFE_TOKEN" }, refPrefixes: FOCUS_REF_PREFIXES, test: "Consulta autenticada à API Focus NFe (testFiscalConnection)." },
      { id: "simulated", label: "Simulação (documento sem validade fiscal)", secrets: [], config: [], test: "Verifica o provedor de simulação (sem SEFAZ).", simulated: true },
      {
        id: "sefaz",
        label: "SEFAZ direto (sem custo de provedor)",
        secrets: [],
        config: [],
        test: "Consulta o status do serviço da SEFAZ da UF do emitente (NFeStatusServico4) com o certificado A1 da empresa. Fase 1: NF-e em homologação; NFC-e, eventos e produção nas próximas fases.",
      },
    ],
    consumer: "Fiscal → NF-e / NFC-e; PDV → Venda concluída",
    consumers: [{ label: "Fiscal — NF-e", href: "/fiscal/nfe" }, { label: "Fiscal — NFC-e (PDV)", href: "/fiscal/nfce" }, { label: "Configurações fiscais", href: "/fiscal/configuracoes" }],
  },
  fiscal_nfse: {
    label: "NFS-e",
    description: "Emissão de notas de serviço pelo padrão nacional ou municipal do provedor (configuração fiscal por filial).",
    providers: [
      { id: "focusnfe", label: "Focus NFe", secrets: ["token"], config: [], defaultRefs: { token: "FOCUSNFE_TOKEN" }, refPrefixes: FOCUS_REF_PREFIXES, test: "Consulta autenticada à API Focus NFe (testFiscalConnection)." },
      { id: "simulated", label: "Simulação (documento sem validade fiscal)", secrets: [], config: [], test: "Verifica o provedor de simulação (sem prefeitura).", simulated: true },
      {
        id: "nfse_nacional",
        label: "NFS-e Padrão Nacional (sem custo de provedor)",
        secrets: [],
        config: [],
        test: "Consulta o convênio do município do prestador no Sistema Nacional NFS-e (ADN) e a Sefin Nacional com o certificado A1 da empresa. Fase 4: emissão e cancelamento em produção restrita; produção depois da homologação real.",
      },
    ],
    consumer: "Fiscal → NFS-e",
    consumers: [{ label: "Fiscal — NFS-e", href: "/fiscal/nfse" }],
  },
  bank: {
    label: "Conexão bancária",
    description: "Importação de extratos OFX/CSV e retornos CNAB 240/400. Conexão automática requer API do banco.",
    providers: [
      { id: "file_import", label: "Importação de arquivos (OFX, CSV, CNAB)", secrets: [], config: [], test: "Sem teste: não há conexão remota — os arquivos são importados manualmente na conciliação." },
      { id: "open_finance", label: "API bancária / Open Finance", secrets: ["clientId", "clientSecret"], config: [], defaultRefs: { clientId: "BANK_CLIENT_ID", clientSecret: "BANK_CLIENT_SECRET" }, refPrefixes: ["BANK_", "BANCO_", "OPENFINANCE_", "OPEN_FINANCE_"], test: "Conector de API bancária não implementado nesta versão." },
    ],
    consumer: "Financeiro → Conciliação bancária",
    consumers: [{ label: "Conciliação bancária", href: "/financeiro/conciliacao" }],
  },
  accounting: {
    label: "Área da contabilidade",
    description: "Pacote de XMLs e relatórios CSV do período para o escritório contábil: por e-mail e/ou direto na caixa de entrada do escritório, quando ele usa o Intercert (vínculo por código).",
    providers: [{ id: "export_package", label: "Pacote de exportação (ZIP) + e-mail", secrets: [], config: ["accountantEmail", "accountantName"], test: "Envia mensagem de teste pelo canal de e-mail ao usuário logado (comprova a entrega do canal)." }],
    consumer: "Fiscal → Relatórios fiscais",
    consumers: [{ label: "Relatórios fiscais — exportação", href: "/fiscal/relatorios?tab=exportacao" }],
  },
  accounting_dominio: {
    label: "Domínio (Thomson Reuters) — lançamentos",
    description: "Arquivo de lançamentos contábeis (texto com separador) para importação na Domínio, a partir dos títulos e baixas do período. Só configuração do layout e das contas — sem API: o arquivo é gerado no Financeiro e importado pelo escritório.",
    providers: [
      {
        id: "dominio_txt",
        label: "Arquivo texto de lançamentos (layout com separador)",
        secrets: [],
        config: ["dominioCompanyCode", "regime", "separator", "historyCode", "accountSuppliers", "accountCustomers", "accountCash", "accountDefaultExpense", "accountDefaultRevenue", "accountInterestPaid", "accountInterestReceived", "accountDiscountObtained", "accountDiscountGranted", "accountBankFees"],
        test: "Sem conexão remota: confere se as contas obrigatórias do layout estão preenchidas. O arquivo é gerado em Financeiro › Exportação Domínio e importado na Domínio pelo escritório.",
      },
    ],
    consumer: "Financeiro → Exportação para a Domínio",
    consumers: [{ label: "Exportação de lançamentos (Domínio)", href: "/financeiro/exportacao-dominio" }],
  },
  store_gateway: {
    label: "Gateway de pagamento da loja virtual",
    description:
      "Pix, cartão e boleto do checkout da loja própria. O Gateway Intercert entra por esta integração: o checkout, os pedidos, a conciliação e o monitor já usam a interface do provedor; até a ligação, a simulação aprova, recusa e expira pagamentos sem valor financeiro.",
    providers: [
      { id: "simulated", label: "Simulação (sem cobrança real)", secrets: [], config: [], test: "Verifica o provedor de simulação (cobranças sem valor financeiro).", simulated: true },
      {
        id: "intercert",
        label: "Gateway Intercert",
        secrets: ["apiKey", "webhookSecret"],
        config: ["merchantId"],
        defaultRefs: { apiKey: "GATEWAY_INTERCERT_API_KEY", webhookSecret: "GATEWAY_INTERCERT_WEBHOOK_SECRET" },
        refPrefixes: ["GATEWAY_INTERCERT_", "INTERCERT_GATEWAY_"],
        test: "Conector reservado: a chamada à API do Gateway Intercert entra na integração (os avisos de pagamento já são recebidos e conferidos por assinatura).",
      },
    ],
    consumer: "Comércio digital → Checkout, pedidos e conciliação",
    consumers: [{ label: "Pagamentos da loja", href: "/comercio-digital/pagamentos" }, { label: "Pedidos on-line", href: "/comercio-digital/pedidos" }],
  },
  store_bank: {
    label: "Banco Intercert — conta da loja",
    description:
      "Conta que recebe os créditos do gateway, conciliação dos repasses e transferências (saques). Até a ligação, a simulação credita os pagamentos no prazo de cada meio e os repasses ficam como solicitação registrada.",
    providers: [
      { id: "simulated", label: "Simulação (créditos sem valor financeiro)", secrets: [], config: [], test: "Verifica o provedor de simulação (créditos e repasses sem banco real).", simulated: true },
      {
        id: "intercert",
        label: "Banco Intercert",
        secrets: ["clientId", "clientSecret"],
        config: ["accountNumber"],
        defaultRefs: { clientId: "BANCO_INTERCERT_CLIENT_ID", clientSecret: "BANCO_INTERCERT_CLIENT_SECRET" },
        refPrefixes: ["BANCO_INTERCERT_", "INTERCERT_BANK_"],
        test: "Conector reservado: extrato, crédito e transferência pela API do Banco Intercert entram na integração.",
      },
    ],
    consumer: "Comércio digital → Banco e conciliação",
    consumers: [{ label: "Banco e conciliação da loja", href: "/comercio-digital/banco" }],
  },
  store_logistics: {
    label: "Logística da loja (transportadora e entrega por terceiros)",
    description:
      "Cotação de frete, etiqueta e rastreio. Retirada e entrega própria (faixas de CEP) não dependem de integração; transportadora e entrega por terceiros usam este conector — até a ligação, a simulação cota por peso, distância de CEP e prazo.",
    providers: [
      { id: "simulated", label: "Simulação (tabela de referência)", secrets: [], config: [], test: "Verifica o provedor de simulação (cotações e rastreio sem transportadora real).", simulated: true },
      {
        id: "carrier_api",
        label: "Plataforma de fretes (API)",
        secrets: ["token"],
        config: ["serviceCodes"],
        defaultRefs: { token: "FRETES_API_TOKEN" },
        refPrefixes: ["FRETES_", "LOGISTICA_", "TRANSPORTADORA_"],
        test: "Conector reservado: cotação, etiqueta e rastreio pela API da plataforma escolhida entram na integração.",
      },
      {
        id: "delivery_api",
        label: "Entrega por aplicativo (API)",
        secrets: ["token"],
        config: [],
        defaultRefs: { token: "ENTREGAS_API_TOKEN" },
        refPrefixes: ["ENTREGAS_", "DELIVERY_"],
        test: "Conector reservado: chamada do entregador e acompanhamento pela API do aplicativo entram na integração.",
      },
    ],
    consumer: "Comércio digital → Frete e logística",
    consumers: [{ label: "Frete e logística", href: "/comercio-digital/frete" }, { label: "Pedidos on-line", href: "/comercio-digital/pedidos" }],
  },
  store_domains: {
    label: "Domínio próprio da loja",
    description:
      "Liga o domínio da empresa (ex.: www.minhaloja.com.br) à loja. Sem integração, o lojista aponta o DNS e o sistema confere o apontamento; com a API da hospedagem, o domínio também é cadastrado no projeto automaticamente (certificado HTTPS emitido pela hospedagem).",
    providers: [
      { id: "manual_dns", label: "Apontamento manual (DNS)", secrets: [], config: [], test: "Confere a resolução DNS dos domínios cadastrados (sem credencial)." },
      {
        id: "hosting_api",
        label: "API da hospedagem (cadastro automático do domínio)",
        secrets: ["token"],
        config: ["projectId", "teamId"],
        defaultRefs: { token: "DOMINIOS_API_TOKEN" },
        refPrefixes: ["DOMINIOS_"],
        test: "Consulta autenticada ao projeto na hospedagem (somente leitura).",
      },
    ],
    consumer: "Comércio digital → Editor da loja (domínio)",
    consumers: [{ label: "Domínio da loja", href: "/comercio-digital/editor?aba=dominio" }],
  },
  email: {
    label: "E-mail",
    description: "Envio de documentos, convites e recuperação de senha.",
    providers: [
      { id: "resend", label: "Resend (API)", secrets: ["apiKey"], config: ["from"], defaultRefs: { apiKey: "RESEND_API_KEY" }, refPrefixes: ["RESEND_"], test: "Envio real de mensagem de teste ao usuário logado." },
    ],
    consumer: "Documentos, convites, suporte",
    consumers: [{ label: "NFC-e/NF-e por e-mail", href: "/fiscal/nfce" }, { label: "Pacote à contabilidade", href: "/fiscal/relatorios?tab=exportacao" }],
  },
};

export const CONFIG_LABEL: Record<string, string> = {
  acquirer: "Adquirente",
  debitFeeBps: "Taxa débito (bps)",
  creditFeeBps: "Taxa crédito (bps)",
  debitDays: "Prazo débito (dias)",
  creditDays: "Prazo crédito (dias)",
  connectorUrl: "URL do conector TEF",
  accountantEmail: "E-mail da contabilidade",
  accountantName: "Contato na contabilidade",
  linkedFirmName: "Escritório vinculado (Intercert)",
  merchantId: "Código do estabelecimento no gateway",
  accountNumber: "Conta no Banco Intercert",
  serviceCodes: "Serviços de frete (códigos separados por vírgula)",
  projectId: "Projeto na hospedagem (ID)",
  teamId: "Equipe na hospedagem (ID, opcional)",
  from: "Remetente (From)",
  dominioCompanyCode: "Código da empresa na Domínio",
  regime: "Regime dos lançamentos (competencia ou caixa)",
  separator: "Separador de campos (padrão ;)",
  historyCode: "Código do histórico padrão",
  accountSuppliers: "Conta Fornecedores (passivo)",
  accountCustomers: "Conta Clientes (ativo)",
  accountCash: "Conta Caixa/Bancos padrão (sem código na conta financeira)",
  accountDefaultExpense: "Conta de despesa/compra padrão (categoria sem código)",
  accountDefaultRevenue: "Conta de receita padrão (categoria sem código)",
  accountInterestPaid: "Juros e multas pagos",
  accountInterestReceived: "Juros e multas recebidos",
  accountDiscountObtained: "Descontos obtidos",
  accountDiscountGranted: "Descontos concedidos",
  accountBankFees: "Tarifas bancárias/taxas",
};

export const SECRET_LABEL: Record<string, string> = { accessToken: "Access token", connectorToken: "Token do conector", token: "Token da API", clientId: "Client ID", clientSecret: "Client secret", apiKey: "Chave da API", webhookSecret: "Segredo de assinatura dos avisos (webhook)" };

export const STATUS_LABEL: Record<string, string> = {
  not_configured: "Não configurada",
  configured_untested: "Configurada sem teste",
  operational: "Operacional",
  unavailable: "Indisponível",
  error: "Erro",
  simulated: "Simulação",
};

const scopeKey = (companyId: string, branchId: string | null | undefined, kind: string) => `${companyId}|${branchId ?? "*"}|${kind}`;
export const integrationId = (companyId: string, branchId: string | null | undefined, kind: string) => detId("integration", scopeKey(companyId, branchId, kind));

// ───────────────────────────── Referências de credencial (nome da variável de ambiente)

/** Formato do NOME da variável de ambiente que guarda uma credencial (nunca o valor). */
export const SECRET_REF_FORMAT = /^[A-Z][A-Z0-9_]{2,63}$/;

/**
 * Variáveis do próprio servidor (banco, sessão, rotinas, hospedagem, nuvem, sistema operacional). Nunca são aceitas
 * como credencial de integração: o servidor envia o VALOR da variável vinculada ao provedor.
 */
const RESERVED_ENV_NAMES = new Set([
  "CRON_SECRET", "SETUP_TOKEN", "DATA_BACKEND", "DATABASE_URL", "MEMORY_TX_MODE", "FOCUSNFE_BASE_URL", "BASE_URL", "APP_URL",
  "PATH", "HOME", "USER", "USERNAME", "PWD", "OLDPWD", "SHELL", "HOSTNAME", "HOST", "PORT", "TMPDIR", "TMP", "TEMP", "LANG", "TZ", "CI",
  "LOGIN", "PASSWORD", "TOKEN", "API_KEY", "SECRET", "SECRET_KEY", "PRIVATE_KEY",
]);
const RESERVED_ENV_PREFIXES = [
  "APPWRITE_", "NEXT_", "NODE_", "NPM_", "VERCEL", "SESSION", "AWS_", "AZURE_", "GOOGLE_", "GCP_", "GCLOUD_", "FIREBASE_", "GITHUB_", "GIT_",
  "DATABASE_", "DB_", "POSTGRES", "PG", "MYSQL", "MONGO", "REDIS", "KV_", "BLOB_", "EDGE_CONFIG", "CRON_", "SETUP_", "REMOCAO_", "DATA_", "AUTH_", "JWT_",
  "LOCAL_", "DEMO_", "APP_", "HTTP_", "HTTPS_", "NO_PROXY", "ALL_PROXY", "SSL_", "LD_", "XDG_", "ANTHROPIC", "CLAUDE", "OPENAI", "SENTRY_", "TURBO_",
];

export function isReservedEnvName(name: string) {
  return RESERVED_ENV_NAMES.has(name) || RESERVED_ENV_PREFIXES.some((p) => name.startsWith(p));
}

/**
 * Problema no NOME de variável informado para uma credencial (ou null se aceito): formato, variável reservada do
 * sistema e — quando informados — prefixos do provedor.
 */
export function secretRefProblem(name: string | null | undefined, opts: { label: string; example: string; prefixes?: string[] | null }): string | null {
  const v = String(name ?? "").trim();
  if (!SECRET_REF_FORMAT.test(v)) return `"${opts.label}": informe o NOME da variável de ambiente (ex.: ${opts.example}), nunca o valor da credencial — letras maiúsculas, dígitos e "_", de 3 a 64 caracteres.`;
  if (isReservedEnvName(v)) return `"${opts.label}": a variável ${v} é do próprio sistema (banco, sessão, rotinas ou hospedagem) e não pode ser vinculada a uma integração. Crie uma variável própria para a credencial (ex.: ${opts.example}).`;
  if (opts.prefixes?.length && !opts.prefixes.some((p) => v.startsWith(p))) return `"${opts.label}": o nome da variável deve começar com ${opts.prefixes.join(", ")} (ex.: ${opts.example}) — somente credenciais deste provedor podem ser enviadas a ele.`;
  return null;
}

/**
 * Multiempresa: a variável de ambiente de uma credencial tem DONO — a primeira empresa que a vinculou. Outra empresa não
 * pode apontar para ela (emitiria nota, cobraria ou enviaria e-mail com a conta alheia). Exceção: credenciais que a
 * plataforma oferece a todas, listadas em `ERP_CREDENCIAIS_COMPARTILHADAS` (nomes separados por vírgula).
 * A mensagem não revela qual empresa usa a variável.
 */
export async function assertSecretRefsOwned(ctx: Ctx, refs: string[]) {
  const wanted = [...new Set(refs.map((r) => String(r ?? "").trim()).filter(Boolean))];
  if (!wanted.length) return;
  const shared = new Set(String(process.env.ERP_CREDENCIAIS_COMPARTILHADAS ?? "").split(",").map((x) => x.trim()).filter(Boolean));
  const others = (await listAll(unscoped(ctx.store), "integrations")).filter((i) => i.companyId !== ctx.companyId);
  for (const ref of wanted) {
    if (shared.has(ref)) continue;
    if (others.some((i) => Object.values(i.secretRefs ?? {}).includes(ref)))
      throw new BusinessError(`A variável ${ref} já é a credencial de outra empresa desta instalação. Crie uma variável própria para esta empresa (ex.: ${ref}_${String(ctx.companyId).slice(0, 6).toUpperCase()}) e vincule-a aqui.`, "secret_ref_owned");
  }
}

/** Problema no nome da variável de um segredo do provedor do catálogo. */
export function providerSecretProblem(prov: CatalogProvider, secret: string, name: string | null | undefined) {
  return secretRefProblem(name, { label: SECRET_LABEL[secret] ?? secret, example: prov.defaultRefs?.[secret] ?? `${prov.refPrefixes?.[0] ?? "MINHA_"}CHAVE`, prefixes: prov.refPrefixes });
}

/** Token da Focus NFe (configuração fiscal / integração fiscal). */
export function fiscalTokenRefProblem(name: string | null | undefined) {
  return secretRefProblem(name, { label: "Variável do token", example: "FOCUSNFE_TOKEN", prefixes: FOCUS_REF_PREFIXES });
}

/** Código do CSC da NFC-e. */
export function cscRefProblem(name: string | null | undefined) {
  return secretRefProblem(name, { label: "CSC da NFC-e — variável do código", example: "NFCE_CSC", prefixes: CSC_REF_PREFIXES });
}

/** Chaves de configuração nunca aceitas: o endereço do provedor é fixo no código (evita desviar credenciais — SSRF). */
const FORBIDDEN_CONFIG_KEYS = ["baseUrl"];

const catalogProvider = (kind: string, provider: string | null | undefined) => INTEGRATION_CATALOG[kind as IntegrationKind]?.providers.find((p) => p.id === provider);

/**
 * Provedores desligados: o registro antigo pode continuar gravado, mas a integração vale como NÃO configurada (nada é
 * enviado a eles; a tela pede outro provedor). E-mail: o Appwrite Messaging saiu com o Appwrite (§48).
 */
const RETIRED_PROVIDERS: Partial<Record<IntegrationKind, readonly string[]>> = { email: ["appwrite_messaging"] };

export function retiredProvider(integration: Doc): boolean {
  return Boolean(RETIRED_PROVIDERS[integration.kind as IntegrationKind]?.includes(String(integration.provider)));
}

/** Somente os segredos do provedor no catálogo atual (vínculos antigos de outros provedores/versões são ignorados). */
export function effectiveSecretRefs(integration: Doc): Record<string, string> {
  const prov = catalogProvider(integration.kind, integration.provider);
  const refs: Record<string, string> = {};
  for (const s of prov?.secrets ?? []) {
    const v = integration.secretRefs?.[s];
    if (typeof v === "string" && v) refs[s] = v;
  }
  return refs;
}

/** Vínculo de credencial gravado com nome não permitido (ex.: gravado antes desta validação) — a integração não opera. */
export function integrationRefProblem(integration: Doc): string | null {
  const prov = catalogProvider(integration.kind, integration.provider);
  if (!prov) return null;
  const refs = effectiveSecretRefs(integration);
  for (const s of prov.secrets) if (refs[s]) {
    const p = providerSecretProblem(prov, s, refs[s]);
    if (p) return p;
  }
  return null;
}

/** Cópia segura para os consumidores: sem chaves de configuração proibidas e só com os segredos do provedor. */
function safeIntegration(integration: Doc): Doc {
  const config: Record<string, any> = { ...(integration.config ?? {}) };
  for (const k of FORBIDDEN_CONFIG_KEYS) delete config[k];
  return { ...integration, config, secretRefs: effectiveSecretRefs(integration) };
}

/** Registro efetivo (filial habilitada ou empresa), sem saneamento — uso administrativo (ex.: remover vínculo inválido). */
export async function findIntegration(store: Store, companyId: string, branchId: string | null | undefined, kind: IntegrationKind): Promise<Doc | null> {
  if (branchId) {
    const b = await store.get("integrations", detId("integration", scopeKey(companyId, branchId, kind)));
    if (b && b.enabled !== false) return b;
  }
  const c = await store.get("integrations", detId("integration", scopeKey(companyId, null, kind)));
  return c && c.enabled !== false ? c : null;
}

/**
 * Integração efetiva para a filial (específica ou da empresa). Registro com vínculo de credencial não permitido ou de
 * provedor desligado é tratado como não configurado (null); a configuração devolvida nunca traz URL base (endereço fixo
 * do provedor).
 */
export async function getIntegration(store: Store, companyId: string, branchId: string | null | undefined, kind: IntegrationKind): Promise<Doc | null> {
  const raw = await findIntegration(store, companyId, branchId, kind);
  if (!raw || retiredProvider(raw) || integrationRefProblem(raw)) return null;
  return safeIntegration(raw);
}

export async function saveIntegration(
  ctx: Ctx,
  input: { kind: IntegrationKind; branchId: string | null; provider: string; environment?: string; config?: Record<string, any>; secretRefs?: Record<string, string>; enabled?: boolean },
  opts: { unlinkSecrets?: boolean } = {},
) {
  requireAction(ctx, "admin.integrations");
  const cat = INTEGRATION_CATALOG[input.kind];
  assert(cat, "Tipo de integração desconhecido.");
  // a loja virtual é uma por empresa: as integrações dela valem para a empresa inteira (nunca por filial)
  if (STORE_INTEGRATION_KINDS.includes(input.kind)) input = { ...input, branchId: null };
  // multiempresa: filial de outra empresa (ou inexistente) não vira integração órfã nesta
  if (input.branchId) {
    const b = await ctx.store.get("branches", input.branchId);
    assert(b && b.companyId === ctx.companyId, "Filial não encontrada nesta empresa.");
  }
  const prov = cat.providers.find((p) => p.id === input.provider);
  assert(prov, "Provedor não suportado para esta integração.");
  // o endereço da API é fixo no código de cada provedor: nunca configurável (o servidor enviaria a credencial a ele)
  for (const k of FORBIDDEN_CONFIG_KEYS) {
    const v = input.config?.[k];
    assert(v === undefined || v === null || v === "", "O endereço (URL base) da API do provedor não é configurável: o sistema usa somente o endereço oficial do provedor.", "forbidden_config");
  }
  const refs: Record<string, string> = {};
  for (const s of prov.secrets) {
    // "Remover vínculo": não repõe o nome padrão da variável (a integração fica sem credencial até novo vínculo)
    const v = (input.secretRefs?.[s] ?? (opts.unlinkSecrets ? "" : prov.defaultRefs?.[s]) ?? "").trim();
    if (!v) continue;
    const problem = providerSecretProblem(prov, s, v);
    assert(!problem, problem ?? "", "secret_ref");
    refs[s] = v;
  }
  const config: Record<string, any> = {};
  for (const k of prov.config) if (input.config?.[k] !== undefined && input.config[k] !== "") config[k] = input.config[k];
  if (input.config?.connectionName) config.connectionName = String(input.config.connectionName).trim().slice(0, 120);
  if (config.accountantEmail) assert(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(config.accountantEmail)), "E-mail da contabilidade inválido.");
  if (config.connectorUrl) assert(/^https?:\/\//.test(String(config.connectorUrl)), "URL do conector inválida.");
  if (input.kind === "accounting_dominio") {
    const { validateDominioConfig } = await import("./accounting/dominio");
    const problem = validateDominioConfig(config);
    assert(!problem, problem ?? "", "invalid_config");
  }
  await assertSecretRefsOwned(ctx, Object.values(refs));
  const sk = scopeKey(ctx.companyId, input.branchId, input.kind);
  const id = detId("integration", sk);
  const data = {
    companyId: ctx.companyId,
    branchId: input.branchId,
    scopeKey: sk,
    kind: input.kind,
    provider: input.provider,
    environment: input.environment ?? "homologacao",
    config,
    secretRefs: refs,
    enabled: input.enabled ?? true,
    status: "configured_untested",
    lastTestMessage: "Configuração salva — execute o teste para medir a conexão.",
  };
  const existing = await ctx.store.get("integrations", id);
  // vínculo com o escritório contábil (aceito por código) não é campo do formulário: preservado ao salvar a configuração
  if (input.kind === "accounting" && existing?.config?.linkedClientId) {
    for (const k of ["linkedFirmCompanyId", "linkedClientId", "linkedFirmName", "linkedAt"]) if (existing.config[k] != null) config[k] = existing.config[k];
  }
  let doc: Doc;
  if (existing) doc = await ctx.store.update("integrations", id, data);
  else {
    try {
      doc = await ctx.store.create("integrations", { ...data, createdBy: ctx.user.id }, id);
    } catch (e) {
      if (!isConflict(e)) throw e;
      doc = await ctx.store.update("integrations", id, data);
    }
  }
  await audit(ctx, { module: "admin", action: "integration.save", entityType: "integration", entityId: id, summary: `Integração ${cat.label} configurada (${prov.label}${input.branchId ? ", filial" : ", empresa"})`, before: existing ? { provider: existing.provider, environment: existing.environment, config: existing.config, secretRefs: existing.secretRefs } : null, after: { provider: input.provider, environment: input.environment, config, secretRefs: refs }, branchId: input.branchId });
  return doc;
}

/** Registra execução (teste, chamada, falha) com payload saneado. */
export async function logIntegration(store: Store, input: { companyId: string; branchId?: string | null; integrationId?: string | null; kind: string; action: string; status: "success" | "failure" | "info"; message: string; payload?: unknown; durationMs?: number }) {
  const { sanitize } = await import("@/lib/core/audit");
  await store.create("integration_logs", {
    companyId: input.companyId,
    branchId: input.branchId ?? null,
    integrationId: input.integrationId ?? null,
    kind: input.kind,
    action: input.action,
    status: input.status,
    message: input.message.slice(0, 4000),
    payload: input.payload ? sanitize(input.payload) : null,
    durationMs: input.durationMs ?? null,
    occurredAt: nowIso(),
  });
  if (input.integrationId) {
    await store.update("integrations", input.integrationId, { lastRunAt: nowIso(), lastRunStatus: input.status }).catch(() => undefined);
  }
}

export async function setIntegrationStatus(store: Store, id: string, status: string, message: string) {
  return store.update("integrations", id, { status, lastTestAt: nowIso(), lastTestMessage: message.slice(0, 1000) });
}

/** Segredos faltantes (nomes de variáveis sem valor no ambiente). */
export function missingSecrets(integration: Doc): string[] {
  // somente os segredos do provedor no catálogo atual (ex.: TEF via conector não usa credencial no servidor)
  const refs = effectiveSecretRefs(integration);
  return Object.entries(refs)
    .filter(([, envName]) => envName && !process.env[envName])
    .map(([k, envName]) => `${k} (${envName})`);
}

/** Situação das referências de credencial: nome da variável e se está definida no servidor (sem revelar valor). */
export function secretStatus(kind: IntegrationKind, provider: string | null | undefined, refs: Record<string, string> | null | undefined) {
  const prov = INTEGRATION_CATALOG[kind]?.providers.find((p) => p.id === provider);
  if (!prov) return [];
  return prov.secrets.map((s): { key: string; label: string; envName: string; defined: boolean; problem?: string } => {
    // registro salvo (refs presente): somente o vínculo gravado — "Remover vínculo" ou campo em branco = sem vínculo, como no
    // uso real (Pix/e-mail/fiscal não recorrem ao nome padrão); sem registro: o nome padrão do provedor (sugestão até salvar)
    const envName = (refs ? refs[s] : prov.defaultRefs?.[s]) || "";
    // nome não permitido: nunca consulta a variável (nem para dizer se está definida)
    const problem = envName ? providerSecretProblem(prov, s, envName) : null;
    if (problem) return { key: s, label: SECRET_LABEL[s] ?? s, envName, defined: false, problem };
    return { key: s, label: SECRET_LABEL[s] ?? s, envName, defined: Boolean(envName && process.env[envName]) };
  });
}

export async function listIntegrations(store: Store, companyId: string) {
  return listAll(store, "integrations", { filters: [["eq", "companyId", companyId]] });
}

// ───────────────────────────── Teste real por tipo

export interface TestOutcome {
  status: "operational" | "simulated" | "configured_untested" | "unavailable" | "error" | "not_configured";
  ok: boolean;
  message: string;
}

const CONNECTOR_CHECK_MAX_AGE_DAYS = 7;

/**
 * TEF via conector local: o conector roda no computador de cada caixa (ex.: http://127.0.0.1:9100), alcançável apenas
 * pelo navegador daquele computador. O estado vem das verificações registradas pelos navegadores dos terminais
 * (Administração → Terminais → Testar conector) — o servidor nunca faz requisições à URL cadastrada (sem SSRF).
 */
async function tefFromTerminalChecks(ctx: Ctx, branchId: string | null): Promise<TestOutcome> {
  const terminals = (await listAll(ctx.store, "terminals", { filters: [["eq", "companyId", ctx.companyId], ...(branchId ? [["eq", "branchId", branchId] as any] : [])] })).filter(
    (t) => t.status === "active" && t.tefProvider === "tef_connector",
  );
  if (!terminals.length) return { status: "configured_untested", ok: true, message: "Nenhum terminal ativo usa o conector TEF. Configure o terminal em Administração → Terminais (Pagamentos → TEF via conector local)." };
  const since = new Date(Date.now() - CONNECTOR_CHECK_MAX_AGE_DAYS * 86400000).toISOString();
  const ok: string[] = [];
  const failed: string[] = [];
  const unchecked: string[] = [];
  for (const t of terminals) {
    const last = (
      await ctx.store.list("audit_logs", {
        filters: [["eq", "companyId", ctx.companyId], ["eq", "entityType", "terminal"], ["eq", "entityId", t.id], ["eq", "action", "terminal.connector_check"], ["gte", "occurredAt", since]],
        orderBy: [{ field: "occurredAt", dir: "desc" }],
        limit: 1,
      })
    ).items[0];
    const verified = Boolean(last?.after?.verified) && last?.after?.origin === "browser";
    if (!verified) unchecked.push(t.name);
    else if (last.result === "failure") failed.push(t.name);
    else ok.push(t.name);
  }
  if (failed.length) return { status: "error", ok: false, message: `Conector com falha na última verificação pelo navegador: ${failed.join(", ")}.${unchecked.length ? ` Sem verificação recente: ${unchecked.join(", ")}.` : ""}` };
  if (unchecked.length) return { status: "configured_untested", ok: true, message: `Sem verificação recente (últimos ${CONNECTOR_CHECK_MAX_AGE_DAYS} dias) pelo navegador do caixa: ${unchecked.join(", ")}. Use Administração → Terminais → Testar conector em cada computador.${ok.length ? ` Verificados: ${ok.join(", ")}.` : ""}` };
  return { status: "operational", ok: true, message: `Conector verificado pelo navegador em ${ok.length} terminal(is): ${ok.join(", ")}.` };
}

/** Executa o teste real da integração e grava o estado medido + histórico. */
export async function testIntegration(ctx: Ctx, kind: IntegrationKind, branchId: string | null): Promise<TestOutcome> {
  requireAction(ctx, "admin.integrations");
  const t0 = Date.now();
  let out: TestOutcome;
  let integ: Doc | null = null;
  if (kind === "fiscal_nfe" || kind === "fiscal_nfse") {
    const { testFiscalConnection, getFiscalConfig } = await import("./fiscal/service");
    const cfg = await getFiscalConfig(ctx.store, ctx.companyId, branchId);
    if (!cfg) out = { status: "not_configured", ok: false, message: "Configuração fiscal não cadastrada para esta filial/empresa." };
    else {
      const r = await testFiscalConnection(ctx, cfg.branchId ?? null);
      out = { status: r.status as TestOutcome["status"], ok: r.ok, message: r.message };
    }
    integ = await mirrorFiscalIntegration(ctx, kind, branchId, out);
    await audit(ctx, { module: "admin", action: "integration.test", entityType: "integration", entityId: integ?.id ?? null, summary: `Teste ${INTEGRATION_CATALOG[kind].label}: ${STATUS_LABEL[out.status]} — ${out.message}`.slice(0, 480), result: out.ok ? "success" : "failure" });
    return out;
  }
  const raw = await findIntegration(ctx.store, ctx.companyId, branchId, kind);
  // provedor desligado: como se não houvesse integração (a tela pede outro provedor)
  if (!raw || retiredProvider(raw)) return { status: "not_configured", ok: false, message: "Integração não configurada." };
  const refProblem = integrationRefProblem(raw);
  integ = safeIntegration(raw);
  const missing = refProblem ? [] : missingSecrets(integ);
  try {
    // vínculo com variável não permitida: tratado como não configurado — o segredo nunca é lido nem enviado
    if (refProblem) out = { status: "not_configured", ok: false, message: `${refProblem} Salve a integração novamente com uma variável permitida.` };
    else if (missing.length) out = { status: "error", ok: false, message: `Credencial ausente no servidor: ${missing.join(", ")}. Defina a variável de ambiente e teste novamente.` };
    else if (kind === "pix") {
      const { pixProviderFrom } = await import("./payments/providers");
      const p = pixProviderFrom(integ);
      if (!p) out = { status: "error", ok: false, message: "Provedor Pix não pôde ser iniciado (credencial ausente)." };
      else {
        const r = await p.test();
        out = { status: r.ok ? (p.simulated ? "simulated" : "operational") : "error", ok: r.ok, message: r.message };
      }
    } else if (kind === "card_tef") {
      if (integ.provider === "tef_connector") {
        out = await tefFromTerminalChecks(ctx, branchId);
      } else out = { status: "configured_untested", ok: true, message: "Maquininha com registro manual de NSU: não há conexão remota a testar. Os pagamentos dependem da conferência do operador e da conciliação de recebíveis." };
    } else if (kind === "bank") {
      out =
        integ.provider === "file_import"
          ? { status: "configured_untested", ok: true, message: "Importação manual de arquivos (OFX/CSV/CNAB): não há conexão remota a testar. Use Financeiro → Conciliação para importar." }
          : { status: "unavailable", ok: false, message: "Conector de API bancária/Open Finance não implementado nesta versão — use a importação de arquivos." };
    } else if (kind === "accounting_dominio") {
      const { dominioConfigOf, dominioMissingAccounts } = await import("./accounting/dominio");
      const missing = dominioMissingAccounts(dominioConfigOf(integ.config));
      out = missing.length
        ? { status: "error", ok: false, message: `Layout da Domínio sem as contas: ${missing.join(", ")}. Preencha e salve; lançamentos sem conta saem com o campo vazio e a Domínio recusa a linha.` }
        : { status: "configured_untested", ok: true, message: "Layout configurado. Sem conexão remota: gere o arquivo em Financeiro › Exportação Domínio e importe-o na Domínio (Utilitários › Importação de lançamentos); confira o layout com o escritório na primeira importação." };
    } else if (kind === "email" || kind === "accounting") {
      const to = ctx.user.email;
      if (!to) out = { status: "error", ok: false, message: "Usuário logado sem e-mail para receber o teste." };
      else if (kind === "accounting" && !integ.config?.accountantEmail && integ.config?.linkedFirmName) out = { status: "operational", ok: true, message: `Vinculada ao escritório ${integ.config.linkedFirmName}: os pacotes entram na caixa de entrada dele (sem e-mail).` };
      else if (kind === "accounting" && !integ.config?.accountantEmail) out = { status: "error", ok: false, message: "Informe o e-mail da contabilidade ou aceite o código de vínculo do escritório." };
      else {
        const { sendEmail } = await import("@/lib/core/email");
        const r = await sendEmail(ctx.companyId, { to, subject: `Teste de integração — ${INTEGRATION_CATALOG[kind].label}`, html: `<p>Mensagem de teste enviada pela Central de integrações em ${new Date().toLocaleString("pt-BR")} por ${ctx.user.name}.</p>${kind === "accounting" ? `<p>Destino configurado para os pacotes: ${integ.config?.accountantEmail}</p>` : ""}` });
        out = r.delivered ? { status: "operational", ok: true, message: `Mensagem de teste entregue ao canal ${r.channel} para ${to}.` } : { status: r.channel === "not_configured" ? "error" : "error", ok: false, message: `Envio de teste falhou (${r.channel}): ${r.message ?? "sem detalhes"}` };
      }
    } else if (STORE_INTEGRATION_KINDS.includes(kind)) {
      const { testStoreIntegration } = await import("./ecommerce/providers");
      out = await testStoreIntegration(ctx, kind, integ);
    } else out = { status: "configured_untested", ok: true, message: "Sem teste disponível para este tipo." };
  } catch (e: any) {
    out = { status: "error", ok: false, message: `Falha no teste: ${e.message}` };
  }
  await setIntegrationStatus(ctx.store, integ.id, out.status, out.message);
  await logIntegration(ctx.store, { companyId: ctx.companyId, branchId: integ.branchId, integrationId: integ.id, kind, action: "test", status: out.ok && out.status !== "configured_untested" ? "success" : out.status === "configured_untested" ? "info" : "failure", message: out.message, durationMs: Date.now() - t0 });
  await audit(ctx, { module: "admin", action: "integration.test", entityType: "integration", entityId: integ.id, summary: `Teste ${INTEGRATION_CATALOG[kind].label}: ${STATUS_LABEL[out.status]} — ${out.message}`.slice(0, 480), result: out.ok ? "success" : "failure" });
  return out;
}

/** Mantém o registro de integração fiscal alinhado à configuração fiscal (fiscal_configs é a fonte). */
async function mirrorFiscalIntegration(ctx: Ctx, kind: "fiscal_nfe" | "fiscal_nfse", branchId: string | null, out: TestOutcome) {
  const { getFiscalConfig } = await import("./fiscal/service");
  const cfg = await getFiscalConfig(ctx.store, ctx.companyId, branchId);
  if (!cfg) return null;
  const sk = scopeKey(ctx.companyId, cfg.branchId ?? null, kind);
  const id = detId("integration", sk);
  const prev = await ctx.store.get("integrations", detId("integration", sk));
  const data = { companyId: ctx.companyId, branchId: cfg.branchId ?? null, scopeKey: sk, kind, provider: cfg.provider, environment: cfg.environment, config: { nfseStandard: cfg.nfseStandard ?? null, fiscalConfigId: cfg.id, connectionName: prev?.config?.connectionName ?? null }, secretRefs: cfg.provider === "focusnfe" && cfg.tokenRef !== "" ? { token: cfg.tokenRef || "FOCUSNFE_TOKEN" } : {}, enabled: prev?.enabled ?? true, status: out.status, lastTestAt: nowIso(), lastTestMessage: out.message.slice(0, 1000) };
  if (await ctx.store.get("integrations", id)) await ctx.store.update("integrations", id, data);
  else await ctx.store.create("integrations", { ...data, createdBy: ctx.user.id }, id).catch((e) => (isConflict(e) ? ctx.store.update("integrations", id, data) : Promise.reject(e)));
  await logIntegration(ctx.store, { companyId: ctx.companyId, branchId: cfg.branchId ?? null, integrationId: id, kind, action: "test", status: out.ok ? "success" : "failure", message: out.message });
  return ctx.store.get("integrations", id);
}

/** Visão 10 — configuração da integração fiscal (gravada em fiscal_configs da filial/empresa). */
export async function saveFiscalIntegration(ctx: Ctx, branchId: string | null, input: { kind: "fiscal_nfe" | "fiscal_nfse"; provider: string; environment: string; tokenRef: string; nfseStandard?: string | null; cscId?: string | null; cscTokenRef?: string | null; enabled?: boolean; connectionName?: string | null }) {
  requireAction(ctx, "admin.integrations");
  assert(["focusnfe", "simulated"].includes(input.provider) || (input.kind === "fiscal_nfe" && input.provider === "sefaz") || (input.kind === "fiscal_nfse" && input.provider === "nfse_nacional"), "Provedor fiscal não suportado.");
  assert(["homologacao", "producao"].includes(input.environment), "Ambiente inválido.");
  // o token é enviado à Focus NFe: só variáveis da Focus/NF-e (nunca segredos do sistema) — validado também com simulação,
  // pois o nome fica gravado e passa a valer ao trocar o provedor
  if (input.provider === "focusnfe" || (input.tokenRef ?? "") !== "") {
    const p = input.tokenRef === "" ? null : fiscalTokenRefProblem(input.tokenRef);
    assert(!p, p ?? "", "secret_ref");
  }
  if (input.connectionName !== undefined) assert(input.connectionName?.trim(), "Informe o nome da conexão.");
  if (input.cscTokenRef) {
    const p = cscRefProblem(input.cscTokenRef);
    assert(!p, p ?? "", "secret_ref");
  }
  const { saveFiscalConfig, getFiscalConfig } = await import("./fiscal/service");
  const cur = await getFiscalConfig(ctx.store, ctx.companyId, branchId);
  const patch: Record<string, any> = { provider: input.provider, environment: input.environment, tokenRef: input.tokenRef === "" ? "" : input.tokenRef || "FOCUSNFE_TOKEN" };
  // multiempresa: o token fiscal e o CSC têm dono (a mesma regra das demais credenciais)
  if (input.provider === "focusnfe") await assertSecretRefsOwned(ctx, [patch.tokenRef, input.cscTokenRef ?? ""]);
  if (input.enabled !== undefined) {
    if (input.kind === "fiscal_nfe") Object.assign(patch, { nfeEnabled: input.enabled, nfceEnabled: input.enabled });
    else patch.nfseEnabled = input.enabled;
  }
  if (input.kind === "fiscal_nfse" && input.nfseStandard) patch.nfseStandard = input.nfseStandard;
  if (input.kind === "fiscal_nfe") {
    if (input.cscId !== undefined) patch.cscId = input.cscId || null;
    if (input.cscTokenRef !== undefined) patch.cscTokenRef = input.cscTokenRef || null;
  }
  void cur; // configuração nova da filial herda as opções da empresa (saveFiscalConfig)
  const doc = await saveFiscalConfig(ctx, branchId, patch);
  const out: TestOutcome = { status: "configured_untested", ok: false, message: "Configuração salva — execute o teste para medir a conexão." };
  const sk = scopeKey(ctx.companyId, branchId, input.kind);
  const id = detId("integration", sk);
  const prevInteg = await ctx.store.get("integrations", detId("integration", scopeKey(ctx.companyId, branchId, input.kind)));
  const data = { companyId: ctx.companyId, branchId, scopeKey: sk, kind: input.kind, provider: input.provider, environment: input.environment, config: { nfseStandard: doc.nfseStandard ?? null, fiscalConfigId: doc.id, connectionName: input.connectionName?.trim() || prevInteg?.config?.connectionName || null }, secretRefs: input.provider === "focusnfe" && patch.tokenRef ? { token: patch.tokenRef } : {}, enabled: input.enabled ?? true, status: out.status, lastTestMessage: out.message };
  if (await ctx.store.get("integrations", id)) await ctx.store.update("integrations", id, data);
  else await ctx.store.create("integrations", { ...data, createdBy: ctx.user.id }, id).catch((e) => (isConflict(e) ? ctx.store.update("integrations", id, data) : Promise.reject(e)));
  await audit(ctx, { module: "admin", action: "integration.save", entityType: "integration", entityId: id, summary: `Integração ${INTEGRATION_CATALOG[input.kind].label} configurada (${input.provider}, ${input.environment})`, after: patch, branchId });
  return doc;
}

// ───────────────────────────── Pendências (tarefas) e histórico

const JOB_PREFIX: Record<IntegrationKind, string[]> = {
  pix: ["pix.", "payment.", "payments."],
  card_tef: ["card.", "tef."],
  fiscal_nfe: ["fiscal.transmit", "fiscal.query", "fiscal.cancel"],
  fiscal_nfse: ["fiscal.transmit", "fiscal.query", "fiscal.cancel"],
  bank: ["bank."],
  accounting: ["fiscal.accounting"],
  accounting_dominio: ["accounting.dominio"],
  email: ["email.", "mail.", "notify.email"],
  store_gateway: ["ecommerce.payment"],
  store_bank: ["ecommerce.bank"],
  store_logistics: ["ecommerce.shipping"],
  store_domains: ["ecommerce.domain"],
};

/** Tarefas com problema (retentativa/falha definitiva) ligadas ao tipo de integração. */
export async function integrationJobs(ctx: Ctx, kind: IntegrationKind, statuses = ["retry", "dead", "pending", "running"]) {
  const jobs = await listAll(ctx.store, "jobs", { filters: [["eq", "companyId", ctx.companyId], ["eq", "status", statuses]], orderBy: [{ field: "runAt", dir: "desc" }] }, 500);
  const prefixes = JOB_PREFIX[kind] ?? [];
  let out = jobs.filter((j) => prefixes.some((p) => j.type.startsWith(p)));
  if (kind === "fiscal_nfe" || kind === "fiscal_nfse") {
    const res: Doc[] = [];
    for (const j of out) {
      const d = j.payload?.documentId ? await ctx.store.get("fiscal_documents", j.payload.documentId) : null;
      const isNfse = d?.model === "nfse";
      if ((kind === "fiscal_nfse") === isNfse) res.push({ ...j, document: d ? { id: d.id, model: d.model, number: d.number, ref: d.ref, status: d.status } : null } as Doc);
    }
    out = res;
  }
  return out;
}

export async function requeueJob(ctx: Ctx, jobId: string) {
  requireAction(ctx, "admin.integrations");
  const job = await ctx.store.getOrThrow("jobs", jobId);
  assert(job.companyId === ctx.companyId, "Tarefa de outra empresa.");
  const { requeue, isStale } = await import("@/lib/core/jobs");
  assert(["retry", "dead", "pending"].includes(job.status) || isStale(job), "Somente tarefas pendentes, em retentativa, com falha ou travadas podem ser reprocessadas.");
  await requeue(ctx.store, jobId);
  await audit(ctx, { module: "admin", action: "job.requeue", entityType: "job", entityId: jobId, summary: `Tarefa ${job.type} reenfileirada manualmente (antes: ${job.status}, ${job.attempts ?? 0} tentativa(s))` });
  const { runDueJobs } = await import("./jobs-registry");
  return runDueJobs(ctx.store, { jobIds: [jobId], limit: 1 });
}

/** "Executar tarefas pendentes agora": antecipa retentativas e roda as tarefas vencidas da empresa. */
export async function runCompanyJobs(ctx: Ctx, opts: { includeRetry?: boolean } = {}) {
  requireAction(ctx, "admin.integrations");
  const now = nowIso();
  const due = await listAll(ctx.store, "jobs", { filters: [["eq", "companyId", ctx.companyId], ["eq", "status", ["pending", "retry"]]] }, 200);
  const ids: string[] = [];
  for (const j of due) {
    if (j.runAt > now) {
      if (!opts.includeRetry) continue;
      await ctx.store.update("jobs", j.id, { runAt: now });
    }
    ids.push(j.id);
  }
  if (!ids.length) return { ran: 0, results: [] as Array<{ id: string; type: string; status: string; error?: string }> };
  const { runDueJobs } = await import("./jobs-registry");
  const results = await runDueJobs(ctx.store, { jobIds: ids.slice(0, 50), limit: 50 });
  await audit(ctx, { module: "admin", action: "jobs.run", entityType: "job", entityId: null, summary: `Execução manual de tarefas: ${results.length} executada(s) — ${results.filter((r) => r.status === "done").length} concluída(s), ${results.filter((r) => r.status !== "done").length} com falha/retentativa` });
  return { ran: results.length, results };
}

export async function integrationLogs(ctx: Ctx, kind: IntegrationKind, limit = 100) {
  const kinds = kind === "fiscal_nfe" ? ["fiscal_nfe"] : [kind];
  return (await listAll(ctx.store, "integration_logs", { filters: [["eq", "companyId", ctx.companyId], ["eq", "kind", kinds]], orderBy: [{ field: "occurredAt", dir: "desc" }] }, limit)).slice(0, limit);
}

/** Uso real recente (consumidor): execuções por ação nos últimos 30 dias. */
export async function usageSummary(ctx: Ctx, kind: IntegrationKind) {
  const since = new Date(Date.now() - 30 * 86400000).toISOString();
  const logs = await listAll(ctx.store, "integration_logs", { filters: [["eq", "companyId", ctx.companyId], ["eq", "kind", kind], ["gte", "occurredAt", since]] }, 5000);
  const by = new Map<string, { action: string; success: number; failure: number; info: number; last: string }>();
  for (const l of logs) {
    const r = by.get(l.action) ?? { action: l.action, success: 0, failure: 0, info: 0, last: "" };
    r[l.status as "success" | "failure" | "info"] = (r[l.status as "success"] ?? 0) + 1;
    if (l.occurredAt > r.last) r.last = l.occurredAt;
    by.set(l.action, r);
  }
  return [...by.values()].sort((a, b) => b.last.localeCompare(a.last));
}

/** Diagnóstico acionável a partir do estado medido e da mensagem do último teste. */
export function diagnose(status: string, message: string | null | undefined, secrets: Array<{ envName: string; defined: boolean; label: string; problem?: string }>): string {
  const blocked = secrets.find((s) => s.problem);
  if (blocked) return `Vínculo de credencial não permitido — ${blocked.problem} Informe outra variável e salve; a integração não opera até lá.`;
  const missing = secrets.filter((s) => !s.defined);
  if (status === "not_configured") return "Escolha o provedor, informe os nomes das variáveis de credencial e salve; depois execute o teste.";
  const unlinked = secrets.filter((s) => !s.envName);
  if (unlinked.length) return `Credencial sem vínculo (${unlinked.map((u) => u.label).join(", ")}): informe o nome da variável de ambiente na configuração e salve; a integração não opera até lá.`;
  if (missing.length) return `Defina no servidor (ex.: Vercel → Settings → Environment Variables, ou .env.local) a(s) variável(is) ${missing.map((m) => m.envName || m.label).join(", ")} e teste novamente. O valor nunca é gravado no banco.`;
  const m = message ?? "";
  if (/HTTP 401|HTTP 403|recus/i.test(m)) return "O provedor recusou a credencial: gere um novo token no painel do provedor, atualize a variável de ambiente e reinicie/reimplante o servidor.";
  if (/inacess|ENOTFOUND|ECONNREFUSED|timeout|abort|fetch failed/i.test(m)) return "Sem acesso de rede ao provedor/conector: verifique URL, firewall/proxy e disponibilidade do serviço.";
  if (status === "configured_untested") return "Configuração salva, mas sem medição: clique em “Testar conexão”. Configuração preenchida não equivale a conexão operacional.";
  if (status === "unavailable") return "Serviço indisponível ou não suportado nesta versão — use a alternativa indicada.";
  if (status === "error") return "Corrija a causa indicada na mensagem e teste novamente; tarefas com falha podem ser reprocessadas abaixo.";
  if (status === "simulated") return "Provedor de SIMULAÇÃO: funciona para demonstração/treinamento, sem validade fiscal/financeira. Para operar, configure o provedor real.";
  return "Integração respondeu ao último teste.";
}
