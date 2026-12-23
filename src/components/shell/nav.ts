import type { ModuleKey, SpecialAction } from "@/lib/permissions";

export interface NavItem {
  href: string;
  label: string;
  module: ModuleKey;
  icon: string;
  /** operação especial exigida além do módulo (ex.: fila da certificação só para quem opera a certificação) */
  action?: SpecialAction;
  /** basta UMA destas operações (ex.: vendas da rede: vendedor, quem vê todo o nó ou a plataforma) */
  anyAction?: SpecialAction[];
  /** recurso novo controlado por `feature.<chave>` em Parâmetros (ligado por padrão) */
  feature?: string;
}
export interface NavGroup {
  label: string;
  items: NavItem[];
}

/** Navegação por grupos funcionais (9 grupos da referência + comércio digital). */
export const NAV: NavGroup[] = [
  { label: "Gestão", items: [{ href: "/dashboard", label: "Painel do gestor", module: "dashboard", icon: "LayoutDashboard" }, { href: "/celular", label: "App do gestor (celular)", module: "dashboard", icon: "Smartphone", action: "mobile.use", feature: "appGestor" }] },
  {
    label: "Vendas e caixa",
    items: [
      { href: "/pdv", label: "Frente de caixa (PDV)", module: "pdv", icon: "ScanBarcode" },
      { href: "/pdv/sem-internet", label: "PDV sem internet", module: "pdv", icon: "WifiOff", anyAction: ["pdv.offline", "pdv.offline_manage"] },
      { href: "/pdv/balcao", label: "Balcão (pré-venda)", module: "pdv", icon: "ClipboardList", action: "pdv.counter", feature: "balcao" },
      { href: "/vendas", label: "Histórico de vendas", module: "sales", icon: "Receipt" },
      { href: "/vendas/orcamentos", label: "Orçamentos", module: "sales", icon: "FilePen", feature: "documentoComercial" },
      { href: "/vendas/pedidos", label: "Pedidos de venda", module: "sales", icon: "ClipboardCheck", feature: "documentoComercial" },
      { href: "/vendas/devolucoes", label: "Trocas e devoluções", module: "sales", icon: "Undo2" },
      { href: "/vendas/vendedores", label: "Vendedores", module: "sales", icon: "UserCheck" },
      { href: "/vendas/politicas", label: "Políticas comerciais", module: "sales", icon: "Tags", action: "sales.policies", feature: "politicasComerciais" },
      { href: "/vendas/comissoes", label: "Comissões", module: "sales", icon: "HandCoins", action: "sales.commissions", feature: "comissoes" },
      { href: "/caixa", label: "Caixa (abertura, movimentos, fechamento)", module: "cash", icon: "Wallet" },
      { href: "/caixa/consolidado", label: "Fechamento consolidado", module: "cash", icon: "ListChecks", action: "cash.consolidated" },
    ],
  },
  {
    // Comércio digital (Telas 49–64, §49): loja própria por empresa; cada tela pede a operação correspondente
    label: "Comércio digital",
    items: [
      { href: "/comercio-digital", label: "Central de comércio digital", module: "sales", icon: "Store", anyAction: ["ecommerce.manage", "ecommerce.catalog", "ecommerce.orders", "ecommerce.marketing", "ecommerce.finance"], feature: "comercioDigital" },
      { href: "/comercio-digital/modelos", label: "Modelos da loja", module: "sales", icon: "LayoutTemplate", action: "ecommerce.manage", feature: "comercioDigital" },
      { href: "/comercio-digital/editor", label: "Editor e domínio", module: "sales", icon: "Brush", action: "ecommerce.manage", feature: "comercioDigital" },
      { href: "/comercio-digital/catalogo", label: "Catálogo digital", module: "sales", icon: "PackageSearch", action: "ecommerce.catalog", feature: "comercioDigital" },
      { href: "/comercio-digital/canais", label: "Canais e contas", module: "sales", icon: "Share2", action: "ecommerce.manage", feature: "comercioDigital" },
      { href: "/comercio-digital/pedidos", label: "Pedidos on-line", module: "sales", icon: "ShoppingBag", action: "ecommerce.orders", feature: "comercioDigital" },
      { href: "/comercio-digital/promocoes", label: "Promoções e carrinhos", module: "sales", icon: "TicketPercent", action: "ecommerce.marketing", feature: "comercioDigital" },
      { href: "/comercio-digital/pagamentos", label: "Gateway e checkout", module: "sales", icon: "CreditCard", action: "ecommerce.manage", feature: "comercioDigital" },
      { href: "/comercio-digital/banco", label: "Banco Intercert e repasses", module: "sales", icon: "Landmark", action: "ecommerce.finance", feature: "comercioDigital" },
      { href: "/comercio-digital/frete", label: "Frete e logística", module: "sales", icon: "Truck", action: "ecommerce.manage", feature: "comercioDigital" },
      { href: "/comercio-digital/expedicao", label: "Expedição e rastreio", module: "sales", icon: "PackageCheck", action: "ecommerce.orders", feature: "comercioDigital" },
      { href: "/comercio-digital/monitor", label: "Monitor de integrações", module: "sales", icon: "Activity", action: "ecommerce.manage", feature: "comercioDigital" },
      { href: "/comercio-digital/ver-loja", label: "Ver loja pública", module: "sales", icon: "ExternalLink", anyAction: ["ecommerce.manage", "ecommerce.catalog", "ecommerce.orders", "ecommerce.marketing"], feature: "comercioDigital" },
    ],
  },
  {
    // Food, fase 1: só aparece com o recurso ligado. A pausa pede o módulo Suporte (que todo perfil tem) para a cozinha
    // poder pausar sem ganhar acesso a Produtos, custos e preços
    label: "Cardápio (Food)",
    items: [
      { href: "/cardapio", label: "Itens do cardápio", module: "products", icon: "BookOpen", action: "food.menu", feature: "cardapioFood" },
      { href: "/cardapio/grupos", label: "Adicionais e sabores", module: "products", icon: "Layers", action: "food.menu", feature: "cardapioFood" },
      { href: "/cardapio/estrutura", label: "Categorias e tamanhos", module: "products", icon: "Tags", action: "food.menu", feature: "cardapioFood" },
      { href: "/cardapio/horarios", label: "Horários e feriados", module: "products", icon: "CalendarClock", action: "food.menu", feature: "cardapioFood" },
      { href: "/cardapio/pausas", label: "Pausar item", module: "support", icon: "CirclePause", action: "food.pause", feature: "cardapioFood" },
      { href: "/cardapio/previa", label: "Prévia no celular", module: "products", icon: "Smartphone", action: "food.menu", feature: "cardapioFood" },
    ],
  },
  {
    label: "Produtos e estoque",
    items: [
      { href: "/produtos", label: "Produtos e serviços", module: "products", icon: "Package" },
      { href: "/estoque", label: "Saldos de estoque", module: "stock", icon: "Boxes" },
      { href: "/estoque/movimentos", label: "Movimentação de estoque", module: "stock", icon: "ArrowLeftRight" },
      { href: "/estoque/transferencias", label: "Transferências", module: "stock", icon: "Truck" },
      { href: "/estoque/inventarios", label: "Inventário e contagem", module: "stock", icon: "ClipboardList" },
      { href: "/estoque/contagem-ciclica", label: "Contagem cíclica", module: "stock", icon: "ListChecks", action: "stock.analysis" },
      { href: "/estoque/giro", label: "Giro e disponibilidade futura", module: "stock", icon: "BarChart3", action: "stock.analysis" },
      { href: "/estoque/enderecos", label: "Endereços de armazenagem", module: "stock", icon: "Boxes", action: "stock.locations" },
      { href: "/estoque/montagem", label: "Montagem e desmembramento", module: "stock", icon: "Combine", feature: "kits" },
      { href: "/estoque/validades", label: "Validades e lotes", module: "stock", icon: "CalendarClock", feature: "lotes" },
      { href: "/estoque/rastreio-lote", label: "Rastreio de lote", module: "stock", icon: "PackageSearch", action: "stock.analysis", feature: "lotes" },
      { href: "/estoque/inventario-fiscal", label: "Inventário em data-base", module: "stock", icon: "BookOpenCheck", feature: "inventarioFiscal" },
      { href: "/produtos/alteracao-em-massa", label: "Alteração em massa", module: "products", icon: "ListChecks", action: "products.bulk_edit", feature: "alteracaoMassa" },
      { href: "/produtos/etiquetas", label: "Etiquetas de produtos", module: "products", icon: "Tag", feature: "etiquetas" },
      { href: "/produtos/balanca", label: "Balança (carga e PLU)", module: "products", icon: "Weight", feature: "balanca" },
      { href: "/produtos/promocoes", label: "Promoções", module: "products", icon: "Percent", feature: "promocoes" },
      { href: "/produtos/cadastros", label: "Cadastros auxiliares", module: "products", icon: "Tags" },
    ],
  },
  {
    label: "Clientes",
    items: [
      { href: "/clientes", label: "Gestão de clientes", module: "customers", icon: "Users" },
      { href: "/clientes/fidelidade", label: "Programa de fidelidade", module: "customers", icon: "Gift", feature: "fidelidade" },
      { href: "/clientes/contatos", label: "Contatos", module: "customers", icon: "Users", feature: "cadastroContatos" },
      { href: "/clientes/carteira", label: "Carteira de clientes", module: "customers", icon: "UserCheck", feature: "carteiraClientes" },
    ],
  },
  {
    label: "Financeiro",
    items: [
      { href: "/financeiro/receber", label: "Contas a receber", module: "finance", icon: "ArrowDownCircle" },
      { href: "/financeiro/pagar", label: "Contas a pagar", module: "finance", icon: "ArrowUpCircle" },
      { href: "/financeiro/fluxo-caixa", label: "Fluxo de caixa", module: "finance", icon: "LineChart" },
      { href: "/financeiro/tesouraria", label: "Tesouraria", module: "finance", icon: "Wallet", action: "finance.treasury" },
      { href: "/financeiro/recorrentes", label: "Cobranças recorrentes", module: "finance", icon: "RefreshCcw", action: "finance.recurring" },
      { href: "/financeiro/emprestimos", label: "Empréstimos e financiamentos", module: "finance", icon: "HandCoins", action: "finance.loans" },
      { href: "/financeiro/orcamento", label: "Orçamento financeiro", module: "finance", icon: "Calculator", action: "finance.budget" },
      { href: "/financeiro/resultado-centros", label: "Resultado por centro de custo", module: "finance", icon: "PieChart", action: "finance.budget" },
      { href: "/financeiro/conciliacao", label: "Conciliação bancária", module: "finance", icon: "Landmark" },
      { href: "/financeiro/cartoes", label: "Recebíveis de cartão", module: "finance", icon: "CreditCard" },
      { href: "/financeiro/cartoes/adquirente", label: "Arquivo da adquirente", module: "finance", icon: "FileSpreadsheet", feature: "taxasCartao" },
      { href: "/relatorios/financeiros", label: "Relatórios financeiros (DRE e aging)", module: "finance", icon: "Calculator", feature: "dre" },
      { href: "/financeiro/fechamento", label: "Fechamento de período", module: "finance", icon: "LockKeyhole", feature: "fechamentoPeriodo" },
      { href: "/financeiro/cobranca/modelos", label: "Modelos de cobrança", module: "finance", icon: "MessageCircle", feature: "cobrancaWhatsapp" },
      { href: "/financeiro/receber/regua", label: "Régua de cobrança", module: "finance", icon: "Bell", feature: "reguaCobranca" },
      { href: "/financeiro/pix", label: "Pix (credencial e conciliação)", module: "finance", icon: "Wallet", feature: "pixIntegrado" },
      { href: "/financeiro/exportacao-dominio", label: "Exportação Domínio", module: "finance", icon: "FileDown", action: "data.export", feature: "exportacaoDominio" },
      { href: "/financeiro/cadastros", label: "Cadastros financeiros", module: "finance", icon: "Settings2" },
    ],
  },
  {
    label: "Compras",
    items: [
      { href: "/fornecedores", label: "Fornecedores", module: "suppliers", icon: "Factory" },
      { href: "/fornecedores/transportadoras", label: "Transportadoras", module: "suppliers", icon: "Truck", feature: "cadastroTransportadoras" },
      { href: "/compras/reposicao", label: "Planejamento de reposição", module: "purchases", icon: "TrendingDown" },
      { href: "/compras/cotacoes", label: "Cotações", module: "purchases", icon: "Scale" },
      { href: "/compras/pedidos", label: "Pedidos de compra", module: "purchases", icon: "ShoppingCart" },
      { href: "/compras/aprovacoes", label: "Aprovação de compras", module: "purchases", icon: "BadgeCheck" },
      { href: "/compras/recebimentos", label: "Recebimento de mercadorias", module: "purchases", icon: "PackageCheck" },
      { href: "/compras/recebimentos/dfe", label: "Notas recebidas (DF-e)", module: "purchases", icon: "Receipt", feature: "consultaDfe", action: "fiscal.dfe" },
      { href: "/compras/aguardando-nota", label: "Compras aguardando nota", module: "purchases", icon: "FileClock", feature: "notaAConfirmar" },
      { href: "/compras/cte", label: "CT-e de frete (entrada)", module: "purchases", icon: "Truck", feature: "cteEntrada" },
      { href: "/compras/precificacao", label: "Precificação após a entrada", module: "purchases", icon: "BadgePercent", action: "purchase.pricing", feature: "precificacaoEntrada" },
    ],
  },
  {
    label: "Fiscal",
    items: [
      { href: "/fiscal/nfe", label: "NF-e", module: "fiscal", icon: "FileText" },
      { href: "/fiscal/nfce", label: "NFC-e", module: "fiscal", icon: "FileCheck2" },
      { href: "/fiscal/remessas", label: "Remessas", module: "fiscal", icon: "Package", feature: "controleRemessas", action: "fiscal.shipments" },
      { href: "/fiscal/nfse", label: "NFS-e", module: "fiscal", icon: "FileSignature" },
      { href: "/transporte/mdfe", label: "MDF-e (transporte)", module: "fiscal", icon: "Truck" },
      { href: "/transporte/cte", label: "CT-e (frete)", module: "fiscal", icon: "Truck" },
      { href: "/transporte/ciot", label: "CIOT (ANTT)", module: "fiscal", icon: "Truck" },
      { href: "/fiscal/entradas", label: "Livro de entradas", module: "fiscal", icon: "BookOpen", feature: "livroEntradas" },
      { href: "/fiscal/relatorios", label: "Relatórios fiscais", module: "fiscal", icon: "FileBarChart" },
      { href: "/fiscal/arquivos", label: "Arquivos fiscais (SPED)", module: "fiscal", icon: "FileText", action: "fiscal.files", feature: "arquivosFiscais" },
      { href: "/fiscal/arquivos/sintegra", label: "Sintegra", module: "fiscal", icon: "FileDown", action: "fiscal.files", feature: "arquivosFiscais" },
      { href: "/fiscal/configuracoes", label: "Configurações fiscais", module: "fiscal", icon: "Cog" },
    ],
  },
  {
    label: "Análise",
    items: [
      { href: "/relatorios", label: "Central de relatórios", module: "reports", icon: "LibraryBig" },
      { href: "/relatorios/gerenciais", label: "Relatórios gerenciais", module: "reports", icon: "BarChart3" },
      { href: "/relatorios/curva-abc", label: "Produtos e curva ABC", module: "reports", icon: "PieChart" },
    ],
  },
  {
    label: "Administração",
    items: [
      { href: "/administracao/usuarios", label: "Usuários e permissões", module: "admin", icon: "ShieldCheck" },
      { href: "/administracao/empresas", label: "Empresas e filiais", module: "admin", icon: "Building2" },
      { href: "/administracao/terminais", label: "Terminais do PDV", module: "admin", icon: "Monitor" }, { href: "/administracao/celulares", label: "Celulares (app do gestor)", module: "admin", icon: "Smartphone", action: "mobile.devices", feature: "appGestor" },
      { href: "/administracao/integracoes", label: "Central de integrações", module: "admin", icon: "Plug" },
      { href: "/administracao/backups", label: "Backup e restauração", module: "admin", icon: "DatabaseBackup" },
      { href: "/administracao/importacao", label: "Importação de cadastros e saldos", module: "admin", icon: "FileInput", feature: "importacaoCadastros" },
      { href: "/administracao/historico", label: "Histórico e auditoria", module: "admin", icon: "History" },
      { href: "/administracao/parametros", label: "Parâmetros", module: "admin", icon: "SlidersHorizontal" },
      { href: "/administracao/modulos", label: "Módulos contratados", module: "admin", icon: "Blocks" },
      { href: "/administracao/teste-real", label: "Teste real (o que falta)", module: "admin", icon: "ClipboardCheck", action: "homologacao.view" },
      { href: "/administracao/piloto", label: "Modo piloto (plataforma)", module: "admin", icon: "ListChecks", action: "homologacao.pilot" },
      { href: "/administracao/conferencia-permissoes", label: "Conferência de permissões (plataforma)", module: "admin", icon: "ShieldCheck", action: "platform.permission_audit" },
      { href: "/administracao/liberacao-fiscal", label: "Liberação da produção fiscal (plataforma)", module: "admin", icon: "ShieldCheck", action: "fiscal.production_release" },
      { href: "/administracao/aliquotas-reforma", label: "Alíquotas do IBS e da CBS (plataforma)", module: "admin", icon: "Scale", action: "fiscal.reform_rates" },
      { href: "/administracao/prova-maquininha", label: "Prova da maquininha (plataforma)", module: "admin", icon: "CreditCard", action: "platform.point_proof" },
      { href: "/administracao/certificacao", label: "Certificação digital (equipe)", module: "admin", icon: "BadgeCheck", action: "certification.operate" },
      { href: "/rede", label: "Rede de certificação (plataforma)", module: "dashboard", icon: "Network", action: "network.manage", feature: "redeCertificacao" },
      { href: "/rede/vendas", label: "Vendas da rede (plataforma)", module: "dashboard", icon: "ShoppingCart", action: "network.manage", feature: "redeCertificacao" },
      { href: "/rede/renovacoes", label: "Renovações da rede (plataforma)", module: "dashboard", icon: "RefreshCcw", action: "network.manage", feature: "redeCertificacao" },
      { href: "/rede/financeiro", label: "Resultado da rede (plataforma)", module: "dashboard", icon: "Scale", action: "network.manage", feature: "redeCertificacao" },
    ],
  },
  {
    label: "Suporte",
    items: [
      { href: "/notificacoes", label: "Notificações", module: "dashboard", icon: "Bell" },
      { href: "/ajuda", label: "Ajuda e suporte", module: "support", icon: "LifeBuoy" },
    ],
  },
];

