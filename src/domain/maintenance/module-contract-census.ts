import { listAll } from "@/lib/db";
import type { Doc, Filter, Store } from "@/lib/db/types";
import { unscoped } from "@/lib/db/scoped-store";
import { featureDefaultFor } from "@/lib/core/settings";
import { CONTRACTABLE, MODULE_MAP } from "@/lib/modules/catalog";
import { companyModulesId, decide } from "@/lib/modules/access";
import type { CompanyModulesDoc, ModuleDef } from "@/lib/modules/types";
import { contractModuleOfV1Key, contractOf, featureAllowedByContract, v1KeysForContract } from "../tenancy/contract";
import { resolveCode, unitByCode } from "../licensing/effective";

/**
 * Contagem SÓ DE LEITURA pedida pelo titular (22/12/2026): módulos pagos ligados e usados, com e sem o controle de
 * módulos aplicado. Não liga, não desliga e não grava nada (nem marca de execução). Escreve no registro do servidor
 * poucas linhas só com números: nenhum nome, CNPJ ou código de empresa.
 * Roda na rotina da madrugada (/api/keepalive, uma vez por dia), só na data autorizada, e é retirada depois.
 */
export const CENSUS_DATE = "2026-12-23";
export const USAGE_DAYS = 90;

type Evidence = { collection: string; filters?: Filter[]; date?: string };
const audits = (...actions: string[]): Evidence => ({ collection: "audit_logs", date: "occurredAt", filters: [["eq", "action", actions]] });
const auditPrefix = (prefix: string): Evidence => ({ collection: "audit_logs", date: "occurredAt", filters: [["startsWith", "action", prefix]] });
const rows = (collection: string, ...filters: Filter[]): Evidence => ({ collection, filters });
/** documento fiscal de verdade: ambiente de produção e autorizado (teste e simulação não contam como uso) */
const fiscal = (collection: string, ...filters: Filter[]): Evidence => rows(collection, ["eq", "environment", "producao"], ["notNull", "authorizedAt"], ...filters);

