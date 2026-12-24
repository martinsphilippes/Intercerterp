/** Módulos, operações e perfis padrão (Tela 36 — Usuários e permissões). */

export const MODULES = [
  { key: "dashboard", label: "Painel" },
  { key: "pdv", label: "PDV / Frente de caixa" },
  { key: "sales", label: "Vendas" },
  { key: "cash", label: "Caixa" },
  { key: "products", label: "Produtos" },
  { key: "stock", label: "Estoque" },
  { key: "customers", label: "Clientes" },
  { key: "suppliers", label: "Fornecedores" },
  { key: "finance", label: "Financeiro" },
  { key: "purchases", label: "Compras" },
  { key: "fiscal", label: "Fiscal" },
  { key: "reports", label: "Relatórios" },
  { key: "admin", label: "Administração" },
  { key: "support", label: "Ajuda e suporte" },
  { key: "accounting", label: "Gestão contábil (carteira de clientes)" },
] as const;

/** Módulos exclusivos de empresas do tipo escritório contábil (ocultos nas empresas operacionais). */
export const ACCOUNTING_MODULES: ModuleKey[] = ["accounting"];
/** Módulos sem sentido num escritório contábil (ocultos; o escritório usa financeiro, fiscal de serviços e administração). */
export const RETAIL_ONLY_MODULES: ModuleKey[] = ["pdv", "sales", "cash", "products", "stock", "customers", "suppliers", "purchases", "reports"];

export type ModuleKey = (typeof MODULES)[number]["key"];
export type Crud = "view" | "create" | "edit" | "delete";
export type PermissionMatrix = Partial<Record<ModuleKey, Partial<Record<Crud, boolean>>>>;

