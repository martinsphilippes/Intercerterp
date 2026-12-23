/**
 * Esquema único do ERP Intercert.
 *
 * Fonte de verdade para:
 *  - criação das tabelas no Postgres (src/lib/db/postgres/ddl.ts; automática, ou `npm run db:setup`);
 *  - validação/coerção e índices únicos no armazenamento local (dev/testes);
 *  - backup/restauração (lista de coleções).
 *
 * Convenções de tipos (ver docs/regras-assumidas.md):
 *  - Valores monetários: inteiro em CENTAVOS (tipo "money").
 *  - Quantidades: inteiro em MILÉSIMOS da unidade (tipo "qty"; 1 un = 1000).
 *  - Percentuais: inteiro em pontos-base (sufixo Bps; 1% = 100).
 *  - Datas de calendário (vencimento, competência): string "AAAA-MM-DD" (tipo "date").
 *  - Instantes: ISO-8601 UTC (tipo "datetime").
 *  - JSON: serializado em texto longo (tipo "json").
 */

export type FieldType =
  | "string"
  | "text"
  | "int"
  | "money"
  | "qty"
  | "bool"
  | "datetime"
  | "date"
  | "json"
  | "strings"; // array de strings

export interface FieldDef {
  type: FieldType;
  size?: number; // para string
  required?: boolean;
}

export interface IndexDef {
  key: string;
  type: "key" | "unique";
  fields: string[];
}

export interface CollectionDef {
  id: string;
  label: string;
  fields: Record<string, FieldDef>;
  indexes?: IndexDef[];
  /** coleções que não entram no backup (sessões, locks) */
  ephemeral?: boolean;
}

const s = (size = 255, required = false): FieldDef => ({ type: "string", size, required });
const id = (required = false): FieldDef => ({ type: "string", size: 64, required });
const txt: FieldDef = { type: "text" };
const int: FieldDef = { type: "int" };
const money: FieldDef = { type: "money" };
const qty: FieldDef = { type: "qty" };
const bool: FieldDef = { type: "bool" };
const dt: FieldDef = { type: "datetime" };
const date: FieldDef = { type: "date" };
const json: FieldDef = { type: "json" };
const strings: FieldDef = { type: "strings" };

const k = (key: string, ...fields: string[]): IndexDef => ({ key, type: "key", fields });
const u = (key: string, ...fields: string[]): IndexDef => ({ key, type: "unique", fields });

/** campos de contexto presentes em quase todos os registros transacionais */
const ctx = { companyId: id(true), branchId: id(), createdBy: id(), isDemo: bool };