/** Navegação do ESCRITÓRIO CONTÁBIL: carteira, caixa de entrada, equipe, financeiro próprio, fiscal de serviços e administração. */
export const NAV_ACCOUNTING: NavGroup[] = [
  { label: "Gestão", items: [{ href: "/contabil", label: "Painel da carteira", module: "accounting", icon: "LayoutDashboard" }] },
  {
    label: "Carteira",
    items: [
      { href: "/contabil/clientes", label: "Clientes contábeis", module: "accounting", icon: "Users" },
      { href: "/contabil/grupos", label: "Grupos de clientes", module: "accounting", icon: "Building2" },
      { href: "/contabil/entregas", label: "Caixa de entrada (entregas)", module: "accounting", icon: "PackageCheck" },
      { href: "/contabil/certificados", label: "Certificados digitais", module: "accounting", icon: "BadgeCheck" },
      { href: "/contabil/equipe", label: "Departamentos e equipe", module: "accounting", icon: "ShieldCheck" },
      { href: "/rede/minha", label: "Minha rede de certificação", module: "dashboard", icon: "Network", feature: "redeCertificacao" },
      { href: "/rede/renovacoes", label: "Renovações da rede", module: "dashboard", icon: "RefreshCcw", anyAction: ["accounting.certificates", "network.manage"], feature: "redeCertificacao" },
      { href: "/rede/minha/financeiro", label: "Financeiro com a revenda (rede)", module: "finance", icon: "Wallet", feature: "redeCertificacao" },
    ],
  },
  {
    label: "Financeiro do escritório",
    items: [
      { href: "/financeiro/receber", label: "Contas a receber", module: "finance", icon: "ArrowDownCircle" },
      { href: "/financeiro/pagar", label: "Contas a pagar", module: "finance", icon: "ArrowUpCircle" },
      { href: "/financeiro/fluxo-caixa", label: "Fluxo de caixa", module: "finance", icon: "LineChart" },
      { href: "/financeiro/conciliacao", label: "Conciliação bancária", module: "finance", icon: "Landmark" },
      { href: "/relatorios/financeiros", label: "Relatórios financeiros (DRE e aging)", module: "finance", icon: "Calculator", feature: "dre" },
      { href: "/financeiro/fechamento", label: "Fechamento de período", module: "finance", icon: "LockKeyhole", feature: "fechamentoPeriodo" },
      { href: "/financeiro/cadastros", label: "Cadastros financeiros", module: "finance", icon: "Settings2" },
    ],
  },
  {
    label: "Fiscal (serviços do escritório)",
    items: [
      { href: "/fiscal/nfse", label: "NFS-e", module: "fiscal", icon: "FileSignature" },
      { href: "/fiscal/relatorios", label: "Relatórios fiscais", module: "fiscal", icon: "FileBarChart" },
      { href: "/fiscal/arquivos", label: "Arquivos fiscais (SPED)", module: "fiscal", icon: "FileText", action: "fiscal.files", feature: "arquivosFiscais" },
      { href: "/fiscal/configuracoes", label: "Configurações fiscais", module: "fiscal", icon: "Cog" },
    ],
  },
  {
    label: "Administração",
    items: [
      { href: "/administracao/usuarios", label: "Usuários e permissões", module: "admin", icon: "ShieldCheck" },
      { href: "/administracao/empresas", label: "Empresas e unidades", module: "admin", icon: "Building2" },
      { href: "/administracao/integracoes", label: "Central de integrações", module: "admin", icon: "Plug" },
      { href: "/administracao/backups", label: "Backup e restauração", module: "admin", icon: "DatabaseBackup" },
      { href: "/administracao/historico", label: "Histórico e auditoria", module: "admin", icon: "History" },
      { href: "/administracao/parametros", label: "Parâmetros", module: "admin", icon: "SlidersHorizontal" },
      { href: "/administracao/modulos", label: "Módulos contratados", module: "admin", icon: "Blocks" },
      { href: "/administracao/teste-real", label: "Teste real (o que falta)", module: "admin", icon: "ClipboardCheck", action: "homologacao.view" },
      { href: "/administracao/piloto", label: "Modo piloto (plataforma)", module: "admin", icon: "ListChecks", action: "homologacao.pilot" },
      { href: "/administracao/conferencia-permissoes", label: "Conferência de permissões (plataforma)", module: "admin", icon: "ShieldCheck", action: "platform.permission_audit" },
      { href: "/administracao/liberacao-fiscal", label: "Liberação da produção fiscal (plataforma)", module: "admin", icon: "ShieldCheck", action: "fiscal.production_release" },
      { href: "/administracao/aliquotas-reforma", label: "Alíquotas do IBS e da CBS (plataforma)", module: "admin", icon: "Scale", action: "fiscal.reform_rates" },
      { href: "/administracao/prova-maquininha", label: "Prova da maquininha (plataforma)", module: "admin", icon: "CreditCard", action: "platform.point_proof" },
      { href: "/administracao/certificacao", label: "Certificação digital (equipe)", module: "admin", icon: "BadgeCheck", action: "certification.operate" },
      { href: "/rede", label: "Rede de certificação (plataforma)", module: "dashboard", icon: "Network", action: "network.manage", feature: "redeCertificacao" },
      { href: "/rede/vendas", label: "Vendas da rede (plataforma)", module: "dashboard", icon: "ShoppingCart", action: "network.manage", feature: "redeCertificacao" },
      { href: "/rede/renovacoes", label: "Renovações da rede (plataforma)", module: "dashboard", icon: "RefreshCcw", action: "network.manage", feature: "redeCertificacao" },
      { href: "/rede/financeiro", label: "Resultado da rede (plataforma)", module: "dashboard", icon: "Scale", action: "network.manage", feature: "redeCertificacao" },
    ],
  },
  {
    label: "Suporte",
    items: [
      { href: "/notificacoes", label: "Notificações", module: "dashboard", icon: "Bell" },
      { href: "/ajuda", label: "Ajuda e suporte", module: "support", icon: "LifeBuoy" },
    ],
  },
];