export const SPECIAL_ACTIONS = [
  { key: "sale.cancel", label: "Cancelar venda" },
  { key: "sale.return", label: "Registrar devolução/troca" },
  { key: "sale.discount_over_limit", label: "Aprovar desconto acima do limite" },
  { key: "sale.no_note", label: "Vender sem emitir a NFC-e (desmarcar “Emitir NFC-e”) — no caixa ou autorizando com login e senha" },
  { key: "sale.overdue_override", label: "Liberar venda para cliente inadimplente" },
  { key: "sales.commissions", label: "Vendedores e comissões (percentuais, apuração, fechamento e reabertura)" },
  { key: "sales_doc.quote", label: "Criar e editar orçamentos de venda" },
  { key: "sales_doc.order", label: "Criar pedidos de venda e converter orçamentos em pedido" },
  { key: "sales_doc.cancel", label: "Cancelar pedidos de venda (libera a reserva de estoque)" },
  { key: "cash.reopen", label: "Reabrir caixa" },
  { key: "cash.withdrawal", label: "Registrar sangria/suprimento" },
  { key: "pdv.receive_installments", label: "Receber parcelas do crediário no PDV" },
  { key: "pdv.reverse_receipt", label: "Estornar recebimento de parcelas no PDV" },
  { key: "stock.adjust", label: "Ajustar estoque" },
  { key: "stock.inventory_close", label: "Concluir inventário" },
  { key: "stock.warehouses", label: "Cadastrar, editar e desativar depósitos" },
  { key: "finance.settle", label: "Baixar títulos" },
  { key: "finance.reverse", label: "Estornar baixas" },
  { key: "finance.reconcile", label: "Conciliar extratos" },
  { key: "finance.approve_payable", label: "Autorizar contas a pagar" },
  { key: "finance.close_period", label: "Fechar e reabrir período financeiro" },
  { key: "finance.recurring", label: "Cobranças recorrentes (criar, encerrar e gerar o mês)" },
  { key: "finance.loans", label: "Registrar empréstimos e financiamentos" },
  { key: "finance.budget", label: "Orçamento financeiro e resultado por centro de custo" },
  { key: "finance.treasury", label: "Tesouraria (posição de caixa)" },
  { key: "finance.allocation", label: "Ratear títulos entre centros de custo" },
  { key: "purchase.approve", label: "Aprovar compras" },
  { key: "purchase.receive", label: "Receber mercadorias" },
  { key: "purchase.receive_pending_invoice", label: "Lançar entrada com nota a confirmar" },
  { key: "purchase.confirm_invoice", label: "Confirmar com a nota e aprovar divergências" },
  { key: "purchase.pricing", label: "Precificar após a entrada de mercadorias" },
  { key: "products.bulk_edit", label: "Alterar produtos e preços em massa" },
  { key: "fiscal.issue", label: "Emitir documentos fiscais" },
  { key: "fiscal.cancel", label: "Cancelar documento fiscal" },
  { key: "fiscal.configure", label: "Configurar fiscal e certificados" },
  { key: "fiscal.files", label: "Gerar arquivos fiscais (SPED, EFD e Sintegra)" },
  { key: "data.export", label: "Exportar dados" },
  { key: "admin.users", label: "Gerenciar usuários e perfis" },
  { key: "admin.integrations", label: "Configurar integrações" },
  { key: "admin.backup", label: "Backup e restauração" },
  { key: "support.manage", label: "Atender chamados" },
  { key: "customer.credit_limit", label: "Conceder/alterar limite de crédito (crediário)" },
  { key: "accounting.all_clients", label: "Ver toda a carteira de clientes (não só os seus)" },
  { key: "accounting.link", label: "Vincular/desvincular empresas do ERP a clientes" },
  { key: "accounting.manage_team", label: "Gerir departamentos e responsáveis da carteira" },
  { key: "accounting.certificates", label: "Solicitar, cobrar e baixar certificados digitais dos clientes" },
  { key: "certification.operate", label: "Operar a certificação digital (equipe de certificação Intercert)" },
  // rede de certificação (§43): hierarquia comercial Master → Regional → Revenda → Contador e preço em cascata
  { key: "network.manage", label: "Gerir toda a rede de certificação (plataforma Intercert: criar, mover, suspender e encerrar parceiros)" },
  { key: "network.children", label: "Cadastrar parceiros abaixo do próprio nó da rede de certificação" },
  { key: "network.prices", label: "Definir os preços (custo, mínimo e padrão) dos parceiros abaixo na rede" },
  // rede de certificação — etapa 2 (§45): venda com o preço da rede, vouchers, cupons e renovações
  { key: "network.sell", label: "Vender certificados pela rede (nova venda, clientes de certificado, cobrança e entrega)" },
  { key: "network.sales_all", label: "Ver todas as vendas, clientes e renovações do próprio nó (não só as próprias)" },
  { key: "network.vouchers", label: "Criar, vender e atribuir pacotes de vouchers da rede" },
  { key: "network.coupons", label: "Criar e gerir cupons de desconto do próprio nó e dos parceiros abaixo" },
  { key: "network.renewals", label: "Acompanhar renovações e registrar contatos com os clientes" },
  // rede de certificação — etapa 3 (§46): financeiro em camadas
  { key: "network.billing", label: "Financeiro com os parceiros abaixo: definir a modalidade (pré/pós-pago, comissão), recarregar créditos, ajustar a carteira e fechar períodos" },
  { key: "network.finance_view", label: "Ver o financeiro da rede: modalidade, carteira, fechamentos e resultado por camada do nó e dos parceiros abaixo" },
  // ── ajustes das telas 01–48 (§44): autorização no PDV e limite de devolução
  { key: "pdv.remove_item", label: "Remover item já registrado no atendimento do PDV (sem autorização do supervisor)" },
  { key: "pdv.cancel_cart", label: "Cancelar atendimento do PDV com itens (sem autorização do supervisor)" },
  { key: "sale.return_over_limit", label: "Registrar devolução acima do valor máximo sem autorização do gerente" },
  // comércio digital (Telas 49–64, §49): loja própria da empresa
  { key: "ecommerce.manage", label: "Configurar a loja virtual (modelo, identidade, domínio, publicação, canais, pagamentos e frete)" },
  { key: "ecommerce.catalog", label: "Editar o catálogo digital (produtos na vitrine, fotos, descrições e preço on-line)" },
  { key: "ecommerce.orders", label: "Atender pedidos on-line (nota fiscal, separação, expedição, retirada e entrega)" },
  { key: "ecommerce.cancel", label: "Cancelar pedidos on-line e registrar devoluções e arrependimentos" },
  { key: "ecommerce.marketing", label: "Cupons da loja e recuperação de carrinhos" },
  { key: "ecommerce.finance", label: "Banco Intercert: conciliar recebimentos da loja e preparar repasses" },
  // consulta de preços (46.11): terminais de consulta da loja, sem login de funcionário
  { key: "pricecheck.manage", label: "Terminais de consulta de preços: gerar código de pareamento, renomear, revogar e configurar a tela" },
  // PDV sem internet (07.18): vender sem internet e sincronizar depois
  { key: "pdv.offline", label: "PDV sem internet: baixar o pacote do caixa, vender sem internet e sincronizar" },
  { key: "pdv.offline_manage", label: "PDV sem internet: ligar na filial e resolver as pendências de sincronização" },
  // etapa 7, grupo 2: atendimento de balcão (14.04) e políticas comerciais (06.23)
  { key: "pdv.counter", label: "Balcão: registrar pré-venda sem caixa aberto (o cliente paga no caixa)" },
  { key: "sales.policies", label: "Políticas comerciais: cadastrar e vincular aos clientes (desconto máximo, formas de pagamento e pedido mínimo)" },
  // etapa 7, grupo 3: contatos (01.17), carteira (06.22), consentimentos (24.22), transportadoras (01.10), vencimento (19.15) e régua (38.01)
  { key: "contacts.manage", label: "Contatos: incluir, alterar e remover contatos de clientes e fornecedores na tela de contatos" },
  { key: "customers.wallet", label: "Carteira de clientes: transferir clientes entre vendedores" },
  { key: "customers.consent", label: "Consentimentos: registrar aceite ou recusa de mensagens do cliente (LGPD)" },
  { key: "carriers.manage", label: "Transportadoras: marcar fornecedor como transportadora, RNTRC e veículos" },
  { key: "finance.due_change", label: "Contas a receber: prorrogar o vencimento de todas as parcelas do título e avisar o cliente" },
  { key: "finance.collection_rule", label: "Régua de cobrança: configurar, ligar e desligar os lembretes automáticos" },
  // etapa 7, grupo 4 (fiscal): complementar/ajuste (04.15/04.16), remessas (04.08), DF-e e manifestação (03.03/03.04) e contingência (04.13)
  { key: "fiscal.derived_nfe", label: "NF-e complementar e de ajuste: criar o rascunho a partir da NF-e autorizada" },
  { key: "fiscal.shipments", label: "Remessas: ver as remessas e registrar ou desfazer o retorno" },
  { key: "fiscal.dfe", label: "Notas recebidas: consultar no provedor e abrir o recebimento pela chave" },
  { key: "fiscal.dfe_manifest", label: "Notas recebidas: manifestar (ciência, confirmação, desconhecimento, operação não realizada)" },
  { key: "fiscal.dfe_configure", label: "Notas recebidas: configurar a consulta (caminho, ambiente e busca automática diária)" },
  { key: "fiscal.contingency_monitor", label: "Monitor de contingência da NFC-e: ver as notas pendentes por contingência" },
  // composição (Etapa 7, grupo 5)
  { key: "products.combo_fiscal", label: "Combos: escolher como o kit sai na nota fiscal (componentes ou NCM próprio)" },
  { key: "products.tech_sheet", label: "Ficha técnica: rendimento, tempo e modo de preparo e perda por componente" },
  { key: "products.structure", label: "Composição multinível: ver a estrutura explodida e a necessidade de insumos" },
  { key: "products.cost_simulation", label: "Simulação de custos da composição (não grava)" },
  { key: "products.variable_composition", label: "Composição por variação: trocar a quantidade ou tirar um componente numa variação" },
  // Pix integrado (Etapa 7, grupo 6)
  { key: "pix.configure", label: "Pix integrado: gravar a credencial da loja (cifrada) e o endereço dos avisos" },
  { key: "pix.manual_confirm", label: "Pix: dar Pix como pago sem a confirmação do provedor (gerente) — no caixa ou autorizando com login e senha" },
  { key: "pix.charge", label: "Cobrança Pix de títulos: criar, consultar e cancelar" },
  { key: "pix.reconcile", label: "Conciliação Pix: ver e consultar as pendentes no provedor" }, /* app do gestor no celular (Etapa 7, grupo 7 — 37.05): */ { key: "mobile.use", label: "App do gestor no celular: painel, aprovações e avisos (dentro do app valem as permissões de sempre; aprovar pede a senha ou o PIN de novo)" }, { key: "mobile.devices", label: "Celulares: ver os aparelhos de todos e desconectar um celular perdido (encerra a sessão do aparelho)" },
  // fechamento consolidado do caixa (07.19): todas as sessões do dia/período por filial e forma de pagamento
  { key: "cash.consolidated", label: "Caixa: ver, registrar e revogar o fechamento consolidado do dia/período (todos os caixas por filial e forma de pagamento)" },
  // análises de estoque (10.18/10.25/10.26/10.30) e endereçamento (10.19)
  { key: "stock.analysis", label: "Estoque: ver giro, disponibilidade futura, rastreio de lote e contagem cíclica (e ajustar a regra da contagem)" },
  { key: "stock.locations", label: "Estoque: definir o endereço de armazenagem (rua-módulo-nível-posição) dos itens nos depósitos" },
  // transporte (40.01/40.02) e MDF-e (04.05/04.23)
  { key: "transport.manage", label: "Transporte: cadastrar, alterar e desativar veículos e motoristas" },
  { key: "mdfe.issue", label: "MDF-e: montar, emitir, encerrar e incluir motorista" },
  { key: "mdfe.cancel", label: "MDF-e: cancelar manifesto autorizado (até 24 h)" },
  { key: "mdfe.configure", label: "MDF-e: escolher Simulação ou SEFAZ direto e a série na filial" },
  { key: "cte.issue", label: "CT-e: montar, emitir e consultar conhecimento de transporte" },
  { key: "cte.cancel", label: "CT-e: cancelar conhecimento autorizado (até 7 dias)" },
  { key: "cte.configure", label: "CT-e: configurar emissão, série, RNTRC e tributação padrão na filial" },
  { key: "ciot.issue", label: "CIOT: montar, declarar, retificar, encerrar e consultar operação de transporte na ANTT" },
  { key: "ciot.cancel", label: "CIOT: cancelar operação declarada (até 24 h depois do início da viagem)" },
  { key: "ciot.configure", label: "CIOT: escolher Simulação ou ANTT direto na filial" },
  // fase 7: o que falta para o teste real (homologação) das entregas novas — só leitura
  { key: "homologacao.view", label: "Teste real: ver o que falta para homologar as entregas novas" },
  // fase 7: modo piloto — só o administrador da plataforma liga unidades ainda não vendáveis numa empresa (homologação)
  { key: "homologacao.pilot", label: "Modo piloto: ligar unidades ainda não vendáveis numa empresa só para o teste real (plataforma)" },
  { key: "platform.permission_audit", label: "Conferência de permissões sem equivalência, em todas as empresas (plataforma, só leitura)" },
  // etapa 9: liberação da produção fiscal no SEFAZ direto, por filial e por modelo — só o administrador da plataforma
  { key: "fiscal.production_release", label: "Liberação da produção fiscal (SEFAZ direto): liberar e revogar por filial e modelo (plataforma)" },
  // reforma tributária (§88): alíquotas do IBS e da CBS por data, iguais para todas as empresas, e o aviso às empresas
  { key: "fiscal.reform_rates", label: "Reforma tributária: corrigir as alíquotas do IBS e da CBS por data e ligar o aviso às empresas (plataforma)" },
  // prova temporária da maquininha (§90): cobrança real pequena para conferir o que volta do Mercado Pago; sai depois da prova
  { key: "platform.point_proof", label: "Prova da maquininha: enviar cobrança pequena e conferir o que o Mercado Pago devolve (plataforma, temporária)" },
  // Food, fase 1: montar o cardápio (inclui preço) e pausar item (a cozinha pausa sem ver nem mudar preço)
  { key: "food.menu", label: "Montar cardápio: itens, tamanhos, preços, grupos de escolha, horários e filiais que vendem" },
  { key: "food.pause", label: "Pausar item: tirar e voltar item ou adicional do cardápio na filial (sem acesso a preço)" },
] as const;