export const COLLECTIONS: CollectionDef[] = [
  // ───────────────────────────── Acesso e gestão
  {
    id: "companies",
    label: "Empresas",
    fields: {
      name: s(200, true), tradeName: s(200), cnpj: s(20), ie: s(30), im: s(30), regime: s(20), crt: s(2),
      cnae: s(20), email: s(200), phone: s(40), address: json, status: s(20), isDemo: bool, notes: txt, createdBy: id(),
      // tipo: "retail" (empresa operacional — padrão quando ausente), "accounting" (escritório contábil com carteira de clientes)
      // ou "certification" (parceiro da rede de certificação — Master, Regional ou Revenda, §43)
      kind: s(20),
      // multiempresa (docs/multiempresa): empresa da plataforma (Intercert: rede, equipe de certificação e atendimento);
      // conta do Interos que contratou a empresa (uma conta ↔ uma empresa); módulos contratados; suspensão por contrato
      // (status "suspended") com histórico; código de vínculo gerado pelo administrador (só o hash, uso único)
      isPlatform: bool, interosAccountId: s(100), interosLinkedAt: dt, contract: json, suspension: json, suspensionHistory: json,
      statusBeforeSuspension: s(20), linkCodeHash: s(128), linkCodeExpiresAt: dt, linkCodeCreatedBy: id(), linkCodeUsedAt: dt,
      // hash do código já usado no vínculo: o reenvio do MESMO vínculo pela mesma conta responde 200 (idempotente)
      linkCodeUsedHash: s(128),
    },
    indexes: [u("u_cnpj", "cnpj"), u("u_interos_account", "interosAccountId")],
  },
  {
    id: "branches",
    label: "Filiais",
    fields: {
      companyId: id(true), code: s(20), name: s(200, true), cnpj: s(20), ie: s(30), im: s(30), uf: s(2),
      cityCode: s(10), cityName: s(120), address: json, phone: s(40), email: s(200), status: s(20),
      fiscalStatus: s(30), defaultWarehouseId: id(), defaultPriceTableId: id(), timezone: s(60), isDemo: bool, createdBy: id(), managerUserId: id(),
    },
    indexes: [k("i_company", "companyId")],
  },
  {
    id: "users",
    label: "Usuários",
    fields: {
      authId: id(), name: s(200, true), email: s(200, true), login: s(80), status: s(20), roleId: id(), isAdmin: bool,
      companyIds: strings, branchIds: strings, discountLimitBps: int, passwordHash: s(300), inviteTokenHash: s(128),
      inviteExpiresAt: dt, resetTokenHash: s(128), resetExpiresAt: dt, lastAccessAt: dt, firstAccessAt: dt,
      suspendedReason: s(300), phone: s(40), isDemo: bool, createdBy: id(),
      inviteSentAt: dt, inviteDelivery: s(300), invitedBy: id(), suspendedAt: dt,
      // perfil por empresa: { [companyId]: roleId } (roleId = perfil legado/da empresa de origem)
      roleByCompany: json,
      // vendedores (CAD-05/VEN-05): sem acesso ao sistema (cadastro só para atribuir vendas; login sempre recusado),
      // percentual de comissão (bps) e percentuais por categoria de produto { [categoryId]: bps } que substituem o geral
      loginDisabled: bool, commissionBps: int, commissionByCategory: json,
      // §44 — autenticação em duas etapas (TOTP): segredo cifrado (AES-256-GCM), cadastro pendente (antes da confirmação),
      // códigos de recuperação só como hash (uso único) e último intervalo aceito (impede reaproveitar o mesmo código)
      totpEnabled: bool, totpSecretEnc: s(400), totpPendingEnc: s(400), totpEnabledAt: dt, totpRecoveryHashes: strings, totpLastStep: int,
      // multiempresa: cargo e filiais por empresa (separados do perfil de acesso); sessões emitidas antes deste instante
      // deixam de valer ("encerrar todas as sessões")
      jobTitleByCompany: json, branchIdsByCompany: json, sessionsValidAfter: dt,
      // atributos organizacionais POR EMPRESA (decisão do titular, 26/11/2026): aplicam o perfil pela regra da empresa;
      // o perfil segue sendo o único contêiner de permissões
      departmentByCompany: json, jobFunctionByCompany: json,
    },
    indexes: [u("u_email", "email"), k("i_login", "login"), k("i_auth", "authId")],
  },
  {
    id: "roles",
    label: "Perfis",
    fields: {
      companyId: id(), key: s(40), name: s(120, true), description: s(500), permissions: json, actions: strings,
      discountLimitBps: int, system: bool, active: bool, isDemo: bool, createdBy: id(),
      // perfis de sistema: operações do modelo padrão já aplicadas (sincronização de operações novas do modelo)
      templateActions: strings,
      // operações novas por equivalência já avaliadas neste perfil (ver ACTIONS_BY_EQUIVALENCE em role-sync.ts)
      equivalenceApplied: strings,
      // §44: usuários do perfil precisam da autenticação em duas etapas
      requireTwoFactor: bool,
    },
    indexes: [k("i_company", "companyId")],
  },
  {
    id: "sessions",
    label: "Sessões",
    ephemeral: true,
    fields: { userId: id(true), tokenHash: s(128, true), expiresAt: dt, persistent: bool, userAgent: s(300), ip: s(60) },
    indexes: [u("u_token", "tokenHash"), k("i_user", "userId")],
  },
  {
    // §44 — segunda etapa do login (código do autenticador ou cadastro obrigatório): a sessão do provedor fica guardada
    // cifrada até o código ser confirmado; o navegador só recebe o cookie de sessão depois disso
    id: "auth_challenges",
    label: "Login em duas etapas (pendentes)",
    ephemeral: true,
    fields: {
      tokenHash: s(128, true), userId: id(true), kind: s(20), sessionEnc: s(2000), sessionExpiresAt: dt, persistent: bool, next: s(300),
      expiresAt: dt, loginKey: s(128), pendingSecretEnc: s(400), ip: s(60),
    },
    indexes: [u("u_token", "tokenHash"), k("i_user", "userId")],
  },
  {
    id: "terminals",
    label: "Terminais PDV",
    fields: {
      ...ctx, code: s(20, true), name: s(120, true), status: s(20), nfceSeries: int, printerMode: s(20),
      printerName: s(120), connectorUrl: s(300), paperWidth: int, scannerMode: s(20), tefProvider: s(40),
      tefConfig: json, allowNegativeStock: bool, defaultWarehouseId: id(), lastPrinterTestAt: dt, lastPrinterTestResult: s(300), drawerOnCash: bool,
      connectorPrint: bool, autoPrintDanfce: bool, // 23.01, por terminal, padrão desligado: recibo pelo conector; DANFE da NFC-e sozinho ao autorizar
    },
    indexes: [k("i_branch", "branchId"), u("u_code", "companyId", "code")],
  },
  {
    // consulta de preços (46.11): aparelho pareado por código de uso único; no banco só os hashes do código e do token
    id: "price_check_devices",
    label: "Terminais de consulta de preços",
    fields: {
      ...ctx, name: s(120, true), status: s(20), pairingCodeHash: s(64), pairingExpiresAt: dt, tokenHash: s(64), pairedAt: dt,
      lastSeenAt: dt, queries: int, revokedAt: dt, revokedBy: id(), revokeReason: s(300), userAgent: s(200),
    },
    indexes: [k("i_branch", "branchId"), u("u_token", "tokenHash"), u("u_pairing", "pairingCodeHash")],
  },
  {
    // PDV sem internet (07.18): pacote baixado por terminal (válido por 24 h, preso ao caixa aberto)
    id: "pdv_offline_packages",
    label: "PDV sem internet — pacotes do caixa",
    fields: { ...ctx, terminalId: id(true), sessionId: id(), operatorId: id(), issuedAt: dt, expiresAt: dt, itemCount: int, priceTableId: id(), pixMaxPerSale: money, revokedAt: dt, revokedReason: s(40) },
    indexes: [k("i_terminal", "terminalId")],
  },
  {
    // PDV sem internet: cada venda enviada pelo aparelho (concluída, pendente para o gerente ou descartada)
    id: "pdv_offline_sales",
    label: "PDV sem internet — vendas sincronizadas e pendências",
    fields: {
      ...ctx, terminalId: id(), packageId: id(), sessionId: id(), idemKey: s(80, true), occurredAt: dt, operatorId: id(), status: s(20), saleId: id(), saleNumber: int,
      expectedTotal: int, serverTotal: int, problem: s(40), message: s(500), payload: json, attempts: int, syncedAt: dt, resolvedBy: id(), resolvedAt: dt,
      resolution: s(20), reason: s(300), nfceAckBy: id(), nfceAckAt: dt,
    },
    indexes: [k("i_branch_status", "branchId", "status"), k("i_sale", "saleId")],
  },
  {
    // limite de consultas por aparelho e de tentativas de pareamento por origem (contador por minuto; descartável)
    id: "price_check_rate",
    label: "Consulta de preços — limites por minuto",
    ephemeral: true,
    fields: { key: s(200, true), count: int, expiresAt: dt },
    indexes: [u("u_key", "key")],
  },
  {
    id: "user_prefs",
    label: "Preferências",
    fields: { userId: id(true), key: s(120, true), value: json },
    indexes: [u("u_user_key", "userId", "key")],
  },
  {
    id: "settings",
    label: "Parâmetros",
    fields: { companyId: id(true), branchId: id(), scopeKey: s(200, true), key: s(120, true), value: json, updatedBy: id() },
    indexes: [u("u_scope", "scopeKey")],
  },
  {
    id: "counters",
    label: "Numeradores",
    ephemeral: false,
    fields: { key: s(200, true), value: int },
    indexes: [u("u_key", "key")],
  },
  {
    id: "goals",
    label: "Metas",
    // sellerId (VEN-06, opcional): meta do vendedor; ausente = meta da filial/empresa
    fields: { ...ctx, period: s(7, true), metric: s(30, true), target: int, notes: s(500), sellerId: id() },
    indexes: [k("i_period", "companyId", "period")],
  },

  // ───────────────────────────── Pessoas
  {
    id: "customers",
    label: "Clientes",
    fields: {
      ...ctx, personType: s(2, true), doc: s(20), code: s(30), name: s(200, true), tradeName: s(200), email: s(200),
      phone: s(40), mobile: s(40), birthDate: date, gender: s(20), maritalStatus: s(30), profession: s(120),
      sellerId: id(), policyId: id(), vip: bool, finalConsumer: bool, acceptsPromotions: bool, promoChannels: strings, ie: s(30),
      ieIndicator: s(2), im: s(30), suframa: s(30), addresses: json, contacts: json, creditLimit: money, paymentTermDays: int,
      paymentTermId: id(), priceTableId: id(), notes: txt, status: s(20), searchText: s(1000), docLookup: json,
    },
    indexes: [k("i_company", "companyId"), u("u_doc", "companyId", "doc"), k("i_name", "name")],
  },
  {
    id: "suppliers",
    label: "Fornecedores",
    fields: {
      ...ctx, personType: s(2, true), doc: s(20), code: s(30), name: s(200, true), tradeName: s(200), email: s(200),
      phone: s(40), ie: s(30), im: s(30), addresses: json, contacts: json, paymentTermId: id(), paymentTermsText: s(200),
      leadTimeDays: int, minOrderValue: money, freightPolicy: s(200), notes: txt, status: s(20), searchText: s(1000),
      category: s(60), statusReason: s(300),
      // transportadora (CAD-03): fornecedor marcado como transportador aparece no passo Transporte da NF-e
      isCarrier: bool, rntrc: s(20),
      // cadastro de transportadoras (01.10): veículos [{ plate, uf, kind }]
      carrierVehicles: json,
    },
    indexes: [k("i_company", "companyId"), u("u_doc", "companyId", "doc")],
  },

  // ───────────────────────────── Catálogo
  { id: "categories", label: "Categorias", fields: { ...ctx, name: s(120, true), parentId: id(), status: s(20) }, indexes: [k("i_company", "companyId")] },
  { id: "brands", label: "Marcas", fields: { ...ctx, name: s(120, true), status: s(20) }, indexes: [k("i_company", "companyId")] },
  {
    id: "units",
    label: "Unidades",
    fields: { ...ctx, code: s(10, true), name: s(60, true), decimals: int, status: s(20) },
    indexes: [u("u_code", "companyId", "code")],
  },
  {
    id: "products",
    label: "Produtos e serviços",
    fields: {
      ...ctx, type: s(20, true), code: s(40), name: s(200, true), description: txt, gtin: s(20), unitCode: s(10),
      categoryId: id(), brandId: id(), supplierId: id(), imageFileId: id(), active: bool, availablePdv: bool,
      availableEcommerce: bool, hasVariants: bool, variantAxes: json, ncm: s(10), cest: s(10), origin: s(2),
      taxGroupId: id(), cfop: s(10), cstCsosn: s(5), serviceListItem: s(10), municipalServiceCode: s(30),
      issRateBps: int, cnaeService: s(20), weightGrams: int, searchText: s(1000), status: s(20),
      // balança etiquetadora (CAD-16/PDV-06, opcionais): código na balança, validade em dias, tara (milésimos de kg),
      // informação nutricional (json simples) e "enviar à balança" (entra no arquivo de carga)
      plu: int, shelfLifeDays: int, scaleTare: qty, nutrition: json, scaleEnabled: bool,
      // composição (CAD-12/13): ausente = produto comum; "kit" = vendido como um item com baixa dos componentes;
      // "composite" = composto com estoque próprio (montagem/desmembramento em /estoque/montagem)
      composition: s(20),
      // controle de saldo por lote e validade (EST-02); ausente = sem controle
      lotControl: bool,
      // reforma tributária (FIS-19, opcionais): CST e cClassTrib do IBS/CBS próprios (sobrepõem os do grupo tributário)
      ibsCbsCst: s(5), cClassTrib: s(10),
      // reforma na nota de serviço (§88, opcionais, só serviços): NBS (9 dígitos) e indicador da operação (6 dígitos)
      nbsCode: s(9), serviceIndOp: s(6),
      // ficha complementar (opcionais, 09.19/09.20/09.23): características livres [{ name, value }], dimensões da
      // embalagem de venda em milímetros e etapa do ciclo de vida (ausente = regular, como sempre foi)
      characteristics: json, heightMm: int, widthMm: int, lengthMm: int, lifecycle: s(20), kitFiscalMode: s(20), techSheet: json,
    },
    indexes: [k("i_company", "companyId"), u("u_code", "companyId", "code"), k("i_category", "categoryId"), u("u_plu", "companyId", "plu")],
  },
  {
    id: "product_components",
    label: "Componentes de kits e compostos",
    fields: {
      // produto pai (kit ou composto); parentSkuId ausente = vale para todas as variações do pai
      ...ctx, productId: id(true), parentSkuId: id(), componentSkuId: id(true), componentProductId: id(),
      // quantidade do componente por 1 unidade do pai (milésimos) e ordem de exibição
      qty: qty, seq: int, notes: s(300), lossBps: int, override: bool, excluded: bool,
    },
    indexes: [k("i_product", "productId"), k("i_component", "componentSkuId")],
  },
  {
    id: "skus",
    label: "Variações / SKU",
    fields: {
      ...ctx, productId: id(true), sku: s(60, true), barcode: s(30), extraBarcodes: strings, attributes: json,
      name: s(250), unitCode: s(10), active: bool, costAcquisition: money, costAdditional: money, costTotal: money,
      additionalCosts: json, searchText: s(1000),
    },
    indexes: [k("i_product", "productId"), u("u_sku", "companyId", "sku"), k("i_barcode", "barcode")],
  },
  {
    id: "unit_conversions",
    label: "Conversões de unidade",
    // barcode (09.21, opcional): código de barras da EMBALAGEM comercial (ex.: caixa com 12) — o PDV vende a embalagem
    // pelo código e a entrada da nota converte; só para conversão "1 embalagem = N unidades do produto"
    fields: { ...ctx, productId: id(true), fromUnit: s(10, true), toUnit: s(10, true), factor: qty, barcode: s(30), onReceipt: bool },
    indexes: [k("i_product", "productId"), k("i_barcode", "barcode")],
  },
  {
    id: "price_tables",
    label: "Tabelas de preço",
    fields: { ...ctx, name: s(120, true), kind: s(20), active: bool, isDefault: bool, notes: s(500) },
    indexes: [k("i_company", "companyId")],
  },
  {
    id: "prices",
    label: "Preços",
    fields: {
      ...ctx, priceTableId: id(true), skuId: id(true), productId: id(), scopeKey: s(200, true), price: money,
      wholesalePrice: money, wholesaleMinQty: qty, maxDiscountBps: int, validFrom: date, validTo: date,
    },
    indexes: [u("u_scope", "scopeKey"), k("i_sku", "skuId"), k("i_table", "priceTableId")],
  },
  {
    // Promoções (CAD-15): REGRAS de desconto (leve X pague Y, a partir de N unidades) por SKU, produto ou categoria, com
    // vigência, dias da semana e horário. Não guardam preço de tabela (que continua em `prices`): na venda viram desconto
    // explícito do item (sale_items.promoDiscount/promoId). Ver src/domain/promotions.ts e docs/regras-assumidas.md §32.
    id: "promotions",
    label: "Promoções",
    fields: {
      ...ctx, name: s(120, true), kind: s(20, true), scope: s(20, true), targetIds: strings, buyQty: qty, payQty: qty, minQty: qty,
      promoPrice: money, percentBps: int, validFrom: date, validTo: date, weekdays: json, startTime: s(5), endTime: s(5),
      active: bool, notes: s(500), idemKey: s(120),
    },
    indexes: [k("i_company", "companyId"), u("u_idem", "idemKey")],
  },
  {
    id: "price_history",
    label: "Histórico de preços e custos",
    fields: { ...ctx, skuId: id(true), productId: id(), priceTableId: id(), field: s(40), oldValue: money, newValue: money, reason: s(300) },
    indexes: [k("i_sku", "skuId")],
  },
  {
    id: "supplier_products",
    label: "Produtos por fornecedor",
    fields: {
      ...ctx, supplierId: id(true), skuId: id(true), supplierCode: s(60), supplierDescription: s(250), conversionFactor: qty,
      lastCost: money, lastPurchaseAt: dt, leadTimeDays: int, minQty: qty, multiple: qty, preferred: bool,
    },
    indexes: [k("i_supplier", "supplierId"), k("i_sku", "skuId"), u("u_pair", "supplierId", "skuId")],
  },
  {
    id: "product_imports",
    label: "Importações (produtos, cadastros e saldos)",
    fields: {
      ...ctx, number: int, fileName: s(250), mode: s(20), matchBy: s(20), mapping: json, status: s(20), totals: json,
      results: json, idemKey: s(120), finishedAt: dt,
      // tipo da importação de cadastros e saldos (PLA-19): customers | suppliers | stock | receivables | payables; ausente = produtos
      kind: s(30),
    },
    indexes: [k("i_company", "companyId"), u("u_idem", "idemKey")],
  },

  // ───────────────────────────── Estoque
  {
    id: "warehouses",
    label: "Depósitos",
    fields: {
      ...ctx, code: s(20), name: s(120, true), kind: s(20), isDefault: bool, status: s(20),
      // §39: finalidade (sale | storage | consumption; ausente = venda nos "available" e avarias nos "damaged"),
      // ordem de baixa da venda com complemento (menor primeiro) e observações
      purpose: s(20), salePriority: int, notes: s(500),
    },
    indexes: [k("i_branch", "branchId")],
  },
  {
    id: "stock_balances",
    label: "Saldos de estoque",
    fields: {
      ...ctx, warehouseId: id(true), skuId: id(true), productId: id(), physical: qty, reserved: qty, inTransit: qty,
      avgCost: money, minQty: qty, maxQty: qty, safetyQty: qty, reorderMultiple: qty, seq: int, lastMovementAt: dt,
      location: s(60),
      // saldo por lote (EST-02): [{ lot, expiry, mfg, qty }] alterado só pelo movimento, na mesma transação do físico
      lots: json,
    },
    indexes: [u("u_wh_sku", "warehouseId", "skuId"), k("i_sku", "skuId"), k("i_branch", "branchId")],
  },
  {
    id: "stock_movements",
    label: "Movimentos de estoque",
    fields: {
      ...ctx, balanceId: id(true), warehouseId: id(true), skuId: id(true), productId: id(), type: s(30, true), qty: qty,
      balanceBefore: qty, balanceAfter: qty, unitCost: money, totalCost: money, avgCostAfter: money, seq: int,
      originType: s(40), originId: id(), operationId: id(), reason: s(300), occurredAt: dt, idemKey: s(120, true),
      lot: s(60), lotExpiry: date, documentRef: s(120), notes: s(500),
      // divisão por lote do movimento (produto com controle de lote) e saída que esta entrada desfaz (devolução/estorno)
      lots: json, sourceMovementId: id(),
    },
    indexes: [u("u_seq", "balanceId", "seq"), u("u_idem", "idemKey"), k("i_sku", "skuId"), k("i_origin", "originType", "originId"), k("i_branch_date", "branchId", "occurredAt"), k("i_source", "sourceMovementId")],
  },
  {
    id: "stock_reservations",
    label: "Reservas de estoque",
    fields: { ...ctx, warehouseId: id(true), skuId: id(true), qty: qty, originType: s(40), originId: id(), status: s(20), idemKey: s(120) },
    indexes: [k("i_origin", "originType", "originId"), u("u_idem", "idemKey")],
  },
  {
    id: "transfers",
    label: "Transferências",
    fields: {
      ...ctx, number: int, fromBranchId: id(true), toBranchId: id(true), fromWarehouseId: id(), toWarehouseId: id(),
      status: s(20), items: json, responsibleId: id(), notes: txt, separatedAt: dt, shippedAt: dt, receivedAt: dt,
      cancelledAt: dt, divergences: json, documentRef: s(200),
      receipts: json, returnedAt: dt, shippedBy: id(), receivedBy: id(), totalCost: money, cancelReason: s(500),
      expectedAt: date,
      // §39: "warehouse" = transferência imediata entre depósitos da mesma filial (ausente = entre filiais)
      kind: s(20), reason: s(500),
    },
    indexes: [k("i_from", "fromBranchId"), k("i_to", "toBranchId")],
  },
  {
    id: "inventories",
    label: "Inventários",
    fields: {
      ...ctx, number: int, warehouseId: id(true), scope: s(20), categoryId: id(), location: s(120), status: s(20),
      baseAt: dt, startedAt: dt, completedAt: dt, completedBy: id(), method: s(40), summary: json, notes: txt,
      closingAt: dt, cancelledAt: dt, cancelReason: s(500), itemsCount: int, code: s(30), responsibleId: id(),
      // escopo "skus" (contagem cíclica, 10.25): itens escolhidos
      skuIds: json,
    },
    indexes: [k("i_branch", "branchId")],
  },
  {
    id: "inventory_counts",
    label: "Contagens de inventário",
    fields: {
      ...ctx, inventoryId: id(true), skuId: id(true), productId: id(), baseQty: qty, countedQty: qty, recountQty: qty,
      counted: bool, movementsDuringCount: qty, expectedQty: qty, difference: qty, unitCost: money, differenceValue: money,
      note: s(500), countedBy: id(), countedAt: dt, adjustmentMovementId: id(),
      baseSeq: int, countSeq: int, recountAt: dt, recountBy: id(), finalQty: qty, location: s(60),
      // contagem por lote (produto com controle de lote): [{ lot, expiry, qty }] — a soma é a quantidade contada
      lotCounts: json,
    },
    indexes: [k("i_inventory", "inventoryId"), u("u_inv_sku", "inventoryId", "skuId")],
  },

  // ───────────────────────────── Vendas e caixa
  {
    id: "cash_sessions",
    label: "Sessões de caixa",
    fields: {
      ...ctx, terminalId: id(true), operatorId: id(true), status: s(20), number: int, openedAt: dt, openingFund: money,
      closedAt: dt, closedBy: id(), version: int, expected: json, counted: json, differences: json, justification: txt,
      checklist: json, history: json, peripheralsCheck: json, lockKey: s(120),
      // conferência cega: contagem registrada no servidor antes de revelar o previsto { version, counted, at, by }
      blindCount: json,
    },
    indexes: [k("i_terminal", "terminalId"), u("u_lock", "lockKey"), k("i_branch", "branchId")],
  },
  {
    id: "cash_movements",
    label: "Movimentos de caixa",
    fields: {
      ...ctx, sessionId: id(true), number: int, type: s(30, true), method: s(30), amount: money, reason: s(300),
      recipient: s(200), accountId: id(), saleId: id(), returnId: id(), occurredAt: dt, idemKey: s(120), notes: s(500),
      transferId: id(), sessionVersion: int, responsibleId: id(), approvedBy: id(),
      /** recebimento de parcela no PDV (type "receivable"): baixa do contas a receber que originou o movimento */
      settlementId: id(),
    },
    indexes: [k("i_session", "sessionId"), u("u_idem", "idemKey")],
  },
  {
    // fechamento consolidado do caixa (07.19): retrato de todas as sessões fechadas da filial no período, por forma de pagamento
    id: "cash_day_closings",
    label: "Fechamentos consolidados do caixa",
    fields: {
      ...ctx, periodFrom: date, periodTo: date, status: s(20), sessionIds: json, sessionVersions: json, sessionCount: int, byMethod: json, totals: json,
      difference: money, sessionsWithDiff: int, notes: s(500), closedBy: id(), closedAt: dt, revokedAt: dt, revokedBy: id(), revokeReason: s(300), lockKey: s(160),
    },
    indexes: [k("i_branch_period", "branchId", "periodFrom"), u("u_lock", "lockKey")],
  },
  {
    id: "carts",
    label: "Atendimentos / pré-vendas",
    fields: {
      ...ctx, terminalId: id(), operatorId: id(), status: s(20), name: s(120), customerId: id(), priceTableId: id(),
      items: json, globalDiscount: money, globalDiscountBps: int, surcharge: money, notes: s(500), saleId: id(), expiresAt: dt,
      payments: json, exchangeReturnId: id(), cpfOnInvoice: s(20), sellerId: id(), parkedAt: dt, cancelReason: s(300),
      customerName: s(200), total: money, itemsCount: int, revision: int, emitFiscal: bool,
      // nota escolhida no pagamento quando o estado não aceita NFC-e pelo valor ("nfe"); ausente = NFC-e
      noteModel: s(10),
      // orçamento/pedido importado no PDV (PDV-12): a venda concluída fatura o documento
      salesDocumentId: id(), salesDocumentLabel: s(120),
      // §44: itens já registrados removidos (produto, quantidade, valor, quem, quem autorizou, motivo), última inclusão por SKU
      // (exceção de N segundos para remover item recém-lançado) e quem autorizou o cancelamento
      removedItems: json, lastAddedAt: json, cancelledBy: id(), cancelApprovedBy: id(), cancelApprovedByName: s(200),
      // pré-venda de balcão (14.04): "counter" (sem terminal até o caixa retomar)
      origin: s(20),
    },
    indexes: [k("i_terminal", "terminalId", "status"), k("i_branch_status", "branchId", "status")],
  },
  {
    id: "sales",
    label: "Vendas",
    fields: {
      ...ctx, number: int, terminalId: id(), cashSessionId: id(), operatorId: id(), sellerId: id(), customerId: id(),
      customerSnapshot: json, origin: s(20), status: s(20), paymentStatus: s(20), fiscalStatus: s(20), fiscalDocumentId: id(),
      priceTableId: id(), itemsCount: int, subtotal: money, discountTotal: money, surchargeTotal: money, total: money,
      costTotal: money, paidTotal: money, changeAmount: money, returnedTotal: money, returnedCost: money, idemKey: s(120),
      cartId: id(), exchangeReturnId: id(), completedAt: dt, cancelledAt: dt, cancelReason: s(500), cancelledBy: id(),
      notes: txt, operationId: id(), effectsStatus: s(20), discountApprovedBy: id(),
      cancelEffectsStatus: s(20),
      // "Emitir NFC-e" desmarcada no caixa (§93): motivo e quem autorizou; ausente = não foi desmarcada (ou venda anterior à regra)
      noNoteReason: s(300), noNoteById: id(), noNoteByName: s(200),
      // "nfe": venda acima do limite da NFC-e no estado, documentada por NF-e; ausente = NFC-e
      noteModel: s(10),
      // pendências do cancelamento repassadas ao Financeiro (títulos com baixa mantidos): [{ titleId, number, message }]
      cancelPending: json,
      // documento comercial (orçamento/pedido) faturado por esta venda (PDV-12) — ausente = venda direta
      salesDocumentId: id(),
      // fidelidade (CAD-21): pontos acumulados pela venda e pontos já estornados (devolução/cancelamento)
      loyaltyPoints: int, loyaltyPointsReversed: int,
    },
    indexes: [u("u_idem", "idemKey"), k("i_branch_date", "branchId", "completedAt"), k("i_customer", "customerId"), k("i_session", "cashSessionId"), k("i_number", "companyId", "number"), k("i_sales_doc", "salesDocumentId")],
  },
  {
    // Documento comercial de venda (VEN-01/VEN-02): orçamento (type "quote") e pedido (type "order"). Não movimenta
    // estoque nem financeiro — a venda do PDV ou a NF-e que o fatura é que movimentam (ver src/domain/sales-documents.ts).
    id: "sales_documents",
    label: "Orçamentos e pedidos de venda",
    fields: {
      ...ctx, scopeKey: s(200, true), type: s(10, true), number: int, status: s(20), customerId: id(), customerSnapshot: json,
      sellerId: id(), priceTableId: id(), validUntil: date, deliveryDate: date, paymentTermId: id(), paymentNotes: s(300),
      notes: txt, internalNotes: txt, itemsCount: int, qtyTotal: qty, invoicedQtyTotal: qty, subtotal: money, itemDiscounts: money,
      globalDiscount: money, globalDiscountBps: int, discountTotal: money, surcharge: money, surchargeTotal: money, total: money,
      discountApprovedBy: id(), idemKey: s(120), searchText: s(1000), revision: int, shareToken: s(64),
      sourceQuoteId: id(), convertedOrderId: id(), convertedSaleId: id(), duplicatedFrom: id(),
      sentAt: dt, sentVia: s(20), approvedAt: dt, rejectedAt: dt, rejectReason: s(500), expiredAt: dt,
      cancelledAt: dt, cancelledBy: id(), cancelReason: s(500), invoicedAt: dt, lastBilledAt: dt,
      // reserva de estoque do pedido: "active" | "expired" | "released" | "none"; reserveUntil = fim da reserva
      warehouseId: id(), reservationStatus: s(20), reserveUntil: date, reservationShortage: json,
    },
    indexes: [u("u_scope", "scopeKey"), u("u_idem", "idemKey"), u("u_share", "shareToken"), k("i_status", "companyId", "type", "status"), k("i_customer", "customerId"), k("i_branch", "branchId", "type")],
  },
  {
    id: "sales_document_items",
    label: "Itens de orçamentos e pedidos de venda",
    fields: {
      ...ctx, documentId: id(true), seq: int, skuId: id(true), productId: id(), sku: s(60), description: s(250), unitCode: s(10),
      qty: qty, listPrice: money, unitPrice: money, grossTotal: money, itemDiscount: money, itemSurcharge: money, globalDiscount: money,
      surcharge: money, total: money, invoicedQty: qty, service: bool, maxDiscountBps: int, wholesale: bool,
    },
    indexes: [k("i_document", "documentId"), k("i_sku", "skuId")],
  },
  {
    id: "sale_items",
    label: "Itens de venda",
    fields: {
      ...ctx, saleId: id(true), seq: int, skuId: id(true), productId: id(), sku: s(60), description: s(250), unitCode: s(10),
      qty: qty, unitPrice: money, grossTotal: money, itemDiscount: money, globalDiscount: money, surcharge: money,
      total: money, unitCost: money, costTotal: money, returnedQty: qty, warehouseId: id(), ncm: s(10), cfop: s(10),
      categoryId: id(), completedAt: dt,
      // kit (CAD-12): componentes baixados no lugar do kit [{ skuId, productId, sku, qty por unidade, unitCost }]
      components: json,
      // promoção aplicada (CAD-15): parte do itemDiscount que veio da regra — ausente = item sem promoção
      promoDiscount: money, promoId: id(), promoName: s(120),
      // lote escolhido no PDV (produto com controle de lote); ausente = FEFO automático
      lot: s(60),
      // §39: divisão da baixa por depósito [{ warehouseId, qty }] — só quando saiu de outro depósito além do terminal
      warehouseSplit: json,
    },
    indexes: [k("i_sale", "saleId"), k("i_sku", "skuId"), k("i_branch_date", "branchId", "completedAt")],
  },
  {
    id: "sale_payments",
    label: "Pagamentos de venda",
    fields: {
      ...ctx, saleId: id(true), seq: int, methodId: id(), methodKind: s(30, true), methodName: s(120), amount: money,
      received: money, change: money, installments: int, paymentTermId: id(), status: s(20), provider: s(40),
      providerRef: s(120), intentId: id(), nsu: s(60), authCode: s(60), cardBrand: s(40), feeAmount: money, netAmount: money,
      // FIN-24: taxa aplicada pela tabela por bandeira/parcelas do meio (ausente = taxa única do meio)
      feeBps: int, feeRule: s(120),
      settlementDate: date, confirmedAt: dt, manual: bool, voucherId: id(), titleId: id(), dueDates: json,
      refundedAt: dt, refundMessage: s(500), toVerify: bool,
      // resgate de pontos de fidelidade (CAD-21, methodKind "loyalty"): pontos consumidos
      loyaltyPoints: int,
    },
    indexes: [k("i_sale", "saleId")],
  },
  {
    id: "payment_intents",
    label: "Cobranças Pix/cartão",
    fields: {
      ...ctx, provider: s(40), kind: s(20), amount: money, status: s(20), reference: s(120, true), providerId: s(120),
      qrCode: txt, qrCodeImage: txt, expiresAt: dt, cartId: id(), saleId: id(), attempts: int, lastCheckedAt: dt,
      raw: json, errorMessage: s(500), isSimulated: bool, confirmedVia: s(20),
      cancelRequestedAt: dt, cancelConfirmedAt: dt, refundRequestedAt: dt, refundedAt: dt,
    },
    indexes: [u("u_ref", "reference"), k("i_cart", "cartId")],
  },
  {
    id: "returns",
    label: "Devoluções e trocas",
    fields: {
      ...ctx, number: int, saleId: id(true), customerId: id(), kind: s(20), status: s(20), reason: s(300),
      compensation: s(20), itemsTotal: money, costTotal: money, refundMethod: s(30), refundAccountId: id(),
      creditVoucherId: id(), exchangeSaleId: id(), difference: money, fiscalDocumentId: id(), idemKey: s(120),
      completedAt: dt, notes: txt, cashSessionId: id(),
      // linhas devolvidas (fonte do saldo devolvível), abatimento do título a prazo e valor compensado (vale/reembolso)
      lines: json, abatedAmount: money, compensatedAmount: money, effectsStatus: s(20), confirmedBy: id(), confirmationRef: s(120),
      // §44: devolução acima do valor máximo autorizada por gerente/supervisor (login e senha no ato)
      approvedById: id(), approvedByName: s(200),
    },
    indexes: [k("i_sale", "saleId"), u("u_idem", "idemKey")],
  },
  {
    id: "return_items",
    label: "Itens devolvidos",
    fields: {
      ...ctx, returnId: id(true), saleId: id(), saleItemId: id(true), skuId: id(true), qty: qty, condition: s(20),
      warehouseId: id(), unitPrice: money, total: money, unitCost: money, costTotal: money, completedAt: dt, reason: s(300),
    },
    indexes: [k("i_return", "returnId"), k("i_sale_item", "saleItemId"), k("i_sku", "skuId")],
  },
  {
    id: "credit_vouchers",
    label: "Vales-crédito",
    fields: {
      ...ctx, customerId: id(), code: s(30, true), originalAmount: money, balance: money, status: s(20), returnId: id(),
      expiresAt: date, seq: int,
      // "credit" (ausente) = vale-crédito em centavos; "loyalty" = pontos de fidelidade (originalAmount/balance em PONTOS),
      // um registro por venda que acumulou (saleId), com validade própria (CAD-21)
      kind: s(20), saleId: id(),
    },
    indexes: [u("u_code", "code"), k("i_customer", "customerId")],
  },
  {
    id: "credit_voucher_moves",
    label: "Movimentos de vale-crédito",
    fields: { ...ctx, voucherId: id(true), seq: int, kind: s(20), amount: money, balanceAfter: money, saleId: id(), returnId: id(), idemKey: s(120) },
    indexes: [k("i_voucher", "voucherId"), u("u_idem", "idemKey")],
  },

  // ───────────────────────────── Financeiro
  {
    id: "financial_accounts",
    label: "Contas financeiras",
    fields: {
      ...ctx, name: s(120, true), kind: s(30), bankCode: s(10), agency: s(20), accountNumber: s(30), initialBalance: money,
      initialBalanceDate: date, balance: money, seq: int, active: bool, pixKey: s(120),
      // conta contábil (código reduzido) do caixa/banco na exportação de lançamentos (CTB-02 — Domínio); opcional
      accountingCode: s(40),
    },
    indexes: [k("i_company", "companyId")],
  },
  {
    id: "account_entries",
    label: "Lançamentos em conta",
    fields: {
      ...ctx, accountId: id(true), seq: int, date: date, amount: money, balanceAfter: money, kind: s(30),
      description: s(300), titleId: id(), installmentId: id(), settlementId: id(), transferId: id(), categoryId: id(),
      costCenterId: id(), reconciled: bool, reconciliationId: id(), reversalOf: id(), reversedBy: id(), operationId: id(),
      originType: s(40), originId: id(), idemKey: s(120, true),
    },
    indexes: [u("u_seq", "accountId", "seq"), u("u_idem", "idemKey"), k("i_account_date", "accountId", "date"), k("i_company_date", "companyId", "date")],
  },
  {
    id: "payment_methods",
    label: "Meios de pagamento",
    fields: {
      ...ctx, name: s(120, true), kind: s(30, true), accountId: id(), feeBps: int, settlementDays: int, allowsChange: bool,
      requiresCustomer: bool, integrationId: id(), maxInstallments: int, active: bool, sortOrder: int, availablePdv: bool,
      // FIN-24: taxa e prazo por bandeira × nº de parcelas ([{ brand, minInstallments, maxInstallments, feeBps, settlementDays }]);
      // ausente/vazia = taxa e prazo únicos do meio (feeBps/settlementDays)
      feeTable: json,
    },
    indexes: [k("i_company", "companyId")],
  },
  {
    id: "payment_terms",
    label: "Condições de pagamento",
    fields: { ...ctx, name: s(120, true), installments: int, firstDueDays: int, intervalDays: int, interestBps: int, active: bool, kind: s(20) },
    indexes: [k("i_company", "companyId")],
  },
  {
    // políticas comerciais (06.23): desconto máximo, formas de pagamento aceitas e pedido mínimo; vinculadas ao cliente
    id: "commercial_policies",
    label: "Políticas comerciais",
    fields: { ...ctx, name: s(120, true), maxDiscountBps: int, allowedMethodKinds: strings, minTotal: money, notes: s(500), active: bool },
    indexes: [k("i_company", "companyId")],
  },
  {
    // link da nota fiscal para o cliente (13.09): só o hash do token; validade e revogação
    id: "fiscal_doc_links",
    label: "Links de documento fiscal",
    fields: { ...ctx, fiscalDocumentId: id(true), saleId: id(), tokenHash: s(80, true), expiresAt: dt, revokedAt: dt, revokedBy: id(), views: int, lastViewAt: dt },
    indexes: [u("u_token", "tokenHash"), k("i_doc", "fiscalDocumentId")],
  },
  {
    // consentimentos do cliente (24.22): aceite/recusa por finalidade e canal; vale o mais recente; nada é apagado
    id: "customer_consents",
    label: "Consentimentos de clientes",
    fields: { ...ctx, customerId: id(true), purpose: s(30, true), channel: s(20, true), granted: bool, source: s(30), note: s(300), at: dt, userId: id() },
    indexes: [k("i_customer", "companyId", "customerId")],
  },
  {
    // régua de cobrança (38.01): uma por empresa (id determinístico)
    id: "collection_rules",
    label: "Régua de cobrança",
    fields: { ...ctx, active: bool, steps: json, consentMode: s(20), emailSubject: s(150), emailMessage: s(1000), updatedBy: id() },
    indexes: [k("i_company", "companyId")],
  },
  {
    // passos executados da régua (38.01): um por parcela × passo × canal (id determinístico = não repete)
    id: "collection_events",
    label: "Régua de cobrança — envios",
    fields: { ...ctx, installmentId: id(true), titleId: id(), customerId: id(), step: int, channel: s(20), status: s(20), message: s(200), at: dt, refDate: date },
    indexes: [k("i_company_at", "companyId", "at"), k("i_installment", "installmentId")],
  },
  {
    // marcas de rotinas de manutenção que rodam uma única vez no sistema (id fixo = não repete)
    id: "maintenance_markers",
    label: "Manutenção — execuções únicas",
    fields: { key: s(80, true), startedAt: dt, finishedAt: dt, result: json },
    indexes: [],
  },
  {
    // notas emitidas contra a empresa (03.03) e manifestação do destinatário (03.04): só o resumo — o XML não é guardado aqui
    id: "dfe_documents",
    label: "Notas recebidas (DF-e)",
    fields: { ...ctx, accessKey: s(44, true), emitterDoc: s(14), emitterName: s(150), issuedAt: dt, total: money, situation: s(20), providerManifest: s(20), version: int, fetchedAt: dt, manifest: s(20), manifestAt: dt, manifestBy: id(), manifestProtocol: s(60), manifestError: s(300), manifestJustification: s(255), receiptId: id(),
      // etapa 8, item 3 (direto na SEFAZ): de onde veio (sefaz|focus), ambiente, NSU, data da autorização (prazos), XML completo e prova da manifestação
      source: s(10), environment: s(20), nsu: s(15), authorizedAt: dt, xmlFileId: id(), xmlAt: dt, manifestFileId: id() },
    indexes: [k("i_company_branch", "companyId", "branchId")],
  },
  {
    // retorno das remessas (04.08): um por NF-e de remessa (id determinístico); desfazer só marca, nada é apagado
    id: "shipment_returns",
    label: "Remessas — retorno",
    fields: { ...ctx, documentId: id(true), returnedAt: dt, returnKey: s(44), note: s(300), userId: id(), at: dt, revokedAt: dt, revokedBy: id(), revokeReason: s(300) },
    indexes: [k("i_company_branch", "companyId", "branchId"), k("i_doc", "documentId")],
  },
  {
    id: "fin_categories",
    label: "Categorias financeiras",
    // FIN-19: plano de contas — código (classificação), nível na hierarquia (1 = raiz, até 6); accountingCode: conta contábil
    // (código reduzido) usada também na exportação de lançamentos (CTB-02 — Domínio); opcionais
    fields: { ...ctx, name: s(120, true), type: s(20, true), parentId: id(), dreGroup: s(60), active: bool, code: s(20), level: int, accountingCode: s(40) },
    indexes: [k("i_company", "companyId")],
  },
  // FIN-19: centros de custo em até 3 níveis (parentId/level)
  { id: "cost_centers", label: "Centros de custo", fields: { ...ctx, name: s(120, true), code: s(20), active: bool, parentId: id(), level: int }, indexes: [k("i_company", "companyId")] },
  {
    id: "titles",
    label: "Títulos",
    fields: {
      ...ctx, kind: s(20, true), number: int, partyType: s(20), partyId: id(), partyName: s(200), description: s(300),
      documentNumber: s(60), originType: s(40), originId: id(), operationId: id(), issueDate: date, competenceDate: date,
      categoryId: id(), costCenterId: id(), total: money, balance: money, installmentsCount: int, status: s(20),
      approvalStatus: s(20), approvedBy: id(), approvedAt: dt, attachments: json, notes: txt, idemKey: s(120),
      // fechamento de comissão (originType "commission"): memória de cálculo por venda/devolução/recebimento
      commissionDetail: json,
      // §40 — conta a pagar de entrada com nota a confirmar: provisional = valor provisório até a nota; forecast = entrada
      // ainda PREVISTA (data futura): entra no fluxo de caixa previsto e não pode ser baixada
      provisional: bool, forecast: bool,
      // 18.28 — rateio entre centros de custo ([{ costCenterId, bps }], soma 100%); ausente = centro de custo do título
      allocations: json,
    },
    indexes: [u("u_idem", "idemKey"), k("i_kind", "companyId", "kind"), k("i_origin", "originType", "originId"), k("i_party", "partyId")],
  },
  // 18.07 — modelo de cobrança recorrente (gera um título por mês, id determinístico: nunca duplica)
  {
    id: "recurring_titles",
    label: "Cobranças recorrentes",
    fields: {
      ...ctx, kind: s(20, true), partyType: s(20), partyId: id(), partyName: s(200), description: s(300), amount: money, dueDay: int,
      startMonth: s(7), endMonth: s(7), categoryId: id(), costCenterId: id(), methodKind: s(30), active: bool, lastMonth: s(7), generatedCount: int,
    },
    indexes: [k("i_company", "companyId")],
  },
  // 18.32 — empréstimos e financiamentos (tabela Price/SAC; títulos de amortização e de juros)
  {
    id: "loans",
    label: "Empréstimos e financiamentos",
    fields: {
      ...ctx, lender: s(200), description: s(300), principal: money, monthlyRateBps: int, months: int, system: s(10), firstDue: date, contractDate: date,
      schedule: json, interestTotal: money, titleIds: json, accountId: id(), entryId: id(), status: s(20), idemKey: s(160),
    },
    indexes: [k("i_company", "companyId"), u("u_idem", "idemKey")],
  },
  // 18.30 — orçamento anual por categoria (12 valores mensais)
  {
    id: "finance_budgets",
    label: "Orçamento financeiro",
    fields: { ...ctx, year: int, categoryId: id(true), months: json, total: money, updatedBy: id() },
    indexes: [k("i_company_year", "companyId", "year")],
  },
  {
    id: "installments",
    label: "Parcelas",
    fields: {
      ...ctx, titleId: id(true), kind: s(20, true), number: int, dueDate: date, competenceDate: date, amount: money,
      interest: money, fine: money, discount: money, paid: money, balance: money, status: s(20), seq: int,
      partyId: id(), partyName: s(200), categoryId: id(), costCenterId: id(), lastSettlementAt: date, methodKind: s(30),
      description: s(300), ourNumber: s(40),
    },
    indexes: [k("i_title", "titleId"), k("i_due", "companyId", "kind", "dueDate"), k("i_party", "partyId")],
  },
  {
    id: "settlements",
    label: "Baixas",
    fields: {
      ...ctx, installmentId: id(true), titleId: id(true), kind: s(20), seq: int, date: date, principal: money,
      interest: money, fine: money, discount: money, fee: money, total: money, methodId: id(), methodKind: s(30),
      accountId: id(), accountEntryId: id(), reference: s(120), notes: s(500), attachmentFileId: id(), status: s(20),
      reversedAt: dt, reversedBy: id(), reversalReason: s(300), operationId: id(), idemKey: s(120, true),
    },
    indexes: [u("u_seq", "installmentId", "seq"), u("u_idem", "idemKey"), k("i_title", "titleId"), k("i_date", "companyId", "date")],
  },
  {
    id: "fin_transfers",
    label: "Transferências entre contas",
    fields: { ...ctx, fromAccountId: id(true), toAccountId: id(true), amount: money, date: date, description: s(300), status: s(20), idemKey: s(120) },
    indexes: [u("u_idem", "idemKey")],
  },
  {
    id: "bank_imports",
    label: "Importações de extrato/retorno",
    fields: {
      ...ctx, accountId: id(true), format: s(20), fileName: s(200), fileId: id(), fileHash: s(80), bankCode: s(10),
      layoutVersion: s(40), kind: s(30), status: s(20), summary: json, lineResults: json, scopeKey: s(200),
    },
    indexes: [u("u_scope", "scopeKey"), k("i_account", "accountId")],
  },
  {
    id: "bank_transactions",
    label: "Transações bancárias",
    fields: {
      ...ctx, accountId: id(true), importId: id(), uniqueKey: s(200, true), externalId: s(120), date: date, amount: money,
      description: s(300), docNumber: s(60), kind: s(30), cnabOccurrence: s(10), cnabOccurrenceText: s(200),
      ourNumber: s(40), yourNumber: s(40), status: s(20), reconciliationId: id(), installmentId: id(), feeAmount: money,
      lineNo: int, bankCode: s(10), dueDate: date, creditDate: date, paidAmount: money, interestAmount: money, discountAmount: money,
      payerName: s(200), settlementId: id(), notes: s(500),
    },
    indexes: [u("u_key", "uniqueKey"), k("i_account_date", "accountId", "date"), k("i_import", "importId")],
  },
  {
    id: "reconciliations",
    label: "Conciliações",
    fields: {
      ...ctx, accountId: id(true), status: s(20), bankTxIds: strings, entryIds: strings, allocations: json, difference: money,
      feeEntryId: id(), undoneAt: dt, undoneBy: id(), notes: s(500), kind: s(20), undoReason: s(300),
    },
    indexes: [k("i_account", "accountId")],
  },
  {
    // trava de concorrência: um extrato/lançamento só participa de UMA conciliação ativa (id determinístico por alvo)
    id: "reconciliation_links",
    label: "Vínculos de conciliação",
    fields: { ...ctx, accountId: id(true), reconciliationId: id(true), targetType: s(20, true), targetId: id(true), amount: money },
    indexes: [k("i_recon", "reconciliationId"), k("i_target", "targetId")],
  },

  // ───────────────────────────── Compras
  {
    id: "quotations",
    label: "Cotações",
    fields: {
      ...ctx, number: int, title: s(200), origin: s(30), originId: id(), status: s(20), items: json, supplierIds: strings,
      selection: json, selectionMode: s(20), responseDue: date, notes: txt, ordersCreated: bool, closedAt: dt,
    },
    indexes: [k("i_company", "companyId")],
  },
  {
    id: "quotation_proposals",
    label: "Propostas de fornecedores",
    fields: {
      ...ctx, quotationId: id(true), supplierId: id(true), items: json, freight: money, leadTimeDays: int, paymentTermId: id(),
      paymentTermsText: s(200), minOrderValue: money, validUntil: date, notes: s(500), status: s(20), receivedAt: dt,
      version: int, source: s(20),
    },
    indexes: [k("i_quotation", "quotationId"), u("u_pair", "quotationId", "supplierId")],
  },
  {
    id: "purchase_orders",
    label: "Pedidos de compra",
    fields: {
      ...ctx, number: int, supplierId: id(true), supplierSnapshot: json, warehouseId: id(), status: s(20), revision: int,
      expectedDate: date, subtotal: money, discountTotal: money, freight: money, otherExpenses: money, total: money,
      paymentTermId: id(), paymentTermsText: s(200), installmentsPlan: json, notes: txt, origin: s(30), originId: id(),
      quotationId: id(), requestId: id(), approvedAt: dt, approvedRevision: int, sentAt: dt, sentMethod: s(30),
      receivedValue: money, cancelledAt: dt, rejectReason: s(500), idemKey: s(120),
      proposalRef: json, originData: json, sentInfo: json, searchText: s(1000),
      purpose: s(200), buyerId: id(), paymentMethodId: id(), costCenterId: id(), insurance: money, ipiTotal: money,
      // §44: registro opcional "Em trânsito" (despacho, transportadora, rastreio, previsão de entrega) entre enviado e recebido
      transitAt: dt, transitInfo: json,
    },
    indexes: [k("i_supplier", "supplierId"), k("i_status", "companyId", "status"), u("u_idem", "idemKey")],
  },
  {
    id: "purchase_order_items",
    label: "Itens de pedido de compra",
    fields: {
      ...ctx, orderId: id(true), seq: int, skuId: id(true), productId: id(), description: s(250), unitCode: s(10), qty: qty,
      unitCost: money, discount: money, total: money, receivedQty: qty, supplierCode: s(60), ipi: money,
    },
    indexes: [k("i_order", "orderId"), k("i_sku", "skuId")],
  },
  {
    id: "purchase_order_revisions",
    label: "Revisões de pedido",
    fields: { ...ctx, orderId: id(true), revision: int, snapshot: json, reason: s(500), requiresReview: bool },
    indexes: [k("i_order", "orderId")],
  },
  {
    id: "purchase_requests",
    label: "Solicitações de compra",
    fields: {
      ...ctx, number: int, requesterId: id(), origin: s(30), originId: id(), orderIds: strings, total: money, freight: money,
      status: s(20), currentStep: int, steps: json, policySnapshot: json, validUntil: date, revision: int, notes: txt,
      decidedAt: dt, quotationId: id(), warnings: json,
      decisionSeq: int,
    },
    indexes: [k("i_status", "companyId", "status")],
  },
  {
    id: "approval_policies",
    label: "Políticas de aprovação",
    fields: {
      ...ctx, name: s(120, true), active: bool, rules: json, autoApproveBelow: money, allowSelfApproval: bool,
      expiredProposalAction: s(20), reviewOnRevision: s(20),
    },
    indexes: [k("i_company", "companyId")],
  },
  {
    id: "approval_decisions",
    label: "Decisões de aprovação",
    fields: { ...ctx, requestId: id(true), step: int, stepName: s(120), decision: s(20), note: txt, revision: int, revokedAt: dt, revokedBy: id(), revokeReason: s(300) },
    indexes: [k("i_request", "requestId")],
  },
  {
    id: "receipts",
    label: "Recebimentos de mercadoria",
    fields: {
      ...ctx, number: int, warehouseId: id(), supplierId: id(), orderIds: strings, nfeKey: s(60), nfeNumber: s(20),
      nfeSeries: s(5), nfeIssueDate: dt, xmlFileId: id(), xmlHash: s(80), status: s(20), items: json, productsTotal: money,
      freight: money, otherExpenses: money, discount: money, total: money, invoicedTotal: money, paymentTermId: id(),
      installments: json, payableTitleId: id(), confirmedAt: dt, divergences: json, notes: txt, scopeKey: s(200),
      dueTotal: money, emitter: json, differenceAction: s(30), searchText: s(1000), confirmedBy: id(),
      entryCfop: s(10), categoryId: id(), costCenterId: id(), paymentMethodId: id(), effects: json,
      orderCharges: json,
      // origem da entrada (xml | manual) e vínculo com pedido (with_order | without_order) — COM-03
      origin: s(20), orderLink: s(20),
      // precificação após a entrada (COM-07): ausente = pendente quando o recebimento está confirmado
      pricingStatus: s(20), pricedAt: dt, pricedBy: id(),
      // FIS-24: tipo da entrada — ausente = mercadoria (estoque); "no_stock" = nota de entrada sem estoque (serviço
      // tomado, uso e consumo, despesa com nota), escriturada no livro de entradas e com conta a pagar
      entryKind: s(20),
      // COM-10: frete de CT-e de entrada rateado no custo (total) e CT-e vinculados [{ cteId, key, number, amount, mode }]
      cteFreight: money, cteLinks: json,
      // §40 — entrada com nota a confirmar: estado documental (ausente = recebimento comum; "pending_invoice" = aguardando
      // a nota do fornecedor; "confirmed" = nota confirmada depois da entrada), data/hora da entrada (futura = prevista,
      // status "scheduled"), prazo para a nota e confirmação (quem/quando e memória da comparação nota × entrada)
      documentStatus: s(20), entryAt: dt, invoiceDueAt: date, invoiceConfirmedAt: dt, invoiceConfirmedBy: id(), invoiceConfirmation: json,
    },
    indexes: [u("u_scope", "scopeKey"), k("i_supplier", "supplierId")],
  },
  {
    // COM-10 — CT-e de entrada (frete de compra) vinculado a recebimentos. Documento de terceiro: NÃO vai para
    // fiscal_documents (que guarda só documentos emitidos pela empresa — ver docs/evolucao/inventario-fiscal-documents.md)
    id: "inbound_ctes",
    label: "CT-e de entrada (frete de compra)",
    fields: {
      ...ctx, number: int, cteKey: s(60), cteNumber: s(20), cteSeries: s(5), issueDate: dt, scopeKey: s(200, true),
      carrierId: id(), emitter: json, tomador: json, cfop: s(10), entryCfop: s(10), total: money, received: money,
      icms: json, nfeKeys: strings, receiptIds: strings, allocations: json, xmlFileId: id(), xmlHash: s(80),
      payableTitleId: id(), status: s(20), environment: s(20), protocol: s(40), authorized: bool, notes: txt,
      searchText: s(1000), registeredAt: dt, paymentTermId: id(), categoryId: id(),
    },
    indexes: [u("u_scope", "scopeKey"), k("i_company", "companyId"), k("i_carrier", "carrierId")],
  },

  // ───────────────────────────── Fiscal
  {
    id: "fiscal_configs",
    label: "Configurações fiscais",
    fields: {
      ...ctx, scopeKey: s(200, true), provider: s(40), environment: s(20), tokenRef: s(120), nfeEnabled: bool, nfceEnabled: bool,
      // etapa 11: NOME da variável da chave de PRODUÇÃO da Focus NFe (opcional; vazio = a variável de sempre)
      tokenRefProducao: s(120),
      nfseEnabled: bool, nfeSeries: int, nfeNextNumber: int, nfceSeries: int, nfceNextNumber: int, nfseSeries: s(10),
      rpsNextNumber: int, nfseStandard: s(20), cscId: s(20), cscTokenRef: s(120), contingency: bool, contingencyReason: s(300),
      // etapa 9, item 2.4: QR Code da NFC-e na versão 2 (com CSC) só nesta filial e só em produção; desligado = versão 3
      nfceQrV2: bool,
      // contingência da NFC-e com QR Code (tpEmis 9, só SEFAZ direto); ausente/desligada = fila manual, como antes
      contingencyQr: bool,
      defaultPresence: s(2), defaultTaxGroupId: id(), certificate: json, lastTestAt: dt, lastTestResult: s(500),
      connectionStatus: s(30), validFrom: date, extra: json,
      nfeCancelHours: int, nfceCancelMinutes: int, defaultNature: s(120), simulateOutage: bool, contingencySince: dt,
      autoEmail: bool, checkAvailability: bool, approxTaxBps: int,
      // reforma tributária (FIS-19, opcionais): adesão aos grupos IBS/CBS/IS e data de início; ausente = sem adesão
      reformAdherence: bool, reformAdherenceFrom: date,
    },
    indexes: [u("u_scope", "scopeKey")],
  },
  {
    id: "tax_groups",
    label: "Grupos tributários",
    fields: {
      ...ctx, name: s(120, true), regime: s(20), cfopInternal: s(10), cfopInterstate: s(10), cfopReturn: s(10), cstCsosn: s(5),
      icmsRateBps: int, icmsBaseReductionBps: int, fcpRateBps: int, pisCst: s(5), pisRateBps: int, cofinsCst: s(5),
      cofinsRateBps: int, ipiCst: s(5), ipiRateBps: int, ipiEnq: s(3), validFrom: date, validTo: date, active: bool, notes: s(500),
      approxTaxBps: int,
      // reforma tributária (FIS-19, opcionais): CST e cClassTrib do IBS/CBS, alíquotas (IBS da UF, CBS, IS), redução de
      // alíquota (pRedAliq) e início da vigência dos grupos da reforma neste grupo; ausentes = grupo sem reforma
      ibsCbsCst: s(5), cClassTrib: s(10), ibsRateBps: int, cbsRateBps: int, isRateBps: int, ibsCbsRedBps: int, reformValidFrom: date,
      // tributação completa (FIS-12/FIS-16, Fase 7, opcionais — só com feature.tributacaoCompleta): MVA original e alíquota
      // interna da ST, redução da base da ST (CST 70), alíquotas por UF de destino ({UF: {internalBps, fcpBps, mvaAdjBps}})
      // e natureza de operação a que o grupo se destina (FIS-11/07 — chave da tabela de naturezas em settings)
      stMvaBps: int, stRateBps: int, stBaseReductionBps: int, ufRates: json, operationKey: s(40),
    },
    indexes: [k("i_company", "companyId")],
  },
  {
    id: "fiscal_documents",
    label: "Documentos fiscais",
    fields: {
      ...ctx, model: s(10, true), environment: s(20), provider: s(40), ref: s(120, true), series: s(10), number: int,
      accessKey: s(60), status: s(20), originType: s(40), originId: id(), operationId: id(), nature: s(120), purpose: s(20),
      operationType: s(20), recipient: json, items: json, totals: json, transport: json, payments: json, service: json,
      protocol: s(60), statusCode: s(20), statusMessage: txt, xmlFileId: id(), danfeUrl: s(500), xmlUrl: s(500),
      qrCodeUrl: txt, issuedAt: dt, authorizedAt: dt, cancelledAt: dt, attempts: int, lastAttemptAt: dt, isSimulated: bool,
      contingency: bool, total: money, recipientName: s(200), recipientDoc: s(20), terminalId: id(), operatorId: id(),
      rpsNumber: int, rpsSeries: s(10), verificationCode: s(60), correctionCount: int, nextCheckAt: dt,
      partyType: s(20), partyId: id(), effects: json, titleId: id(), cancelReason: s(500), cancelRequestedAt: dt,
      competenceDate: date, presence: s(2), lastEmailTo: s(200), exitAt: dt,
      // natureza de operação escolhida no assistente (FIS-11/07, opcional — chave da tabela de naturezas)
      operationKey: s(40),
      // etapa 10, item c: ambiente para onde a Focus NFe de fato enviou o documento (gravado no envio). Só nota com este
      // campo vale como prova de homologação pela Focus e dispara o aviso da primeira nota de produção.
      sentEnvironment: s(20),
    },
    indexes: [u("u_ref", "ref"), k("i_model_date", "companyId", "model", "issuedAt"), k("i_origin", "originType", "originId")],
  },
  {
    id: "fiscal_events",
    label: "Eventos fiscais",
    fields: { ...ctx, documentId: id(true), type: s(30), status: s(20), seq: int, message: txt, request: json, response: json, protocol: s(60), occurredAt: dt },
    indexes: [k("i_document", "documentId")],
  },
  {
    // Transporte (40.01): veículos próprios usados no MDF-e — tração e reboques; placa única por empresa
    id: "transport_vehicles",
    label: "Transporte — veículos",
    fields: {
      ...ctx, kind: s(20, true), plate: s(10, true), internalCode: s(10), renavam: s(11), tareKg: int, capacityKg: int, capacityM3: int,
      bodyType: s(2), cargoBody: s(2), uf: s(2), active: bool, notes: s(300), inactivatedAt: dt,
    },
    indexes: [k("i_company_plate", "companyId", "plate")],
  },
  {
    // Transporte (40.02): motoristas (CPF é dado pessoal: só no XML do MDF-e, nunca em auditoria/log)
    id: "transport_drivers",
    label: "Transporte — motoristas",
    fields: { ...ctx, name: s(60, true), cpf: s(11, true), license: s(11), phone: s(13), active: bool, inactivatedAt: dt },
    indexes: [k("i_company", "companyId")],
  },
  {
    // MDF-e (04.05/04.23): manifesto de carga própria, modal rodoviário — XML no arquivo do documento
    id: "mdfe_documents",
    label: "MDF-e — manifestos",
    fields: {
      ...ctx, status: s(20, true), provider: s(20), environment: s(20), isSimulated: bool, series: int, number: int, cMDF: s(8), accessKey: s(44),
      issuedAt: dt, authorizedAt: dt, protocol: s(20), statusCode: s(10), statusMessage: txt, attempts: int, lastAttemptAt: dt, qrCode: txt,
      ufStart: s(2), ufEnd: s(2), loading: json, route: json, vehicle: json, trailers: json, drivers: json, unloading: json, nfeCount: int,
      cargoValue: money, weightUnit: s(2), weight: int, insurance: json, seals: json, additionalInfo: txt, tripStartAt: dt, plate: s(10),
      xmlFileId: id(), sentFileId: id(), events: json, pendingEvent: json, cancelledAt: dt, cancelReason: s(255), closedAt: dt, close: json, discardedAt: dt,
      // transporte contratado (CIOT) e transportadora a partir de CT-e — fase 6
      tpEmit: s(1), tpTransp: s(1), antt: json, prodPred: json, ciot: json, cteCount: int,
    },
    indexes: [k("i_company_status", "companyId", "status"), k("i_key", "accessKey")],
  },
  {
    // MDF-e: eventos (cancelamento 110111, encerramento 110112, inclusão de condutor 110114)
    id: "mdfe_events",
    label: "MDF-e — eventos",
    fields: { ...ctx, documentId: id(true), type: s(6), seq: int, status: s(20), statusCode: s(10), message: txt, protocol: s(20), occurredAt: dt, xmlFileId: id(), detail: json },
    indexes: [k("i_document", "documentId")],
  },
  {
    // CT-e (04.04): conhecimento de transporte rodoviário emitido pela transportadora — XML no arquivo do documento
    id: "cte_documents",
    label: "CT-e — conhecimentos de transporte",
    fields: {
      ...ctx, status: s(20, true), provider: s(20), environment: s(20), isSimulated: bool, series: int, number: int, cCT: s(8), accessKey: s(44),
      issuedAt: dt, authorizedAt: dt, protocol: s(20), statusCode: s(10), statusMessage: txt, attempts: int, lastAttemptAt: dt, qrCode: txt,
      rntrc: s(8), cfop: s(4), natOp: s(60), start: json, end: json, sender: json, recipient: json, taker: s(1), takerId: id(), takerName: s(200),
      serviceTotal: money, receivable: money, components: json, icms: json, ibsCbs: json, cargoValue: money, product: s(60), measures: json,
      nfeKeys: json, dueDate: date, draftDay: date, observations: txt, receivableTitle: bool, titleId: id(), titleNote: txt,
      xmlFileId: id(), sentFileId: id(), sentFiles: json, burnedNumbers: json, events: json, pendingEvent: json, cancelledAt: dt, cancelReason: s(255), discardedAt: dt,
    },
    indexes: [k("i_company_status", "companyId", "status"), k("i_key", "accessKey")],
  },
  {
    // CT-e: eventos (cancelamento 110111)
    id: "cte_events",
    label: "CT-e — eventos",
    fields: { ...ctx, documentId: id(true), type: s(6), seq: int, status: s(20), statusCode: s(10), message: txt, protocol: s(20), occurredAt: dt, xmlFileId: id() },
    indexes: [k("i_document", "documentId")],
  },
  {
    // CIOT (ADD_ON “Geração de CIOT”): operação de transporte declarada na ANTT (serviço PEF). Dados bancários e chave
    // Pix ficam só aqui (vão no MDF-e, grupo infPag); nunca em auditoria nem log.
    id: "ciot_operations",
    label: "CIOT — operações de transporte",
    fields: {
      ...ctx, status: s(20, true), provider: s(20), environment: s(20), isSimulated: bool, type: int, operationId: s(12), ciot: s(12), verifier: s(4),
      protocol: s(20), notice: s(300), statusCode: s(10), statusMessage: txt, attempts: int, lastAttemptAt: dt, declaredAt: dt, confirmedAt: dt,
      contracted: json, carrier: json, contractorDoc: s(14), contractorRntrc: s(9), recipientDoc: s(14), freight: money, tripStart: date, tripEnd: date,
      vehicles: json, routes: json, cargo: json, payments: json, indicators: json, contingency: bool, contingencyReason: s(255), contingencyAt: dt, notes: s(500),
      rectifications: json, pendingEvent: json, close: json, closedAt: dt, cancelledAt: dt, cancelReason: s(500), cancelProtocol: s(20), discardedAt: dt,
    },
    indexes: [k("i_company_status", "companyId", "status"), k("i_operation", "companyId", "operationId")],
  },
  {
    id: "fiscal_obligations",
    label: "Obrigações fiscais",
    fields: {
      ...ctx, kind: s(30), name: s(120), period: s(7), dueDate: date, status: s(20), proofFileId: id(), deliveredAt: dt, notes: s(500), responsibleId: id(), recurrence: s(20),
      templateKey: s(60), scopeKey: s(200), receiptNumber: s(120), amount: money, exportFileId: id(), completedBy: id(),
    },
    indexes: [k("i_company", "companyId", "dueDate")],
  },
  {
    id: "fiscal_sim_state",
    label: "Simulação fiscal (estado do provedor simulado)",
    fields: { companyId: id(), ref: s(120, true), model: s(10), status: s(20), data: json },
    indexes: [u("u_ref", "ref")],
  },
  {
    // caminho SEFAZ direto: XML assinado, chave, ambiente e UF por referência — gravado antes do envio (idempotência)
    id: "fiscal_sefaz_state",
    label: "SEFAZ direto (estado de transmissão por referência)",
    fields: { ...ctx, ref: s(120, true), model: s(10), environment: s(20), uf: s(2), accessKey: s(44), status: s(20), data: json },
    indexes: [u("u_ref", "ref"), k("i_key", "accessKey")],
  },
  {
    // NFS-e Padrão Nacional direta (Sefin Nacional): DPS assinada e Id gravados antes do envio (idempotência), XML da NFS-e
    id: "fiscal_nfsen_state",
    label: "NFS-e nacional direta (estado de transmissão por referência)",
    fields: { ...ctx, ref: s(120, true), model: s(10), environment: s(20), dpsId: s(45), accessKey: s(50), status: s(20), data: json },
    indexes: [u("u_ref", "ref"), k("i_dps", "dpsId"), k("i_key", "accessKey")],
  },
  {
    // cofre fiscal: senha do certificado A1 e CSC cifrados (AES-256-GCM) por empresa/filial; o valor nunca volta à tela
    id: "fiscal_secrets",
    label: "Cofre fiscal (segredos cifrados)",
    fields: { ...ctx, scopeKey: s(200, true), kind: s(30, true), sealed: txt, sealedAt: dt, updatedBy: id() },
    indexes: [u("u_scope_kind", "scopeKey", "kind")],
  },

  // ───────────────────────────── Integrações, operação e suporte
  {
    id: "integrations",
    label: "Integrações",
    fields: {
      ...ctx, scopeKey: s(200, true), kind: s(30, true), provider: s(40), environment: s(20), config: json, secretRefs: json,
      status: s(30), lastTestAt: dt, lastTestMessage: s(1000), lastRunAt: dt, lastRunStatus: s(20), enabled: bool,
    },
    indexes: [u("u_scope", "scopeKey")],
  },
  {
    id: "integration_logs",
    label: "Execuções de integração",
    fields: { ...ctx, integrationId: id(), kind: s(30), action: s(60), status: s(20), message: txt, payload: json, durationMs: int, occurredAt: dt },
    indexes: [k("i_integration", "integrationId"), k("i_company_date", "companyId", "occurredAt")],
  },
  {
    id: "webhook_events",
    label: "Eventos recebidos",
    fields: { ...ctx, provider: s(40), externalId: s(200, true), payload: json, status: s(20), processedAt: dt, error: txt },
    indexes: [u("u_ext", "externalId")],
  },
  {
    id: "jobs",
    label: "Tarefas",
    fields: {
      companyId: id(), type: s(60, true), payload: json, status: s(20), runAt: dt, attempts: int, maxAttempts: int,
      lastError: txt, dedupeKey: s(200, true), lockedUntil: dt, result: json, finishedAt: dt, createdBy: id(),
    },
    indexes: [u("u_dedupe", "dedupeKey"), k("i_status_run", "status", "runAt"), k("i_status_lock", "status", "lockedUntil")],
  },
  {
    id: "operations",
    label: "Operações (idempotência)",
    fields: { companyId: id(), type: s(60), status: s(20), entityType: s(40), entityId: id(), error: txt, result: json, createdBy: id() },
  },
  {
    id: "notifications",
    label: "Notificações",
    fields: {
      ...ctx, userId: id(true), type: s(40), priority: s(20), title: s(200), body: txt, link: s(300), originType: s(40),
      originId: id(), occurrenceKey: s(200), occurrenceStatus: s(20), responsibleName: s(200), readAt: dt, archivedAt: dt,
      dedupeKey: s(200, true),
    },
    indexes: [u("u_dedupe", "dedupeKey"), k("i_user", "userId", "readAt"), k("i_occ", "occurrenceKey")],
  },
  {
    id: "audit_logs",
    label: "Histórico e auditoria",
    fields: {
      companyId: id(), branchId: id(), userId: id(), userName: s(200), module: s(40), action: s(60), entityType: s(40),
      entityId: id(), summary: s(500), before: json, after: json, reason: s(500), result: s(20), ip: s(60),
      occurredAt: dt, operationId: id(), related: strings, userRole: s(120),
    },
    indexes: [k("i_company_date", "companyId", "occurredAt"), k("i_entity", "entityType", "entityId")],
  },
  {
    id: "tickets",
    label: "Chamados",
    fields: { ...ctx, number: int, userId: id(), category: s(40), priority: s(20), subject: s(200), status: s(20), context: json, assigneeId: id(), externalRef: s(120), externalStatus: s(40), lastMessageAt: dt, resolvedAt: dt },
    indexes: [k("i_company", "companyId")],
  },
  {
    id: "ticket_messages",
    label: "Mensagens de chamado",
    fields: { ...ctx, ticketId: id(true), userId: id(), userName: s(200), body: txt, attachments: json, internal: bool },
    indexes: [k("i_ticket", "ticketId")],
  },
  {
    id: "help_articles",
    label: "Artigos de ajuda",
    fields: { companyId: id(), area: s(60), title: s(200, true), slug: s(120, true), body: txt, tags: strings, contextRoutes: strings, published: bool, summary: s(300) },
    indexes: [u("u_slug", "slug")],
  },
  {
    id: "backups",
    label: "Backups",
    fields: {
      ...ctx, number: int, kind: s(20), scope: json, status: s(20), fileId: id(), sizeBytes: int, checksum: s(100), counts: json,
      startedAt: dt, finishedAt: dt, verifiedAt: dt, verifyResult: json, error: txt, retentionUntil: date,
    },
    indexes: [k("i_company", "companyId")],
  },
  {
    id: "restore_jobs",
    label: "Restaurações",
    fields: { ...ctx, backupId: id(true), target: s(30), status: s(20), preview: json, result: json, startedAt: dt, finishedAt: dt, error: txt },
  },
  // ───────────────────────────── Gestão contábil (escritório → carteira de clientes)
  {
    id: "accounting_clients",
    label: "Clientes contábeis",
    fields: {
      ...ctx, code: s(30), personType: s(2, true), doc: s(20), name: s(200, true), tradeName: s(200), email: s(200), phone: s(40),
      ie: s(30), im: s(30), regime: s(20), crt: s(2), cnae: s(20), cnaes: strings, legalNature: s(120), size: s(40),
      openedAt: date, rfbStatus: s(60), rfbCheckedAt: dt, docLookup: json, address: json, cityName: s(120), uf: s(2),
      status: s(20, true), onboardedAt: date, serviceStartAt: date, endedAt: date, endReason: s(300),
      services: strings, groupId: id(), responsibleUserId: id(), employeesCount: int, monthlyDocs: int, monthlyEntries: int,
      systems: json, commPrefs: json, tags: strings, notes: txt, searchText: s(1000),
      // vínculo com a empresa que usa o ERP (consentido pelo administrador dela)
      linkedCompanyId: id(), linkStatus: s(20), linkCodeHash: s(128), linkCodeExpiresAt: dt, linkedAt: dt, linkedBy: id(), linkRequestedBy: id(),
    },
    indexes: [k("i_company", "companyId"), u("u_doc", "companyId", "doc"), k("i_linked", "linkedCompanyId"), k("i_code", "linkCodeHash"), k("i_status", "companyId", "status")],
  },
  {
    id: "accounting_client_people",
    label: "Pessoas do cliente contábil",
    fields: {
      ...ctx, clientId: id(true), kind: s(30, true), name: s(200, true), doc: s(20), qualification: s(120), shareBps: int,
      email: s(200), phone: s(40), department: s(40), isPrimary: bool, startAt: date, endAt: date, notes: s(500), active: bool,
    },
    indexes: [k("i_client", "clientId")],
  },
  {
    id: "accounting_client_establishments",
    label: "Estabelecimentos do cliente contábil",
    fields: {
      ...ctx, clientId: id(true), kind: s(20, true), name: s(200), cnpj: s(20), ie: s(30), im: s(30), uf: s(2), cityName: s(120),
      cityCode: s(10), address: json, status: s(20), linkedBranchId: id(), notes: s(500),
    },
    indexes: [k("i_client", "clientId")],
  },
  {
    id: "accounting_client_regimes",
    label: "Histórico de regime tributário",
    fields: { ...ctx, clientId: id(true), regime: s(20, true), crt: s(2), validFrom: date, validTo: date, reason: s(300), source: s(120) },
    indexes: [k("i_client", "clientId", "validFrom")],
  },
  {
    id: "accounting_client_groups",
    label: "Grupos de clientes",
    fields: { ...ctx, name: s(200, true), kind: s(30), notes: s(500), active: bool },
    indexes: [k("i_company", "companyId")],
  },
  {
    id: "departments",
    label: "Departamentos",
    fields: { ...ctx, key: s(40), name: s(120, true), kind: s(30), managerUserId: id(), active: bool, sortOrder: int },
    indexes: [k("i_company", "companyId"), u("u_key", "companyId", "key")],
  },
  {
    id: "department_members",
    label: "Membros de departamento",
    fields: { ...ctx, departmentId: id(true), userId: id(true), role: s(20), active: bool },
    indexes: [u("u_member", "departmentId", "userId"), k("i_user", "companyId", "userId")],
  },
  {
    id: "accounting_client_assignments",
    label: "Responsáveis por cliente",
    fields: { ...ctx, clientId: id(true), departmentId: id(), userId: id(true), role: s(20), validFrom: date, validTo: date, active: bool },
    indexes: [k("i_client", "clientId"), k("i_user", "companyId", "userId")],
  },
  {
    id: "accounting_deliveries",
    label: "Entregas recebidas pelo escritório",
    fields: {
      ...ctx, clientId: id(true), sourceCompanyId: id(true), kind: s(40, true), period: s(20), periodFrom: date, periodTo: date,
      fileId: id(), fileName: s(250), sizeBytes: int, payload: json, status: s(20), receivedAt: dt, reviewedAt: dt, reviewedBy: id(), notes: s(500),
    },
    indexes: [k("i_company", "companyId", "status"), k("i_client", "clientId"), k("i_file", "fileId")],
  },
  {
    id: "certificate_requests",
    label: "Solicitações de certificado digital (escritório)",
    fields: {
      ...ctx, clientId: id(true), protocol: s(20, true), kind: s(20), product: s(40), productLabel: s(80), months: int, holderName: s(200), holderDoc: s(20), linkedCompanyId: id(),
      contactEmail: s(200), contactPhone: s(40), amount: money, dueDate: date, status: s(30), responsibleUserId: id(), previousCertificateId: id(), notes: s(1000),
      chargeSends: int, chargeSentAt: dt, chargeChannel: s(20), chargeTo: s(200), chargeLink: s(300), paymentConfirmedAt: dt, paymentRef: s(120), paymentBy: id(),
      validationStatus: s(20), validationAt: dt, validationMode: s(20), validationNotes: s(500), validatedAt: dt, validatedBy: id(),
      emissionRequestedAt: dt, emissionAttempts: int, emissionFailedAt: dt, emissionFailure: s(500), issuedAt: dt, issuedBy: id(), serial: s(120), issuer: s(160), validFrom: date, validTo: date, fileId: id(), fileName: s(250), certificateId: id(),
      downloadAuthorized: bool, downloadAuthorizedAt: dt, downloadAuthorizedBy: s(20), downloadAuthEvidenceFileId: id(), downloadAuthNotes: s(300), downloads: int, lastDownloadAt: dt, lastDownloadBy: id(),
      cancelledAt: dt, cancelledBy: id(), cancelReason: s(300),
      // rede de certificação — etapa 2 (§45): canal ("firm" = escritório da Tela 67, padrão quando ausente; "network" = venda
      // do parceiro), cliente de certificado do parceiro, vendedor na rede e RETRATO IMUTÁVEL da cascata no momento da venda
      channel: s(20), customerId: id(), sellerNodeId: id(), sellerUserId: id(), sellerName: s(200), cascade: json, listPrice: money, minPrice: money, discount: money,
      couponId: id(), couponCode: s(20), voucherRedemptionId: id(), voucherCode: s(40), gift: bool, free: bool, duplicateAck: json, productType: s(20), holderType: s(4),
      // etapa 3 (§46): contador que indicou o cliente (comissão de indicação) e estorno da venda paga (cancelamento após o pagamento)
      referrerNodeId: id(), referrerName: s(200), reversedAt: dt, reversedBy: id(), reversalReason: s(300),
    },
    indexes: [k("i_company", "companyId", "status"), u("u_protocol", "companyId", "protocol"), k("i_client", "clientId"), k("i_linked", "linkedCompanyId"), k("i_file", "fileId"), k("i_holder", "holderDoc"), k("i_seller", "sellerNodeId")],
  },
  {
    id: "accounting_certificates",
    label: "Certificados digitais conhecidos (carteira do escritório)",
    fields: {
      ...ctx, clientId: id(true), holderName: s(200), holderDoc: s(20), product: s(40), productLabel: s(80), serial: s(120), issuer: s(160), validFrom: date, validTo: date, source: s(20), requestId: id(), fileId: id(), notes: s(500), active: bool,
      // §45: certificados emitidos pelas vendas da rede (canal "network": clientId = cliente de certificado do parceiro)
      channel: s(20), customerId: id(), sellerNodeId: id(), sellerUserId: id(), productType: s(20), holderType: s(4),
    },
    indexes: [k("i_client", "clientId"), k("i_company", "companyId", "validTo"), k("i_request", "requestId"), k("i_holder", "holderDoc")],
  },
  // ───────────────────────────── Rede de certificação (§43) — registros da PLATAFORMA (companyId = "platform"; só o domínio
  // da rede lê e grava, sempre com unscoped() e a visibilidade de visibleNodeIds)
  {
    id: "cert_network_nodes",
    label: "Rede de certificação — parceiros (nós da hierarquia comercial)",
    fields: {
      ...ctx, nodeCompanyId: id(true), parentNodeId: id(), level: s(20, true), path: strings, depth: int, code: s(20), name: s(200),
      cityName: s(120), uf: s(2), region: s(80), status: s(20), statusReason: s(500), statusAt: dt, statusBy: id(), commercialResponsible: s(200),
      startedAt: date, closedAt: date, notes: s(1000),
    },
    indexes: [u("u_node_company", "nodeCompanyId"), k("i_parent", "parentNodeId"), k("i_level", "level", "status"), u("u_code", "companyId", "code")],
  },
  {
    id: "cert_price_rules",
    label: "Rede de certificação — regras de preço em cascata (com vigência)",
    fields: {
      ...ctx, scope: s(10, true), nodeId: id(), ownerNodeId: id(), level: s(20), productKey: s(40, true), cost: money, minPrice: money, defaultPrice: money,
      canEdit: bool, validFrom: date, validTo: date, active: bool, supersededAt: dt, reason: s(300),
    },
    indexes: [k("i_node", "nodeId", "productKey"), k("i_owner", "ownerNodeId", "level", "productKey")],
  },
  // ───────────────────────────── Rede de certificação — etapa 2 (§45)
  {
    id: "cert_customers",
    label: "Rede de certificação — clientes de certificado do parceiro (titulares PF/PJ)",
    fields: {
      ...ctx, code: s(20), personType: s(2), doc: s(20, true), name: s(200, true), email: s(200), phone: s(40), address: json, hasBirdId: bool, birdIdValidTo: date,
      ownerUserId: id(), nodeId: id(), notes: s(1000), active: bool,
    },
    indexes: [u("u_doc", "companyId", "doc"), k("i_owner", "companyId", "ownerUserId")],
  },
  {
    id: "cert_voucher_packages",
    label: "Rede de certificação — pacotes de vouchers (oferta de um nó ou da plataforma aos nós abaixo)",
    fields: { ...ctx, code: s(20), ownerNodeId: id(), sellerCompanyId: id(), name: s(120, true), validFrom: date, validTo: date, items: json, total: money, recipientNodeId: id(), active: bool, notes: s(500) },
    indexes: [k("i_owner", "ownerNodeId"), k("i_recipient", "recipientNodeId")],
  },
  {
    id: "cert_voucher_purchases",
    label: "Rede de certificação — compras de pacotes de vouchers",
    fields: {
      ...ctx, packageId: id(true), packageName: s(120), sellerNodeId: id(), sellerCompanyId: id(), buyerNodeId: id(true), buyerCompanyId: id(), total: money, validTo: date, items: json,
      receivableTitleId: id(), payableTitleId: id(), financeNote: s(300), notes: s(500),
    },
    indexes: [k("i_buyer", "buyerNodeId"), k("i_package", "packageId"), k("i_seller", "sellerNodeId")],
  },
  {
    id: "cert_voucher_lots",
    label: "Rede de certificação — saldo de vouchers por produto (comprado, comprometido, resgatado)",
    fields: {
      ...ctx, purchaseId: id(true), packageId: id(), packageName: s(120), sellerNodeId: id(), buyerNodeId: id(true), productKey: s(40, true), qty: int, committed: int, redeemed: int, reserved: int,
      unitPrice: money, validTo: date,
    },
    indexes: [k("i_buyer", "buyerNodeId", "productKey"), k("i_purchase", "purchaseId")],
  },
  {
    id: "cert_voucher_codes",
    label: "Rede de certificação — códigos individuais de voucher (inclusive presente ao cliente final)",
    fields: { ...ctx, lotId: id(true), buyerNodeId: id(), code: s(40, true), productKey: s(40), gift: bool, status: s(20), requestId: id(), issuedAt: dt, redeemedAt: dt, cancelledAt: dt, notes: s(300) },
    indexes: [u("u_code", "code"), k("i_lot", "lotId"), k("i_buyer", "buyerNodeId")],
  },
  {
    id: "cert_voucher_redemptions",
    label: "Rede de certificação — resgates de voucher nas vendas",
    fields: { ...ctx, lotId: id(true), codeId: id(), buyerNodeId: id(), requestId: id(true), requestCompanyId: id(), productKey: s(40), unitPrice: money, gift: bool, status: s(20), reversedAt: dt, reversedBy: id() },
    indexes: [k("i_lot", "lotId"), k("i_request", "requestId")],
  },
  {
    id: "cert_coupons",
    label: "Rede de certificação — cupons de desconto",
    fields: {
      ...ctx, code: s(20, true), issuerNodeId: id(), issuerLevel: s(20), nodeId: id(), sellerUserId: id(), sellerName: s(200), productKey: s(40), kind: s(10), valueBps: int, valueCents: money,
      validFrom: date, validTo: date, maxUses: int, maxPerHolder: int, usedCount: int, active: bool, notes: s(300),
    },
    indexes: [u("u_code", "code"), k("i_node", "nodeId"), k("i_issuer", "issuerNodeId")],
  },
  {
    id: "cert_coupon_uses",
    label: "Rede de certificação — usos de cupom (reservado na venda, consumido no pagamento, liberado no cancelamento)",
    fields: { ...ctx, couponId: id(true), couponCode: s(20), requestId: id(true), requestCompanyId: id(), holderDoc: s(20), discount: money, sellerNodeId: id(), status: s(20), consumedAt: dt, releasedAt: dt },
    indexes: [k("i_coupon", "couponId"), k("i_request", "requestId")],
  },
  {
    id: "cert_coupon_holders",
    label: "Rede de certificação — contador de usos de cupom por titular",
    fields: { ...ctx, couponId: id(true), holderDoc: s(20), count: int },
    indexes: [k("i_coupon", "couponId")],
  },
  {
    id: "cert_free_claims",
    label: "Rede de certificação — BirdID gratuito por titular (um ativo por CPF)",
    fields: { ...ctx, holderDoc: s(20, true), productType: s(20), requestId: id(), requestCompanyId: id(), validTo: date, status: s(20) },
    indexes: [k("i_holder", "holderDoc")],
  },
  {
    // retrato COMPLETO da cascata (custo AC e todos os níveis): registro da PLATAFORMA — nenhuma empresa o enxerga pelo
    // Store restrito, não entra no backup de uma empresa; a solicitação guarda só a visão do vendedor (sem os custos acima do pai)
    id: "cert_sale_cascades",
    label: "Rede de certificação — retrato completo da cascata de cada venda (imutável)",
    fields: { ...ctx, requestId: id(true), requestCompanyId: id(), sellerNodeId: id(), snapshot: json },
    indexes: [k("i_request", "requestId"), k("i_seller", "sellerNodeId")],
  },
  {
    id: "cert_renewal_contacts",
    label: "Rede de certificação — contatos de renovação registrados pelo nó",
    fields: { ...ctx, certificateId: id(true), nodeId: id(), contactDate: date, channel: s(20), result: s(30), notes: s(500), nextAction: s(200), nextActionDate: date, userName: s(200) },
    indexes: [k("i_cert", "certificateId"), k("i_company", "companyId")],
  },
  // ── rede de certificação — etapa 3 (§46): financeiro em camadas. Registros da PLATAFORMA (companyId = "platform"):
  // nenhuma empresa os lê pelo Store restrito; os títulos de cada camada vivem no financeiro da própria empresa.
  {
    id: "cert_billing_agreements",
    label: "Rede de certificação — modalidade comercial de cada relação pai→filho (pré-pago, pós-pago, comissionado), com vigência",
    fields: { ...ctx, childNodeId: id(true), parentNodeId: id(), mode: s(20), terms: json, validFrom: date, validTo: date, active: bool, supersededAt: dt, reason: s(300), byName: s(200) },
    indexes: [k("i_child", "childNodeId"), k("i_parent", "parentNodeId")],
  },
  {
    id: "cert_wallets",
    label: "Rede de certificação — carteira de créditos pré-pagos do filho junto ao pai (saldo, reservado e disponível)",
    fields: { ...ctx, childNodeId: id(true), parentNodeId: id(), childCompanyId: id(), parentCompanyId: id(), balance: money, held: money, available: money, rechargeCount: int, lastMoveAt: dt },
    indexes: [k("i_child", "childNodeId"), k("i_parent", "parentNodeId"), k("i_child_company", "childCompanyId")],
  },
  {
    id: "cert_wallet_moves",
    label: "Rede de certificação — extrato da carteira pré-paga (recarga, reserva, débito, liberação, estorno e ajuste)",
    fields: { ...ctx, walletId: id(true), kind: s(20), amount: money, heldDelta: money, availableDelta: money, requestId: id(), protocol: s(20), rechargeId: id(), reason: s(300), userName: s(200), date: date },
    indexes: [k("i_wallet", "walletId"), k("i_request", "requestId")],
  },
  {
    id: "cert_wallet_recharges",
    label: "Rede de certificação — recargas de créditos pré-pagos (título a receber do pai e a pagar do filho)",
    fields: {
      ...ctx, code: s(20), walletId: id(true), childNodeId: id(), parentNodeId: id(), amount: money, dueDate: date, status: s(20), receivableTitleId: id(), payableTitleId: id(), receivableCompanyId: id(), payableCompanyId: id(),
      confirmedAt: dt, confirmedBy: id(), confirmRef: s(120), cancelledAt: dt, cancelReason: s(300), financeNote: s(300), byName: s(200),
    },
    indexes: [k("i_wallet", "walletId"), k("i_child", "childNodeId")],
  },
  {
    id: "cert_sale_finance",
    label: "Rede de certificação — plano de liquidação de cada venda (quem cobra, fluxos por camada) e situação dos lançamentos",
    fields: {
      ...ctx, requestId: id(true), requestCompanyId: id(), protocol: s(20), productKey: s(40), productLabel: s(80), sellerNodeId: id(), pathNodeIds: strings, collectorNodeId: id(), collectorCompanyId: id(),
      finalPrice: money, plan: json, status: s(20), clientTitleId: id(), referrerNodeId: id(), referrerName: s(200), openedAt: dt, paidDate: date, reversedAt: dt, reversalReason: s(300), issues: json,
    },
    indexes: [k("i_request", "requestId"), k("i_seller", "sellerNodeId"), k("i_status", "status"), k("i_paid", "paidDate")],
  },
  {
    id: "cert_fin_entries",
    label: "Rede de certificação — lançamentos idempotentes por venda, camada e evento (pago, estorno), base dos fechamentos",
    fields: {
      ...ctx, requestId: id(true), requestCompanyId: id(), protocol: s(20), productKey: s(40), productLabel: s(80), event: s(20), kind: s(20), settlement: s(20), amount: money, flowKey: s(200),
      payerType: s(20), payerNodeId: id(), payerCompanyId: id(), payerName: s(200), payeeType: s(20), payeeNodeId: id(), payeeCompanyId: id(), payeeName: s(200), relationKey: s(200), agreementNodeId: id(),
      date: date, status: s(20), closingId: id(), titleIds: json, reconcile: s(20), note: s(300),
    },
    indexes: [k("i_relation", "relationKey", "status"), k("i_request", "requestId"), k("i_payer_company", "payerCompanyId"), k("i_payee_company", "payeeCompanyId"), k("i_closing", "closingId")],
  },
  {
    id: "cert_closings",
    label: "Rede de certificação — fechamentos de período (pós-pago, comissão, custo AC e indicação) com o título gerado",
    fields: {
      ...ctx, code: s(20), relationKey: s(200, true), kind: s(20), payerType: s(20), payerNodeId: id(), payerCompanyId: id(), payerName: s(200), payeeType: s(20), payeeNodeId: id(), payeeCompanyId: id(), payeeName: s(200),
      agreementNodeId: id(), periodFrom: date, periodTo: date, closedAt: dt, dueDate: date, total: money, count: int, entryIds: json, receivableTitleId: id(), payableTitleId: id(), receivableCompanyId: id(), payableCompanyId: id(),
      status: s(20), manual: bool, notes: s(500), byName: s(200),
    },
    indexes: [k("i_relation", "relationKey"), k("i_payer", "payerNodeId"), k("i_payee", "payeeNodeId"), k("i_payer_company", "payerCompanyId")],
  },
  // ───────────────────────────── Comércio digital (Telas 49–64, §49): loja própria de cada empresa, com domínio próprio
  {
    id: "stores",
    label: "Comércio digital — loja virtual da empresa (identidade, modelo, domínio, pagamentos, frete e políticas)",
    fields: {
      ...ctx, name: s(120, true), slug: s(60, true), status: s(20), template: s(20), theme: json, sections: json, benefits: json,
      pages: json, legal: json, contact: json, seo: json, checkout: json, payments: json, shipping: json,
      // filial que atende os pedidos (estoque e nota fiscal) e filiais com retirada
      fulfillmentBranchId: id(), pickupBranchIds: strings, orderPrefix: s(10), safetyStockQty: qty,
      publishedAt: dt, pausedAt: dt, previewToken: s(64), notes: s(500),
    },
    indexes: [u("u_company", "companyId"), u("u_slug", "slug"), u("u_preview", "previewToken")],
  },
  {
    id: "store_domains",
    label: "Comércio digital — domínios próprios das lojas (endereço, verificação e situação)",
    fields: {
      ...ctx, storeId: id(true), domain: s(253, true), primary: bool, status: s(20), provider: s(20), lastCheckAt: dt, verifiedAt: dt,
      // dns: { records, verifyToken } — o código do registro TXT prova que a empresa controla o domínio; enquanto não
      // verificado, o mesmo domínio pode estar cadastrado em outra loja (só a que comprovar passa a "active")
      diagnostic: s(500), dns: json,
    },
    indexes: [u("u_store_domain", "storeId", "domain"), k("i_domain", "domain"), k("i_store", "storeId")],
  },
  {
    id: "store_products",
    label: "Comércio digital — catálogo digital (produto do ERP na vitrine: título, fotos, descrição, preço on-line e medidas)",
    fields: {
      ...ctx, storeId: id(true), productId: id(true), published: bool, title: s(200), slug: s(120, true), description: txt,
      categoryId: id(), images: strings, priceOverride: money, compareAtPrice: money, weightGrams: int, heightCm: int, widthCm: int,
      lengthCm: int, featured: bool, sortOrder: int, seoTitle: s(120), seoDescription: s(300), issues: json, searchText: s(1000),
      updatedBy: id(),
    },
    indexes: [u("u_store_product", "storeId", "productId"), u("u_store_slug", "storeId", "slug"), k("i_store", "storeId")],
  },
  {
    id: "store_carts",
    label: "Comércio digital — carrinhos da loja (itens, cupom, entrega e contato para recuperação)",
    fields: {
      ...ctx, storeId: id(true), token: s(64, true), items: json, itemsCount: int, subtotal: money, couponCode: s(40), customer: json,
      address: json, delivery: json, marketingConsent: bool, status: s(20), orderId: id(), lastActivityAt: dt, recoveryDraft: txt,
      recoveryAt: dt,
    },
    indexes: [u("u_token", "token"), k("i_store_status", "storeId", "status")],
  },
  {
    id: "store_coupons",
    label: "Comércio digital — cupons de desconto da loja",
    fields: {
      ...ctx, storeId: id(true), code: s(40, true), description: s(200), percentBps: int, capAmount: money, minOrder: money,
      freeShipping: bool, active: bool, validFrom: date, validTo: date, usageLimit: int, usedCount: int, perCustomerLimit: int,
    },
    indexes: [u("u_store_code", "storeId", "code"), k("i_store", "storeId")],
  },
  {
    id: "online_orders",
    label: "Comércio digital — pedidos on-line (origem, itens, pagamento, nota fiscal, reserva, entrega e atendimento)",
    fields: {
      ...ctx, storeId: id(true), number: int, code: s(30), token: s(64, true), origin: s(30), status: s(30), paymentStatus: s(20),
      fiscalStatus: s(20), customerId: id(), customer: json, shippingAddress: json, items: json, itemsCount: int, subtotal: money,
      discount: money, couponCode: s(40), couponId: id(), shippingAmount: money, total: money, delivery: json, payment: json,
      fiscalDocumentId: id(), receivableTitleId: id(), pickupCode: s(12), consents: json, notes: s(500), idemKey: s(120),
      cancelReason: s(500), cancelledAt: dt, paidAt: dt, invoicedAt: dt, readyAt: dt, dispatchedAt: dt, deliveredAt: dt,
      expiresAt: dt, returnRequest: json, refundStatus: s(20), searchText: s(1000),
    },
    indexes: [u("u_token", "token"), u("u_idem", "idemKey"), k("i_store_status", "storeId", "status"), k("i_customer", "customerId"), k("i_number", "companyId", "number")],
  },
  {
    id: "online_order_events",
    label: "Comércio digital — linha do tempo dos pedidos on-line",
    fields: { ...ctx, orderId: id(true), kind: s(40), summary: s(500), actor: s(120), data: json, at: dt },
    indexes: [k("i_order", "orderId")],
  },
  {
    id: "commerce_events",
    label: "Comércio digital — monitor das integrações (catálogo, pagamento, fiscal, estoque, entrega, banco, domínio e canais)",
    fields: {
      ...ctx, storeId: id(), area: s(20), action: s(60), status: s(20), reference: s(120), orderId: id(), externalKey: s(200),
      attempts: int, diagnostic: txt, payload: json, lastAttemptAt: dt, resolvedAt: dt,
      // número sequencial por empresa exibido no monitor (EV-006) e cadastro de origem para correção (ex.: product:<id>)
      number: int, subject: s(120),
    },
    indexes: [u("u_external", "externalKey"), k("i_company_status", "companyId", "status"), k("i_order", "orderId")],
  },
  {
    id: "store_channels",
    label: "Comércio digital — canais de venda e contas preparadas (marketplaces, redes sociais e descoberta)",
    fields: {
      ...ctx, storeId: id(true), channel: s(30, true), accountName: s(120), catalogScope: s(20), categoryIds: strings, status: s(20),
      notes: s(500), preparedAt: dt,
    },
    indexes: [u("u_store_channel", "storeId", "channel")],
  },
  {
    id: "gateway_transactions",
    label: "Comércio digital — recebimentos do gateway da loja (bruto, taxa, líquido, crédito no Banco Intercert e repasse)",
    fields: {
      ...ctx, storeId: id(true), orderId: id(true), provider: s(30), providerRef: s(120), method: s(20), gross: money, fee: money,
      net: money, status: s(20), expectedAt: date, creditedAt: date, reconciledAt: dt, payoutId: id(), titleId: id(),
      installmentId: id(), accountId: id(), notes: s(300),
    },
    indexes: [u("u_order", "orderId"), k("i_store_status", "storeId", "status")],
  },
  {
    id: "store_payouts",
    label: "Comércio digital — repasses do Banco Intercert para a conta da empresa",
    fields: {
      ...ctx, storeId: id(true), amount: money, status: s(20), destinationAccountId: id(), transactionIds: strings, requestedBy: id(),
      requestedAt: dt, providerRef: s(120), notes: s(300),
    },
    indexes: [k("i_store", "storeId")],
  },
  // ───────────────────────────── Habilitação de módulos por empresa (docs/modulos) — fonte oficial no ERP
  {
    id: "company_modules",
    label: "Módulos habilitados da empresa (estado vigente, versão e modo de controle)",
    // um registro por empresa (id determinístico); modules = { chave: { state, since, source, history, config, ... } }
    fields: { companyId: id(true), mode: s(20), version: int, modules: json, baselineAt: dt, updatedBy: s(200) },
    indexes: [u("u_company", "companyId")],
  },
  {
    id: "module_changes",
    label: "Histórico de alterações de módulos (uma linha por versão; índice único impede edição concorrente)",
    fields: {
      companyId: id(true), version: int, operationId: id(), actor: s(200), actorType: s(20), reason: s(500), changes: json,
      before: json, after: json, at: dt,
    },
    indexes: [u("u_company_version", "companyId", "version"), k("i_operation", "operationId")],
  },
  {
    id: "module_operations",
    label: "Operações de módulos recebidas (Interos): idempotência, estado e resultado confirmado",
    fields: {
      companyId: id(), idempotencyKey: s(200), requestHash: s(80), clientId: s(80), kind: s(30), status: s(20), actor: s(200),
      reason: s(500), request: json, result: json, error: json, versionBefore: int, versionAfter: int, scheduledFor: dt, finishedAt: dt,
    },
    indexes: [u("u_idem", "clientId", "idempotencyKey"), k("i_company", "companyId")],
  },
  {
    id: "module_baselines",
    label: "Linha de base da migração por empresa (o que estava disponível e em uso) e divergências para revisão",
    fields: { companyId: id(true), takenAt: dt, kind: s(20), modules: json, usage: json, divergences: json, status: s(20), reviewedBy: s(200), reviewedAt: dt, notes: txt },
    indexes: [u("u_company", "companyId")],
  },
  // ───────────────────────────── Licenciamento comercial (Interos, contrato v2) — retrato versionado por empresa
  {
    id: "company_licenses",
    label: "Licença vigente da empresa (retrato do Interos, versão aplicada, limites, exibição e sincronização)",
    fields: {
      companyId: id(true), licenseVersion: int, snapshot: json, commercialStatus: s(30), display: s(20), limits: json, effective: json,
      rejectedItems: json, warnings: json, appliedAt: dt, appliedRuntimeVersion: int, nextTransitionAt: dt, clientId: s(80),
      lastSyncAt: dt, lastSyncResult: s(300), lastSnapshotAt: dt, staleNotifiedAt: dt, lock: int, lockedAt: dt,
      // unidades não vendáveis que a empresa já tinha (direito preservado; o teto da empresa desliga e a reativação devolve)
      preservedAccess: json,
      // transições locais (fim de teste, agendamentos, vigência): [{ at, licenseVersion, companyState, changes }], últimas 100
      transitions: json,
      // última CONFIRMAÇÃO do Interos (retrato recebido — novo ou repetido —, consulta do Interos ou pull bem-sucedido):
      // base do sync.stale (empresa estável não envelhece só porque o Interos não manda licença nova)
      lastConfirmedAt: dt,
    },
    indexes: [u("u_company", "companyId")],
  },
  // fase 7: modo piloto — unidades ainda não vendáveis ligadas pelo administrador da plataforma numa empresa, só para o
  // teste real (homologação); o catálogo não muda e o Interos não é consultado
  {
    id: "homologation_pilots",
    label: "Modo piloto (homologação): unidades não vendáveis ligadas numa empresa só para o teste real",
    fields: {
      companyId: id(true), status: s(20), units: json, addedAreas: json, reason: s(500), startedAt: dt, startedBy: s(200), endedAt: dt, endedBy: s(200), history: json,
    },
    indexes: [u("u_company", "companyId")],
  },
  {
    id: "license_history",
    label: "Histórico de retratos de licença recebidos (um por versão; índice único impede aplicação dupla)",
    fields: { companyId: id(true), licenseVersion: int, status: s(20), source: s(20), clientId: s(80), eventId: s(200), snapshot: json, result: json, at: dt },
    indexes: [u("u_company_version", "companyId", "licenseVersion"), k("i_company", "companyId")],
  },
  {
    id: "interos_events",
    label: "Eventos recebidos do Interos (proteção contra repetição: Event-Id único por cliente, guardado 7 dias)",
    fields: { clientId: s(80, true), eventId: s(200, true), requestHash: s(80), status: int, response: json, at: dt, companyId: id() },
    indexes: [u("u_client_event", "clientId", "eventId")],
  },
  {
    id: "upsell_requests",
    label: "Solicitações de contratação feitas no ERP (encaminhadas ao Interos)",
    // userName: legado (não é mais gravado — LGPD); ao Interos vão o identificador pseudônimo e o perfil
    fields: { companyId: id(true), branchId: id(), userId: id(), userName: s(200), requesterRole: s(80), code: s(20), module: s(80), note: s(500), status: s(20), sentAt: dt },
    indexes: [k("i_company", "companyId")],
  },
  {
    id: "files",
    label: "Arquivos",
    fields: { ...ctx, name: s(250), mime: s(120), sizeBytes: int, sha256: s(80), storageId: s(120), bucket: s(60), entityType: s(40), entityId: id(), kind: s(40) },
    indexes: [k("i_entity", "entityType", "entityId")],
  },
  // ─── Multiempresa e interface de serviço do Interos (docs/multiempresa) — tabelas DA PLATAFORMA: nenhum Store
  // restrito a uma empresa lê ou grava nelas (PLATFORM_ONLY em scoped-store.ts); o acesso é só pelos serviços próprios.
  {
    id: "service_requests",
    label: "Interface de serviço — solicitações (idempotência, trilha e contadores de consulta)",
    fields: {
      kind: s(20), clientId: s(64, true), idempotencyKey: s(128), operation: s(80), method: s(10), path: s(300), requestHash: s(64),
      status: s(20), httpStatus: int, response: json, error: txt, targetCompanyId: id(), attempts: int, lockedUntil: dt,
      firstRequestId: s(100), lastRequestId: s(100), receivedAt: dt, completedAt: dt, day: date, count: int,
    },
    indexes: [k("i_client_date", "clientId", "receivedAt"), k("i_target", "targetCompanyId")],
  },
  {
    id: "tenant_provisionings",
    label: "Multiempresa — implantações de empresas contratantes pelo Interos (etapas retomáveis)",
    fields: {
      accountId: s(100, true), targetCompanyId: id(), operation: s(20), status: s(20), steps: json, lastError: txt, attempts: int, input: json,
      adminUserId: id(), clientId: s(64), lastRequestId: s(100), startedAt: dt, finishedAt: dt,
    },
    indexes: [u("u_account", "accountId"), k("i_target", "targetCompanyId")],
  },
  {
    id: "company_relations",
    label: "Multiempresa — vínculos explícitos entre empresas (escritório contábil, certificação, rede), com escopos e consentimento",
    fields: {
      fromCompanyId: id(true), toCompanyId: id(true), type: s(30, true), scopes: strings, status: s(20), consent: json, validFrom: dt, validUntil: dt,
      source: s(60), sourceId: id(), notes: s(500), createdBy: s(100), revokedAt: dt, revokedBy: s(100), history: json,
    },
    indexes: [u("u_pair_type", "fromCompanyId", "toCompanyId", "type"), k("i_from", "fromCompanyId"), k("i_to", "toCompanyId")],
  },
  {
    id: "tenancy_reviews",
    label: "Multiempresa — registros com empresa ambígua encaminhados para revisão na migração",
    fields: {
      collection: s(60, true), recordId: id(true), reason: s(300), candidates: strings, status: s(20), resolvedCompanyId: id(), resolvedBy: s(100),
      resolvedAt: dt, runId: id(), detectedAt: dt,
    },
    indexes: [u("u_record", "collection", "recordId"), k("i_status", "status")],
  },
  {
    id: "tenancy_violations",
    label: "Multiempresa — tentativas de acesso entre empresas barradas ou observadas pela camada de dados",
    fields: {
      mode: s(20), op: s(20), collection: s(60), scopeCompanyId: id(), targetCompanyId: id(), recordId: id(), caller: s(500), count: int, day: date,
      firstAt: dt, lastAt: dt,
    },
    indexes: [k("i_day", "day")],
  },
  {
    id: "migration_runs",
    label: "Multiempresa — execuções da migração (simulação e aplicação) com o relatório de conferência",
    fields: { kind: s(40), mode: s(20), status: s(20), startedAt: dt, finishedAt: dt, report: json, requestedBy: s(100) },
    indexes: [k("i_kind_date", "kind", "startedAt")],
  },
  // ───────────────────────────── Pix integrado (Etapa 7, grupo 6 — 36.04)
  {
    // endereço de avisos do provedor por empresa; a chave não é credencial (todo aviso é conferido no provedor)
    id: "pix_endpoints",
    label: "Pix — endereço dos avisos do provedor",
    fields: { ...ctx, key: s(64, true), revokedAt: dt },
    indexes: [k("i_company", "companyId")],
  },
  {
    // cobrança Pix de parcela a receber (18.06): baixa só com a confirmação do provedor, uma vez (settlementId)
    id: "pix_charges",
    label: "Pix — cobranças de títulos",
    fields: {
      ...ctx, titleId: id(true), installmentId: id(true), reference: s(120, true), amount: money, status: s(20), provider: s(40),
      providerId: s(120), qrCode: txt, expiresAt: dt, isSimulated: bool, methodId: id(), accountId: id(), paidAt: dt,
      settlementId: id(), cancelledAt: dt, lastCheckedAt: dt, errorMessage: s(500),
    },
    indexes: [k("i_company", "companyId"), k("i_installment", "installmentId"), k("i_reference", "reference")],
  },
  {
    // pagamento conferido no provedor (sem dados do pagador): um por pagamento × situação — repetição não tem efeito
    id: "pix_events",
    label: "Pix — pagamentos conferidos no provedor",
    fields: { ...ctx, providerId: s(120, true), reference: s(120), status: s(20), outcome: s(30), via: s(20), amount: money, targetType: s(40), targetId: id(), at: dt },
    indexes: [k("i_company", "companyId"), k("i_reference", "reference")],
  },
  // Etapa 7, grupo 7 — app do gestor no celular (37.05): aparelhos cadastrados. A chave do aparelho fica só no cookie
  // (aqui o hash); a inscrição dos avisos fica cifrada; o PIN, com hash (scrypt).
  {
    id: "mobile_devices",
    label: "Celulares do app do gestor",
    fields: {
      ...ctx, userId: id(true), userName: s(200), label: s(80), platform: s(40), keyHash: s(64, true), sessionHash: s(128), status: s(20),
      lastSeenAt: dt, revokedAt: dt, revokedBy: id(), revokeReason: s(300), pinHash: s(200), pinSetAt: dt, pinFailures: int,
      pushSealed: txt, pushEndpointHash: s(64), pushEnabledAt: dt, pushFailedAt: dt, pushError: s(300), lastPushAt: dt,
    },
    indexes: [k("i_company_user", "companyId", "userId"), k("i_endpoint", "pushEndpointHash")],
  },
  // Pix de venda feita sem internet (pedido do titular, 18/12/2026): um por pagamento Pix sem confirmação do provedor.
  // Se em 24 h não casar com um recebimento (lançamento conciliado com o extrato), o gerente é avisado. Sem dado de cliente.
  {
    id: "pix_offline_checks",
    label: "Pix de venda sem internet — conferência de 24 h",
    fields: {
      ...ctx, saleId: id(true), salePaymentId: id(true), seq: int, saleNumber: s(40), amount: money, occurredAt: dt, dueAt: dt, status: s(20),
      matchedVia: s(20), matchedAt: dt, alertedAt: dt, notified: int, confirmedBy: id(), confirmedByName: s(200), note: s(300), providerPaymentId: s(120),
    },
    indexes: [k("i_company_status", "companyId", "status"), k("i_sale", "saleId")],
  },
  // (Fica antes de "dfe_nsu_state" porque um teste da etapa 8 fixa aquela como a última da lista; a ordem não muda o banco.)
  // Liberação da produção fiscal no SEFAZ direto (etapa 9, item 2.3): uma por filial e por modelo (NF-e e NFC-e
  // separadas), feita pelo administrador da plataforma. Guarda quem liberou, quando, a UF e as provas conferidas pelo
  // sistema (teste de conexão 107 e, na primeira filial da UF, as notas autorizadas em homologação).
  {
    id: "fiscal_production_releases",
    label: "Liberação da produção fiscal (SEFAZ direto) por filial e modelo",
    fields: {
      ...ctx, model: s(10, true), uf: s(2, true), cnpj: s(14), status: s(20), releasedAt: dt, releasedBy: id(), releasedByName: s(200), firstOfUf: bool,
      ufProofReleaseId: id(), testAt: dt, testEnvironment: s(20), testCStat: s(10), testMessage: s(500), proofs: json,
      accountantName: s(200), accountantOkDate: date, note: s(500), revokedAt: dt, revokedBy: id(), revokedByName: s(200), revokeReason: s(500),
      firstProdAt: dt, firstProdDocId: id(), firstProdStatus: s(20), firstProdCode: s(20), firstProdAuthorizedAt: dt, history: json,
      // etapa 10, item c: caminho da filial na liberação (sefaz | focusnfe) — a mesma liberação vale para os dois
      provider: s(20),
      // etapa 11: resultado do teste das chaves da Focus (homologação e produção) feito na liberação — nunca a chave
      focusKeyTests: json,
    },
    indexes: [k("i_company", "companyId"), k("i_uf_model", "uf", "model")],
  },
  // ── Food, fase 1 (cardápio): um cardápio por empresa; horário, pausa e "não vende" por filial. O dado novo nasce vazio e
  // o recurso nasce desligado (`feature.cardapioFood`). Fase 1 só monta e mostra a prévia: não vende.
  {
    id: "food_menus",
    label: "Food — cardápio da empresa",
    // regra do meio a meio: "highest" (sabor mais caro, padrão) | "average" (média dos sabores)
    fields: { ...ctx, scopeKey: s(100, true), name: s(120, true), halfRule: s(20, true), active: bool },
    indexes: [u("u_scope", "scopeKey")],
  },
  {
    id: "food_categories",
    label: "Food — categorias do cardápio",
    fields: { ...ctx, name: s(120, true), description: s(500), sortOrder: int, active: bool },
    indexes: [k("i_company", "companyId")],
  },
  {
    // tamanhos do cardápio (P, M, G; 300 ml, 500 ml), usados por vários itens: é o que permite o preço do sabor e do
    // adicional mudar conforme o tamanho
    id: "food_sizes",
    label: "Food — tamanhos",
    fields: { ...ctx, name: s(60, true), sortOrder: int, active: bool },
    indexes: [k("i_company", "companyId")],
  },
  {
    // o item usa o produto que já existe no ERP (skuId): nada de cadastro em dobro
    id: "food_items",
    label: "Food — itens do cardápio",
    fields: { ...ctx, categoryId: id(true), productId: id(true), skuId: id(true), name: s(200, true), description: s(1000), imageFileId: id(), sortOrder: int, active: bool },
    indexes: [k("i_company", "companyId"), k("i_category", "categoryId")],
  },
  {
    // tamanho oferecido no item; maxFlavors = quantos sabores cabem (2 = meio a meio); skuId = variação do ERP (opcional, Fase 5)
    id: "food_item_sizes",
    label: "Food — tamanhos do item",
    fields: { ...ctx, scopeKey: s(100, true), itemId: id(true), sizeId: id(true), skuId: id(), maxFlavors: int, active: bool },
    indexes: [u("u_scope", "scopeKey"), k("i_company", "companyId")],
  },
  {
    // grupo de escolha reaproveitado em vários itens. kind: "choice" (adicionais, ponto, bebida) | "flavor" (sabores)
    id: "food_groups",
    label: "Food — grupos de escolha",
    fields: { ...ctx, name: s(120, true), description: s(300), kind: s(20, true), minSelect: int, maxSelect: int, sortOrder: int, active: bool },
    indexes: [k("i_company", "companyId")],
  },
  {
    // maxQty = quantas vezes a mesma opção pode ser pedida; skuId = produto do ERP (opcional agora; nota e estoque na Fase 5)
    id: "food_options",
    label: "Food — opções dos grupos",
    fields: { ...ctx, groupId: id(true), name: s(200, true), description: s(300), productId: id(), skuId: id(), maxQty: int, sortOrder: int, active: bool },
    indexes: [k("i_company", "companyId"), k("i_group", "groupId")],
  },
  {
    id: "food_item_groups",
    label: "Food — grupos de cada item",
    fields: { ...ctx, scopeKey: s(100, true), itemId: id(true), groupId: id(true), sortOrder: int, active: bool },
    indexes: [u("u_scope", "scopeKey"), k("i_company", "companyId")],
  },
  {
    // preço do item ou da opção; sizeId vazio = vale para todos os tamanhos. branchId fica SEMPRE vazio na Fase 1: o
    // campo e a chave já preveem preço por filial sem refazer a tabela (a leitura já prefere a linha da filial)
    id: "food_prices",
    label: "Food — preços",
    fields: { ...ctx, scopeKey: s(150, true), ownerType: s(20, true), ownerId: id(true), sizeId: id(), price: money, active: bool },
    indexes: [u("u_scope", "scopeKey"), k("i_company", "companyId")],
  },
  {
    // horário da semana (ownerType: "store" por filial | "category" | "item"); week = [{ day: 0-6, from: "18:00", to: "02:00" }]
    id: "food_schedules",
    label: "Food — horários",
    fields: { ...ctx, scopeKey: s(150, true), ownerType: s(20, true), ownerId: id(), week: json, active: bool },
    indexes: [u("u_scope", "scopeKey"), k("i_company", "companyId")],
  },
  {
    id: "food_special_days",
    label: "Food — feriados e dias especiais",
    fields: { ...ctx, scopeKey: s(100, true), date: date, closed: bool, shifts: json, reason: s(200), active: bool },
    indexes: [u("u_scope", "scopeKey"), k("i_company", "companyId")],
  },
  {
    // a filial não vende este item (sold = false). É separado da pausa: não tem prazo e não volta sozinho
    id: "food_branch_items",
    label: "Food — item por filial",
    fields: { ...ctx, scopeKey: s(100, true), itemId: id(true), sold: bool },
    indexes: [u("u_scope", "scopeKey"), k("i_company", "companyId")],
  },
  {
    // situação da pausa por filial e alvo (item ou opção): endsAt vazio = até alguém voltar; o histórico fica na auditoria
    id: "food_pauses",
    label: "Food — itens pausados",
    fields: { ...ctx, scopeKey: s(150, true), targetType: s(20, true), targetId: id(true), mode: s(20), startsAt: dt, endsAt: dt, reason: s(200), pausedByName: s(200), resumedAt: dt },
    indexes: [u("u_scope", "scopeKey"), k("i_company", "companyId")],
  },
  // Notas recebidas direto na SEFAZ (etapa 8, item 3): último NSU por CNPJ e ambiente (nunca anda para trás), última
  // consulta e quando a próxima fica liberada (regra de 1 hora e bloqueio por consumo indevido).
  {
    id: "dfe_nsu_state",
    label: "Notas recebidas — NSU e espera da SEFAZ",
    fields: {
      ...ctx, cnpj: s(14, true), environment: s(20, true), ultNSU: s(15), maxNSU: s(15), lastQueryAt: dt, nextAllowedAt: dt, waitReason: s(30),
      lastCStat: s(10), lastMessage: s(300), queryingUntil: dt,
    },
    indexes: [k("i_company", "companyId")],
  },
];

export const COLLECTION_MAP: Record<string, CollectionDef> = Object.fromEntries(COLLECTIONS.map((c) => [c.id, c]));

export type CollectionId = (typeof COLLECTIONS)[number]["id"];

export function getCollection(id: string): CollectionDef {
  const c = COLLECTION_MAP[id];
  if (!c) throw new Error(`Coleção desconhecida: ${id}`);
  return c;
}