/** Prova de uso nos últimos 90 dias, por módulo. Módulo sem prova (só consulta em tela) sai em `semMedicaoDeUso`. */
export const EVIDENCE: Record<string, Evidence[]> = {
  "cadastros.produtos": [rows("products"), auditPrefix("product.")],
  "produtos.alteracao_massa": [audits("price.bulk_adjust", "product.bulk_edit")],
  "produtos.etiquetas": [audits("labels.print")],
  "produtos.balanca": [audits("scale.load_generate", "product.scale_update")],
  "produtos.promocoes": [rows("promotions"), rows("sale_items", ["notNull", "promoId"])],
  "produtos.kits": [audits("product.composition", "product.component_remove", "product.tech_sheet"), rows("sale_items", ["notNull", "components"])],
  "cadastros.clientes": [rows("customers"), auditPrefix("customer.")],
  "clientes.fidelidade": [audits("loyalty.earn", "loyalty.reverse"), rows("sale_payments", ["eq", "methodKind", "loyalty"])],
  "cadastros.fornecedores": [rows("suppliers"), auditPrefix("supplier.")],
  "caixa.operacao": [rows("cash_sessions")],
  "vendas.pdv": [rows("sales")],
  "vendas.devolucoes": [rows("returns")],
  "pdv.recebimento_crediario": [rows("sale_payments", ["eq", "methodKind", "crediario"])],
  "pdv.reserva_prevenda": [rows("stock_reservations", ["eq", "originType", "cart"])],
  "vendas.documentos": [rows("sales_documents")],
  "vendas.comissoes": [rows("titles", ["eq", "originType", "commission"]), audits("commission.close")],
  "ecommerce.catalogo": [audits("ecommerce.catalog_add", "ecommerce.listing_save")],
  "ecommerce.loja": [rows("online_orders")],
  "ecommerce.promocoes": [rows("store_coupons")],
  "ecommerce.banco": [rows("store_payouts"), audits("ecommerce.reconcile")],
  "ecommerce.canais": [audits("ecommerce.channel_prepare", "channel.prepare")],
  "estoque.gestao": [rows("stock_movements")],
  "estoque.transferencias": [rows("transfers")],
  "estoque.inventario": [rows("inventories")],
  "estoque.lotes": [rows("stock_movements", ["notNull", "lot"]), audits("product.lot_control_on")],
  "compras.reposicao": [audits("replenishment.drafts")],
  "compras.pedidos": [rows("purchase_orders")],
  "compras.cotacoes": [rows("quotations")],
  "compras.aprovacoes": [rows("purchase_requests"), rows("approval_decisions")],
  "compras.recebimento": [rows("receipts")],
  "compras.nota_a_confirmar": [audits("receipt.pending_invoice_create")],
  "compras.cte": [rows("inbound_ctes")],
  "compras.precificacao": [audits("receipt.pricing")],
  "financeiro.contas_receber": [rows("titles", ["eq", "kind", "receivable"])],
  "financeiro.inadimplencia": [audits("sale.overdue_warning", "sale.overdue_release")],
  "financeiro.cobranca_whatsapp": [audits("title.collection_notice")],
  "financeiro.carne": [audits("title.carne_print")],
  "financeiro.contas_pagar": [rows("titles", ["eq", "kind", "payable"])],
  "financeiro.baixa_lote": [audits("settlement.batch")],
  "financeiro.conciliacao": [rows("bank_imports"), rows("reconciliations")],
  "financeiro.taxas_adquirente": [audits("card.acquirer_import"), rows("sale_payments", ["notNull", "feeRule"])],
  "financeiro.exportacao_dominio": [audits("dominio.export")],
  "fiscal.nfce": [fiscal("fiscal_documents", ["eq", "model", "nfce"])],
  "fiscal.nfe": [fiscal("fiscal_documents", ["eq", "model", "nfe"])],
  "fiscal.nfse": [fiscal("fiscal_documents", ["eq", "model", "nfse"])],
  "fiscal.livro_entradas": [audits("receipt.no_stock")],
  "fiscal.sped": [audits("files.generate")],
  "fiscal.sintegra": [audits("sintegra.generate")],
  "fiscal.tributacao_avancada": [audits("tax_complete.settings", "nature.save", "simples_credit.save")],
  "fiscal.reforma_tributaria": [audits("product.reform")],
  "gestao.metas": [rows("goals")],
  "implantacao.importacao": [rows("product_imports"), audits("data.import")],
  "integracao.contabilidade": [audits("accounting.link_accept", "export.send", "client.link_accept")],
  "contabil.carteira": [rows("accounting_clients")],
  "contabil.entregas": [rows("accounting_deliveries")],
  "contabil.certificados": [rows("certificate_requests", ["ne", "channel", "network"])],
  "rede.parceiro": [auditPrefix("network.")],
  "rede.vendas": [audits("network.sale")],
  "rede.vouchers_cupons": [audits("network.voucher_purchase", "network.coupon_create", "network.voucher_package")],
  "rede.renovacoes": [audits("network.renewal_contact")],
  "rede.financeiro": [rows("cert_wallet_moves"), audits("network.billing_agreement")],
  "vendas.consulta_precos": [{ collection: "price_check_devices", date: "lastSeenAt" }],
  "fiscal.mdfe_carga_propria": [fiscal("mdfe_documents")],
  "fiscal.cte_emissao": [fiscal("cte_documents")],
  "fiscal.ciot": [rows("ciot_operations", ["eq", "environment", "producao"], ["notNull", "ciot"])],
  "vendas.pdv_offline": [rows("pdv_offline_sales")],
};

/** Módulos que abrem sem depender de chave: os recursos deles em Parâmetros são só partes opcionais. */
const OPEN_WITHOUT_SWITCH = new Set(["cadastros.clientes", "cadastros.fornecedores", "vendas.pdv", "estoque.inventario", "compras.recebimento", "financeiro.contas_receber", "fiscal.nfce", "fiscal.nfe"]);