export type SpecialAction = (typeof SPECIAL_ACTIONS)[number]["key"];

/**
 * Operações DA PLATAFORMA (Intercert): alcançam dados de outras empresas (toda a rede, fila de certificação de todos os
 * escritórios). Só valem para usuários da empresa da plataforma (`companies.isPlatform`) — num perfil de qualquer outra
 * empresa elas não podem ser concedidas e, se já estiverem gravadas, não têm efeito (docs/multiempresa/arquitetura.md §4).
 */
export const PLATFORM_ACTIONS: SpecialAction[] = ["network.manage", "certification.operate", "homologacao.pilot", "platform.permission_audit", "fiscal.production_release", "fiscal.reform_rates", "platform.point_proof"];

/**
 * Operações de LIBERAÇÃO MANUAL (§93): ninguém as recebe sozinho, nem o administrador da empresa nova. Quem administra
 * usuários na empresa pode liberá-las (e retirá-las) nos perfis dela mesmo sem tê-las; cada pessoa fica no histórico.
 */
export const MANUAL_RELEASE_ACTIONS: SpecialAction[] = ["sale.no_note"];

const all = (): Record<Crud, boolean> => ({ view: true, create: true, edit: true, delete: true });
const ro = (): Record<Crud, boolean> => ({ view: true, create: false, edit: false, delete: false });
const rw = (): Record<Crud, boolean> => ({ view: true, create: true, edit: true, delete: false });