/** Navegação do PARCEIRO DA REDE DE CERTIFICAÇÃO (Master, Regional, Revenda — §43): rede, financeiro próprio, fiscal de serviços e administração. */
export const NAV_CERTIFICATION: NavGroup[] = [
  { label: "Gestão", items: [{ href: "/rede/minha", label: "Minha rede", module: "dashboard", icon: "LayoutDashboard", feature: "redeCertificacao" }] },
  {
    label: "Rede de certificação",
    items: [
      { href: "/rede/vendas", label: "Vendas de certificados", module: "dashboard", icon: "ShoppingCart", anyAction: ["network.sell", "network.sales_all", "network.manage"], feature: "redeCertificacao" },
      { href: "/rede/clientes", label: "Clientes de certificado", module: "dashboard", icon: "Users", anyAction: ["network.sell", "network.sales_all"], feature: "redeCertificacao" },
      { href: "/rede/renovacoes", label: "Renovações", module: "dashboard", icon: "RefreshCcw", anyAction: ["network.renewals", "network.sales_all", "network.manage"], feature: "redeCertificacao" },
      { href: "/rede/vouchers", label: "Vouchers", module: "dashboard", icon: "Ticket", anyAction: ["network.vouchers", "network.sales_all", "network.manage"], feature: "redeCertificacao" },
      { href: "/rede/cupons", label: "Cupons", module: "dashboard", icon: "Percent", anyAction: ["network.coupons", "network.sales_all", "network.manage"], feature: "redeCertificacao" },
      { href: "/rede/minha/financeiro", label: "Meu financeiro com o nível acima", module: "dashboard", icon: "Wallet", anyAction: ["network.finance_view", "network.billing"], feature: "redeCertificacao" },
      { href: "/rede/financeiro", label: "Resultado da rede", module: "dashboard", icon: "Scale", anyAction: ["network.finance_view", "network.billing", "network.manage"], feature: "redeCertificacao" },
      { href: "/rede", label: "Rede (plataforma)", module: "dashboard", icon: "Network", action: "network.manage", feature: "redeCertificacao" },
      { href: "/rede/precos", label: "Preços da rede e catálogo", module: "dashboard", icon: "BadgePercent", action: "network.manage", feature: "redeCertificacao" },
      { href: "/rede/parametros", label: "Parâmetros da rede", module: "dashboard", icon: "SlidersHorizontal", action: "network.manage", feature: "redeCertificacao" },
    ],
  },
  {
    label: "Financeiro",
    items: [
      { href: "/financeiro/receber", label: "Contas a receber", module: "finance", icon: "ArrowDownCircle" },
      { href: "/financeiro/pagar", label: "Contas a pagar", module: "finance", icon: "ArrowUpCircle" },
      { href: "/financeiro/fluxo-caixa", label: "Fluxo de caixa", module: "finance", icon: "LineChart" },
      { href: "/financeiro/conciliacao", label: "Conciliação bancária", module: "finance", icon: "Landmark" },
      { href: "/relatorios/financeiros", label: "Relatórios financeiros (DRE e aging)", module: "finance", icon: "Calculator", feature: "dre" },
      { href: "/financeiro/fechamento", label: "Fechamento de período", module: "finance", icon: "LockKeyhole", feature: "fechamentoPeriodo" },
      { href: "/financeiro/cadastros", label: "Cadastros financeiros", module: "finance", icon: "Settings2" },
    ],
  },
  {
    label: "Fiscal (serviços)",
    items: [
      { href: "/fiscal/nfse", label: "NFS-e", module: "fiscal", icon: "FileSignature" },
      { href: "/fiscal/relatorios", label: "Relatórios fiscais", module: "fiscal", icon: "FileBarChart" },
      { href: "/fiscal/configuracoes", label: "Configurações fiscais", module: "fiscal", icon: "Cog" },
    ],
  },
  {
    label: "Administração",
    items: [
      { href: "/administracao/usuarios", label: "Usuários e permissões", module: "admin", icon: "ShieldCheck" },
      { href: "/administracao/empresas", label: "Empresas e unidades", module: "admin", icon: "Building2" },
      { href: "/administracao/integracoes", label: "Central de integrações", module: "admin", icon: "Plug" },
      { href: "/administracao/backups", label: "Backup e restauração", module: "admin", icon: "DatabaseBackup" },
      { href: "/administracao/historico", label: "Histórico e auditoria", module: "admin", icon: "History" },
      { href: "/administracao/parametros", label: "Parâmetros", module: "admin", icon: "SlidersHorizontal" },
      { href: "/administracao/certificacao", label: "Certificação digital (equipe)", module: "admin", icon: "BadgeCheck", action: "certification.operate" },
    ],
  },
  {
    label: "Suporte",
    items: [
      { href: "/notificacoes", label: "Notificações", module: "dashboard", icon: "Bell" },
      { href: "/ajuda", label: "Ajuda e suporte", module: "support", icon: "LifeBuoy" },
    ],
  },
];

/** Menu conforme o tipo da empresa ativa. */
export function navFor(kind: string | null | undefined): NavGroup[] {
  if (kind === "certification") return NAV_CERTIFICATION;
  return kind === "accounting" ? NAV_ACCOUNTING : NAV;
}