export type ModuleNumbers = { ligadoSemControle: number; usadoSemControle: number; usadoForaDoContrato: number; ligadoComControle: number; usadoComControle: number };
export interface ModuleContractCensus {
  empresas: { total: number; demonstracao: number; reais: number; comControle: number; emObservacao: number; semControle: number; plataforma: number };
  semControle: { comContratoRegistrado: number; semContratoRegistrado: number; comAcesso90d: number; varejo: number; escritorio: number; certificacao: number; inativas: number };
  semMedicaoDeUso: number;
  modulos: Record<string, ModuleNumbers>;
}

/** Recurso ligado na empresa ou em alguma filial, com a mesma regra da tela (padrão do tipo e contrato). */
function switchedOn(company: Doc, settings: Doc[], def: ModuleDef): boolean {
  const parent = def.parent ? MODULE_MAP.get(def.parent) : undefined;
  if (parent && !switchedOn(company, settings, parent)) return false;
  const features = def.surfaces.features ?? [];
  if (!features.length || OPEN_WITHOUT_SWITCH.has(def.key)) return true;
  return features.some((f) => {
    if (!featureAllowedByContract(company, f)) return false;
    const own = settings.filter((s) => s.key === `feature.${f}`);
    const general = own.find((s) => !s.branchId);
    return Boolean(general ? general.value : featureDefaultFor(f, company.kind)) || own.some((s) => s.branchId && s.value === true);
  });
}

/** Chaves contratadas segundo o que está registrado (licença do Interos ou contrato do provisionamento); null = nada registrado. */
async function contractedKeys(company: Doc, license: Doc | undefined): Promise<Set<string> | null> {
  if (license?.snapshot && Number(license.licenseVersion ?? 0) > 0) {
    const out = new Set<string>();
    for (const it of (license.snapshot.items ?? []) as Array<{ code: string; state: string }>)
      if (it.state !== "inactive") for (const u of resolveCode(it.code).units) out.add(unitByCode(u)?.v1Key ?? "");
    return out;
  }
  const contract = contractOf(company);
  return contract ? new Set(await v1KeysForContract(contract.modules, company.kind ?? "retail")) : null;
}

async function used(base: Store, companyId: string, key: string, since: string): Promise<boolean> {
  for (const e of EVIDENCE[key] ?? []) {
    const r = await base.list(e.collection, { filters: [["eq", "companyId", companyId], ["gte", e.date ?? "createdAt", since], ...(e.filters ?? [])], limit: 1, total: false });
    if (r.items.length) return true;
  }
  return false;
}