export interface RoleTemplate {
  key: string;
  name: string;
  description: string;
  permissions: PermissionMatrix;
  actions: SpecialAction[];
  discountLimitBps: number;
}

const RETAIL_MODULES = MODULES.filter((m) => !ACCOUNTING_MODULES.includes(m.key));
// perfis de loja: sem as operações do escritório, da equipe de certificação e da rede de certificação (só administradores da plataforma ou perfil dedicado)
const RETAIL_ACTIONS = SPECIAL_ACTIONS.filter((a) => !a.key.startsWith("accounting.") && !a.key.startsWith("certification.") && !a.key.startsWith("network.") && a.key !== "homologacao.pilot" && a.key !== "platform.permission_audit" && a.key !== "fiscal.production_release" && a.key !== "fiscal.reform_rates" && a.key !== "platform.point_proof");
const FIRM_MODULES = MODULES.filter((m) => !RETAIL_ONLY_MODULES.includes(m.key));

/** Perfis padrão das EMPRESAS OPERACIONAIS (varejo). */
export const DEFAULT_ROLES: RoleTemplate[] = [
  {
    key: "admin",
    name: "Administrador",
    description: "Acesso integral a todos os módulos e configurações.",
    permissions: Object.fromEntries(RETAIL_MODULES.map((m) => [m.key, all()])),
    actions: RETAIL_ACTIONS.map((a) => a.key),
    discountLimitBps: 10000,
  },
  {
    key: "manager",
    name: "Gerente",
    description: "Gestão da loja: vendas, caixa, estoque, compras e relatórios.",
    permissions: {
      dashboard: all(), pdv: all(), sales: all(), cash: all(), products: all(), stock: all(), customers: all(),
      suppliers: all(), finance: rw(), purchases: all(), fiscal: rw(), reports: all(), admin: ro(), support: rw(),
    },
    actions: ["sale.cancel", "sale.return", "sale.discount_over_limit", "sale.no_note", "cash.reopen", "cash.withdrawal", "cash.consolidated", "stock.analysis", "stock.locations", "pdv.receive_installments", "pdv.reverse_receipt", "stock.adjust", "stock.inventory_close", "stock.warehouses", "finance.settle", "purchase.approve", "purchase.receive", "purchase.receive_pending_invoice", "purchase.confirm_invoice", "purchase.pricing", "products.bulk_edit", "fiscal.issue", "data.export", "customer.credit_limit", "sale.overdue_override", "sales.commissions", "sales_doc.quote", "sales_doc.order", "sales_doc.cancel",
      // §44: remover item, cancelar atendimento e devolução acima do limite sem autorização
      "pdv.remove_item", "pdv.cancel_cart", "sale.return_over_limit",
      // §49: comércio digital
      "ecommerce.manage", "ecommerce.catalog", "ecommerce.orders", "ecommerce.cancel", "ecommerce.marketing", "ecommerce.finance"],
    discountLimitBps: 2000,
  },
  {
    key: "cashier",
    name: "Caixa",
    description: "Operação do PDV, abertura e fechamento de caixa.",
    permissions: { dashboard: ro(), pdv: all(), sales: { view: true, create: true }, cash: rw(), customers: rw(), products: ro(), support: rw() },
    actions: ["cash.withdrawal", "sale.return", "fiscal.issue", "pdv.receive_installments", "sales_doc.quote", "ecommerce.orders"],
    discountLimitBps: 500,
  },
  {
    key: "stockist",
    name: "Estoquista",
    description: "Movimentações, transferências, inventários e recebimentos.",
    permissions: { dashboard: ro(), products: rw(), stock: all(), purchases: { view: true }, suppliers: ro(), support: rw() },
    actions: ["stock.adjust", "purchase.receive", "purchase.receive_pending_invoice", "ecommerce.orders", "stock.analysis", "stock.locations"],
    discountLimitBps: 0,
  },
  {
    key: "finance",
    name: "Financeiro",
    description: "Contas a receber e pagar, fluxo de caixa e conciliação.",
    permissions: { dashboard: ro(), finance: all(), customers: ro(), suppliers: ro(), sales: ro(), purchases: ro(), reports: ro(), support: rw() },
    actions: ["finance.settle", "finance.reverse", "finance.reconcile", "finance.approve_payable", "finance.close_period", "finance.recurring", "finance.loans", "finance.budget", "finance.treasury", "finance.allocation", "data.export", "ecommerce.finance"],
    discountLimitBps: 0,
  },
  {
    key: "fiscal",
    name: "Fiscal",
    description: "Documentos fiscais, configurações e relatórios fiscais.",
    permissions: { dashboard: ro(), fiscal: all(), sales: ro(), products: rw(), customers: ro(), suppliers: ro(), reports: ro(), support: rw() },
    actions: ["fiscal.issue", "fiscal.cancel", "fiscal.configure", "fiscal.files", "data.export"],
    discountLimitBps: 0,
  },
];

/**
 * Perfis padrão dos ESCRITÓRIOS CONTÁBEIS. Chaves próprias (prefixo firm_) para não colidir com os perfis de varejo na
 * sincronização de modelos. Sem "Ver toda a carteira", o usuário enxerga só os clientes em que é responsável.
 */
export const FIRM_ROLES: RoleTemplate[] = [
  {
    key: "firm_admin",
    name: "Sócio / Administrador do escritório",
    description: "Acesso integral: carteira, equipe, financeiro do escritório, fiscal de serviços e administração.",
    permissions: Object.fromEntries(FIRM_MODULES.map((m) => [m.key, all()])),
    actions: ["accounting.all_clients", "accounting.link", "accounting.manage_team", "accounting.certificates", "finance.settle", "finance.reverse", "finance.reconcile", "finance.approve_payable", "finance.close_period", "finance.recurring", "finance.loans", "finance.budget", "finance.treasury", "finance.allocation", "fiscal.issue", "fiscal.cancel", "fiscal.configure", "fiscal.files", "data.export", "admin.users", "admin.integrations", "admin.backup", "support.manage"],
    discountLimitBps: 10000,
  },
  {
    key: "firm_manager",
    name: "Gestor de departamento",
    description: "Toda a carteira, responsáveis e equipe; financeiro em consulta.",
    permissions: { dashboard: all(), accounting: all(), finance: ro(), fiscal: ro(), admin: ro(), support: rw() },
    actions: ["accounting.all_clients", "accounting.link", "accounting.manage_team", "accounting.certificates", "data.export"],
    discountLimitBps: 0,
  },
  {
    key: "firm_analyst",
    name: "Analista",
    description: "Clientes da própria carteira (em que é responsável ou substituto); sem exclusão nem vínculos.",
    permissions: { dashboard: ro(), accounting: rw(), support: rw() },
    actions: [],
    discountLimitBps: 0,
  },
  {
    key: "firm_finance",
    name: "Financeiro do escritório",
    description: "Contas a pagar e a receber do escritório, conciliação e NFS-e; carteira em consulta.",
    permissions: { dashboard: ro(), accounting: ro(), finance: all(), fiscal: rw(), support: rw() },
    actions: ["accounting.all_clients", "finance.settle", "finance.reverse", "finance.reconcile", "finance.approve_payable", "finance.close_period", "finance.recurring", "finance.loans", "finance.budget", "finance.treasury", "finance.allocation", "fiscal.issue", "data.export"],
    discountLimitBps: 0,
  },
];