export async function moduleContractCensus(store: Store, now = new Date()): Promise<ModuleContractCensus> {
  const base = unscoped(store);
  const since = new Date(now.getTime() - USAGE_DAYS * 86400000).toISOString();
  const companies = await listAll(base, "companies");
  const real = companies.filter((c) => !c.isDemo);
  const states = new Map((await listAll(base, "company_modules")).map((m) => [m.id, m as unknown as CompanyModulesDoc]));
  const licenses = new Map((await listAll(base, "company_licenses")).map((l) => [l.companyId, l]));
  const accessed = new Set<string>();
  for (const u of await listAll(base, "users")) if (!u.isDemo && u.lastAccessAt && String(u.lastAccessAt) >= since) for (const c of u.companyIds ?? []) accessed.add(c);
  const out: ModuleContractCensus = {
    empresas: { total: companies.length, demonstracao: companies.length - real.length, reais: real.length, comControle: 0, emObservacao: 0, semControle: 0, plataforma: real.filter((c) => c.isPlatform).length },
    semControle: { comContratoRegistrado: 0, semContratoRegistrado: 0, comAcesso90d: 0, varejo: 0, escritorio: 0, certificacao: 0, inativas: 0 },
    semMedicaoDeUso: CONTRACTABLE.filter((m) => m.availability !== "planned" && !EVIDENCE[m.key]).length,
    modulos: {},
  };
  const modules = CONTRACTABLE.filter((m) => m.availability !== "planned");
  for (const m of modules) out.modulos[m.key] = { ligadoSemControle: 0, usadoSemControle: 0, usadoForaDoContrato: 0, ligadoComControle: 0, usadoComControle: 0 };
  for (const c of real) {
    const doc = states.get(companyModulesId(c.id)) ?? null;
    const mode = doc?.mode ?? "legacy";
    const enforced = mode === "enforced";
    const kind = (c.kind ?? "retail") as "retail" | "accounting" | "certification";
    const contract = contractOf(c);
    const keys = await contractedKeys(c, licenses.get(c.id));
    if (enforced) out.empresas.comControle += 1;
    else {
      if (mode === "shadow") out.empresas.emObservacao += 1;
      else out.empresas.semControle += 1;
      out.semControle[keys ? "comContratoRegistrado" : "semContratoRegistrado"] += 1;
      if (accessed.has(c.id)) out.semControle.comAcesso90d += 1;
      out.semControle[kind === "retail" ? "varejo" : kind === "accounting" ? "escritorio" : "certificacao"] += 1;
      if (c.status !== "active") out.semControle.inativas += 1;
    }
    const settings = await listAll(base, "settings", { filters: [["eq", "companyId", c.id]] });
    const results = await inGroups(modules, 6, async (m) => ({ m, was: await used(base, c.id, m.key, since) }));
    for (const { m, was } of results) {
      const n = out.modulos[m.key];
      // sem controle, o contrato registrado ainda restringe por área (perfil do usuário): área fora dele não conta como ligada
      const area = contractModuleOfV1Key(m.key);
      const open = enforced ? decide(doc, m.key, kind).level === "full" : !(contract && area && !contract.modules.includes(area));
      const on = m.kinds.includes(kind) && open && switchedOn(c, settings, m);
      if (enforced) {
        if (on) n.ligadoComControle += 1;
        if (was) n.usadoComControle += 1;
      } else {
        if (on) n.ligadoSemControle += 1;
        if (was) n.usadoSemControle += 1;
        if (was && keys && !keys.has(m.key)) n.usadoForaDoContrato += 1;
      }
    }
  }
  return out;
}

async function inGroups<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

/** Escreve os números no registro do servidor (linhas curtas: o registro corta linhas longas). */
export async function logModuleContractCensus(store: Store, now = new Date()): Promise<ModuleContractCensus> {
  const r = await moduleContractCensus(store, now);
  const { modulos, ...totals } = r;
  console.info(`[modulos_contrato] ${JSON.stringify(totals)}`);
  // por módulo: [ligado sem controle, usado sem controle, usado fora do contrato, ligado com controle, usado com controle]
  const entries = Object.entries(modulos).map(([k, n]) => [k, [n.ligadoSemControle, n.usadoSemControle, n.usadoForaDoContrato, n.ligadoComControle, n.usadoComControle]] as const);
  for (let i = 0; i < entries.length; i += 25) console.info(`[modulos_contrato_${i / 25 + 1}] ${JSON.stringify(Object.fromEntries(entries.slice(i, i + 25)))}`);
  return r;
}

/** Só na madrugada autorizada: fora da data, nem abre o banco. Nunca atrapalha a rotina que a chama. */
export async function runModuleContractCensusOnce(store: Store, now = new Date()): Promise<boolean> {
  if (now.toISOString().slice(0, 10) !== CENSUS_DATE || now.getUTCHours() >= 9) return false;
  try {
    await logModuleContractCensus(store, now);
    return true;
  } catch (e) {
    console.error(`[modulos_contrato] não concluída: ${(e as Error)?.name ?? "erro"}`);
    return false;
  }
}