// ─── Rede de certificação (§43) ─────────────────────────────────────────────────────────────────────────────────────
/** Módulos de um PARCEIRO DA REDE (kind "certification"): painel, financeiro próprio, fiscal de serviços, administração e suporte. */
const PARTNER_MODULES = MODULES.filter((m) => !RETAIL_ONLY_MODULES.includes(m.key) && !ACCOUNTING_MODULES.includes(m.key));

/**
 * Perfis padrão dos PARCEIROS DA REDE DE CERTIFICAÇÃO (Master, Regional, Revenda). Chaves próprias (prefixo partner_).
 * "Gerir toda a rede" (network.manage) é da plataforma: nenhum perfil de parceiro a recebe.
 */
export const PARTNER_ROLES: RoleTemplate[] = [
  {
    key: "partner_admin",
    name: "Administrador do parceiro",
    description: "Acesso integral ao parceiro: rede abaixo, preços dos filhos, financeiro, usuários e administração.",
    permissions: Object.fromEntries(PARTNER_MODULES.map((m) => [m.key, all()])),
    actions: ["network.children", "network.prices", "network.sell", "network.sales_all", "network.vouchers", "network.coupons", "network.renewals", "network.billing", "network.finance_view", "finance.settle", "finance.reverse", "finance.reconcile", "finance.approve_payable", "finance.close_period", "finance.recurring", "finance.loans", "finance.budget", "finance.treasury", "finance.allocation", "fiscal.issue", "fiscal.cancel", "fiscal.configure", "data.export", "admin.users", "admin.integrations", "admin.backup"],
    discountLimitBps: 10000,
  },
  {
    key: "partner_manager",
    name: "Gestor",
    description: "Rede abaixo (cadastro de filhos e preços), vendas, vouchers, cupons e renovações do nó; financeiro em consulta.",
    permissions: { dashboard: all(), finance: ro(), fiscal: ro(), admin: ro(), support: rw() },
    actions: ["network.children", "network.prices", "network.sell", "network.sales_all", "network.vouchers", "network.coupons", "network.renewals", "network.finance_view", "data.export"],
    discountLimitBps: 0,
  },
  {
    key: "partner_seller",
    name: "Vendedor",
    description: "Vendedor de cidade do parceiro: vende certificados, cadastra os próprios clientes e acompanha as próprias renovações.",
    permissions: { dashboard: ro(), support: rw() },
    actions: ["network.sell", "network.renewals"],
    discountLimitBps: 0,
  },
  {
    key: "partner_finance",
    name: "Financeiro",
    description: "Contas a pagar e a receber do parceiro, conciliação, fluxo de caixa e DRE.",
    permissions: { dashboard: ro(), finance: all(), fiscal: rw(), support: rw() },
    actions: ["network.sales_all", "network.billing", "network.finance_view", "finance.settle", "finance.reverse", "finance.reconcile", "finance.approve_payable", "finance.close_period", "finance.recurring", "finance.loans", "finance.budget", "finance.treasury", "finance.allocation", "fiscal.issue", "data.export"],
    discountLimitBps: 0,
  },
];

/** Todos os modelos de perfil (varejo + escritório + parceiro da rede), para sincronização e perfis equivalentes entre empresas. */
export const ROLE_TEMPLATES: RoleTemplate[] = [...DEFAULT_ROLES, ...FIRM_ROLES, ...PARTNER_ROLES];

/** Modelos de perfil conforme o tipo da empresa. */
export function roleTemplatesFor(kind: string | null | undefined): RoleTemplate[] {
  if (kind === "certification") return PARTNER_ROLES;
  return kind === "accounting" ? FIRM_ROLES : DEFAULT_ROLES;
}

export interface PermissionSubject {
  isAdmin: boolean;
  permissions: PermissionMatrix;
  actions: string[];
}

export function can(subject: PermissionSubject, module: ModuleKey, op: Crud = "view"): boolean {
  if (subject.isAdmin) return true;
  return Boolean(subject.permissions?.[module]?.[op]);
}

export function canDo(subject: PermissionSubject, action: SpecialAction): boolean {
  if (subject.isAdmin) return true;
  return subject.actions?.includes(action) ?? false;
}
