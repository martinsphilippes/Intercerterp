/**
 * Catálogo hierárquico v2 (Fase 3; versão 2.0.0 validada pelo titular em 11/12/2026): Produto → Módulo (NN) →
 * Submódulo (NN.SS) → Recurso (NN.SS.RR) → Permissão. Mudança no conteúdo comercial das unidades pede versão nova
 * (ver o teste "versão publicada" em tests/modules-catalog-v2.test.ts).
 *
 * Entradas (todas versionadas no repositório):
 *  - docs/MODULE_CATALOG/taxonomia-referencia.txt — taxonomia mínima do titular (literal)
 *  - docs/MODULE_CATALOG/extras.tsv               — funcionalidades existentes fora da taxonomia (módulos 51+ e submódulos novos)
 *  - docs/MODULE_CATALOG/auditoria/*.tsv          — status e evidência de cada código, auditado no código-fonte
 *  - docs/MODULE_CATALOG/duplicidades.tsv         — proprietário técnico e aliases
 *  - docs/MODULE_CATALOG/classificacao.tsv        — ajustes de classificação (PERMISSÃO, INTEGRAÇÃO, CORE…)
 *  - docs/MODULE_CATALOG/unidades-previstas.tsv   — unidades previstas (Food): dependências e tipos, sem contar como unidade
 *  - src/lib/modules/catalog.ts                   — catálogo v1 (runtime): unidades contratáveis e dependências
 *
 * Saídas: docs/MODULE_CATALOG/catalogo-modulos-erp-v2.json e docs/MODULE_CATALOG/catalogo-v2.md
 *   npx tsx scripts/modules/build-catalog-v2.ts [--check]
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { MODULES_CATALOG, MODULE_MAP } from "../../src/lib/modules/catalog";
import { PLATFORM_ACTIONS, SPECIAL_ACTIONS } from "../../src/lib/permissions";
import { CONTRACT_MODULES, CONTRACT_MODULE_V1_KEYS } from "../../src/domain/tenancy/contract";

const ROOT = path.join(__dirname, "../..");
const DIR = path.join(ROOT, "docs/MODULE_CATALOG");
const CREATED = "2026-11-26";
export const CATALOG_V2_VERSION = "2.8.26-proposta";

export type DevStatus = "OP" | "PARC" | "FALHA" | "DEV" | "PLAN" | "NAO" | "EXT" | "DESC";
export const DEV_STATUS_LABEL: Record<DevStatus, string> = {
  OP: "Implementado e operacional", PARC: "Implementado parcialmente", FALHA: "Implementado, mas com falhas", DEV: "Em desenvolvimento",
  PLAN: "Planejado", NAO: "Não implementado", EXT: "Dependente de integração externa", DESC: "Descontinuado",
};
export type CommercialClass = "CORE" | "MODULO_COMERCIAL" | "ADD_ON" | "INTEGRACAO" | "RECURSO_COMPARTILHADO" | "PERMISSAO" | "RECURSO_FUTURO";

/** Slug do módulo (nível 2) — estável. */
export const MODULE_SLUG: Record<string, string> = {
  "01": "cadastros", "02": "fiscal_config", "03": "fiscal_entrada", "04": "fiscal_emissao", "05": "compras", "06": "vendas", "07": "pdv",
  "08": "trocas", "09": "produtos", "10": "estoque", "11": "catalogo", "12": "ecommerce", "13": "whatsapp", "14": "food", "15": "composicao",
  "16": "pcp", "17": "logistica", "18": "financeiro", "19": "bancos", "20": "crm", "21": "bi", "22": "contabil", "23": "equipamentos",
  "24": "admin", "25": "precificacao", "26": "servicos", "27": "contratos", "28": "locacoes", "29": "patrimonio", "30": "manutencao",
  "31": "rh", "32": "tarefas", "33": "documentos", "34": "multiempresa", "35": "marketplaces", "36": "pagamentos", "37": "apps",
  "38": "automacao", "39": "qualidade", "40": "frotas", "41": "wms", "42": "comex", "43": "vendas_externas", "44": "agenda",
  "45": "garantias", "46": "supermercado", "47": "moda", "48": "certificacao", "49": "suporte", "50": "configuracoes",
};

/** Unidade renomeada mantém o slug publicado (o Interos já leu): código → slug fixo. */
const PINNED_SLUGS: Record<string, string> = {
  "07.27": "pdv.recebimento_parcelas_crediario_pdv",
};
const STOP = new Set(["de", "da", "do", "das", "dos", "e", "em", "por", "para", "com", "a", "o", "as", "os", "na", "no", "ao"]);
export function slugify(name: string): string {
  return name
    .normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w && !STOP.has(w)).join("_").slice(0, 60);
}
/** ID interno imutável: derivado do código NA CRIAÇÃO e gravado no JSON; nunca recalculado para um código existente. */
const stableId = (code: string) => {
  const h = crypto.createHash("sha256").update(`intercert-erp|${code}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

interface Node {
  id: string;
  code: string;
  level: "module" | "submodule" | "resource";
  name: string;
  technicalName: string;
  slug: string;
  description: string;
  parent: string | null;
  origin: "taxonomia" | "auditoria";
  devStatus: DevStatus;
  devStatusLabel: string;
  availability: "disponivel" | "indisponivel";
  commercialClass: CommercialClass;
  technicalClass: "core" | "commercial" | "addon" | "integration" | "shared" | "permission" | "future";
  aliasOf: string | null;
  aliases: string[];
  reuses: string | null;
  v1Keys: string[];
  commercialUnit: string | null;
  includedIn: string | null;
  /**
   * Dependências entre unidades v2: `required` (todas), `requiredAnyOf` (de cada grupo, basta uma) e `optional`
   * (integrações que acrescentam função).
   */
  dependencies: { required: string[]; requiredAnyOf: string[][]; optional: string[] };
  /** só nas unidades comerciais: vendável hoje (homologação), incluída ao contratar o módulo NN e tipos de empresa */
  sellable?: boolean;
  includedInParent?: boolean;
  companyKinds?: string[];
  routes: string[];
  apis: string[];
  permissions: string[];
  evidence: string[];
  notes: string;
  version: string;
  createdAt: string;
  updatedAt: string;
}

/** Todos os arquivos do repositório (para resolver evidências abreviadas como "schema.ts:228"). */
let FILES: string[] | null = null;
function repoFiles(): string[] {
  if (FILES) return FILES;
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name.startsWith(".")) continue;
      const p = d ? `${d}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p);
      else out.push(p);
    }
  };
  for (const d of ["src", "public", "docs", "tests", "scripts"]) walk(d);
  return (FILES = out);
}

/**
 * Evidência "arquivo:linhas[ anotação]" separada por ";". Caminho abreviado é resolvido pelo nome do arquivo,
 * preferindo a pasta da evidência anterior. Diretórios (ex.: src/app/(app)/pdv) também valem.
 */
export function resolveEvidence(raw: string): string[] {
  const out: string[] = [];
  let prevDir = "";
  for (const part of raw.split(";")) {
    let tok = part.trim().split(/\s+/)[0] ?? "";
    if (!tok || tok === "-") continue;
    tok = tok.replace(/^\(app\)\//, "src/app/(app)/").replace(/\/\*$/, "");
    const [file, lines] = tok.split(/:(?=[\d,-]+$)/);
    let resolved = file;
    if (!fs.existsSync(path.join(ROOT, file))) {
      const base = path.basename(file);
      const hits = repoFiles().filter((f) => f === file || f.endsWith("/" + file) || (!file.includes("/") && path.basename(f) === base));
      resolved = hits.find((h) => prevDir && h.startsWith(prevDir)) ?? hits.find((h) => h.startsWith("src/")) ?? hits[0] ?? file;
    }
    prevDir = path.dirname(resolved);
    out.push(lines ? `${resolved}:${lines}` : resolved);
  }
  return out;
}

function readTsv(file: string): string[][] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter((l) => l.trim() && !l.startsWith("#")).map((l) => l.split("\t").map((c) => c.trim()));
}

export function buildCatalogV2() {
  const nodes = new Map<string, Node>();
  const blank = (code: string, name: string, level: Node["level"], parent: string | null, origin: Node["origin"]): Node => ({
    id: stableId(code), code, level, name, technicalName: "", slug: "", description: name, parent, origin, devStatus: "NAO", devStatusLabel: "", availability: "indisponivel",
    commercialClass: "RECURSO_FUTURO", technicalClass: "future", aliasOf: null, aliases: [], reuses: null, v1Keys: [], commercialUnit: null, includedIn: null,
    dependencies: { required: [], requiredAnyOf: [], optional: [] }, routes: [], apis: [], permissions: [], evidence: [], notes: "", version: "2.0.0", createdAt: CREATED, updatedAt: CREATED,
  });
  // 1. taxonomia literal
  let mod = "";
  for (const line of fs.readFileSync(path.join(DIR, "taxonomia-referencia.txt"), "utf8").split("\n")) {
    const m = /^MÓDULO (\d\d) — (.+)$/.exec(line);
    if (m) {
      mod = m[1];
      nodes.set(mod, blank(mod, m[2], "module", null, "taxonomia"));
      continue;
    }
    const s = /^(\d\d\.\d\d) — (.+)$/.exec(line);
    if (s) nodes.set(s[1], blank(s[1], s[2], "submodule", mod, "taxonomia"));
  }
  // 2. funcionalidades encontradas fora da taxonomia (código, nome, nível, pai, slug do módulo quando 51+)
  for (const [code, name, , , , moduleSlug] of readTsv(path.join(DIR, "extras.tsv"))) {
    const level: Node["level"] = /^\d\d$/.test(code) ? "module" : /^\d\d\.\d\d$/.test(code) ? "submodule" : "resource";
    const parent = level === "module" ? null : code.split(".").slice(0, -1).join(".");
    if (nodes.has(code)) throw new Error(`extras.tsv: código já existe na taxonomia: ${code}`);
    nodes.set(code, blank(code, name, level, parent, "auditoria"));
    if (level === "module" && moduleSlug) MODULE_SLUG[code] = moduleSlug;
  }
  // 3. auditoria (status + evidência + chaves v1 citadas entre colchetes)
  const audited = new Set<string>();
  const auditDir = path.join(DIR, "auditoria");
  const extraRows = readTsv(path.join(DIR, "extras.tsv")).map(([code, , status, evidence, note]) => [code, status, evidence, note]);
  const rows = [...(fs.existsSync(auditDir) ? fs.readdirSync(auditDir).filter((f) => f.endsWith(".tsv")).sort().flatMap((f) => readTsv(path.join(auditDir, f))) : []), ...extraRows];
  for (const [code, status, evidence, note] of rows) {
    const n = nodes.get(code);
    if (!n) continue;
    if (n.level !== "module") audited.add(code);
    n.devStatus = (["OP", "PARC", "FALHA", "DEV", "PLAN", "NAO", "EXT", "DESC"].includes(status) ? status : "NAO") as DevStatus;
    n.evidence = evidence && evidence !== "-" ? resolveEvidence(evidence) : [];
    n.v1Keys = [...new Set([...(note ?? "").matchAll(/\b([a-z]+\.[a-z_]+)\b/g)].map((m) => m[1]).filter((k) => MODULE_MAP.has(k)))];
    n.notes = (note ?? "").replace(/\[[^\]]+\]/g, "").trim();
  }
  // 4. classificação
  const overrides = new Map(readTsv(path.join(DIR, "classificacao.tsv")).map(([code, cls, perms, note]) => [code, { cls: cls as CommercialClass, perms: perms && perms !== "-" ? perms.split(",") : [], note }]));
  for (const n of nodes.values()) {
    if (n.level === "module") continue;
    // EXT: a parte do ERP existe e está testada; a operação real depende do provedor externo (não liberável ainda)
    const implemented = ["OP", "PARC", "FALHA", "EXT"].includes(n.devStatus);
    const v1 = n.v1Keys.map((k) => MODULE_MAP.get(k)!);
    let cls: CommercialClass = "RECURSO_FUTURO";
    if (n.devStatus === "EXT" && !v1.length) cls = "INTEGRACAO";
    else if (implemented) {
      if (v1.some((d) => d.classification === "platform")) cls = "CORE";
      else if (v1.some((d) => d.classification === "technical")) cls = "RECURSO_COMPARTILHADO";
      else if (v1.some((d) => d.classification === "commercial")) cls = "MODULO_COMERCIAL";
      else if (v1.some((d) => d.classification === "optional_function")) cls = "ADD_ON";
      else cls = "ADD_ON";
    }
    const o = overrides.get(n.code);
    if (o && (implemented || o.cls === "RECURSO_FUTURO" || o.cls === "INTEGRACAO")) cls = o.cls;
    if (o?.perms.length) n.permissions = o.perms;
    if (o?.note) n.notes = [n.notes, o.note].filter(Boolean).join(" · ");
    n.commercialClass = cls;
  }
  // 5. duplicidades: aliases e reusos
  for (const [alias, owner, rel, note] of readTsv(path.join(DIR, "duplicidades.tsv"))) {
    const a = nodes.get(alias);
    const o = nodes.get(owner);
    if (!a || !o || rel === "-") continue;
    if (rel === "alias") {
      a.aliasOf = owner;
      o.aliases.push(alias);
    } else a.reuses = owner;
    a.notes = [a.notes, note].filter(Boolean).join(" · ");
  }
  // 6. unidade comercial: definida explicitamente por chave v1 (unidades.tsv); os demais códigos que citam a chave vêm incluídos nela
  const unitOfV1 = new Map<string, string>();
  for (const [k, code] of readTsv(path.join(DIR, "unidades.tsv"))) {
    if (!MODULE_MAP.has(k)) throw new Error(`unidades.tsv: chave v1 inexistente ${k}`);
    const n = nodes.get(code);
    if (!n) throw new Error(`unidades.tsv: código v2 inexistente ${code}`);
    unitOfV1.set(k, code);
    if (!n.v1Keys.includes(k)) n.v1Keys.unshift(k);
  }
  const outside = new Map(readTsv(path.join(DIR, "sem-unidade.tsv")).map(([code, why]) => [code, why]));
  for (const [code, why] of outside) {
    const n = nodes.get(code);
    if (!n) throw new Error(`sem-unidade.tsv: código v2 inexistente ${code}`);
    if (unitOfV1.size && [...unitOfV1.values()].includes(code)) throw new Error(`sem-unidade.tsv: ${code} é unidade comercial`);
    n.notes = [n.notes, `Fora de unidade comercial: ${why}`].filter(Boolean).join(" · ");
  }
  const ordered = [...nodes.values()].filter((n) => n.level !== "module").sort((a, b) => a.code.localeCompare(b.code));
  const units = new Set(unitOfV1.values());
  for (const n of ordered) {
    if (n.aliasOf) {
      n.includedIn = n.aliasOf;
      continue;
    }
    if (units.has(n.code)) {
      n.commercialUnit = n.code;
      continue;
    }
    if (!["OP", "PARC", "FALHA", "EXT"].includes(n.devStatus)) continue;
    // fora de unidade comercial por decisão do titular (sem-unidade.tsv): mantém as chaves v1 só como rastreabilidade
    if (outside.has(n.code)) continue;
    const unit = n.v1Keys.map((k) => unitOfV1.get(k)).find(Boolean);
    if (unit) n.includedIn = unit;
  }
  // 7. dependências derivadas do grafo v1 (já validado sem ciclos), traduzidas para unidades v2
  for (const n of ordered) {
    if (!n.commercialUnit) continue;
    const req = new Set<string>();
    const opt = new Set<string>();
    for (const k of n.v1Keys) {
      const d = MODULE_MAP.get(k);
      for (const r of [...(d?.parent ? [d.parent] : []), ...(d?.requires ?? [])]) {
        const u = unitOfV1.get(r);
        if (u && u !== n.code) req.add(u);
      }
      for (const i of d?.optionalIntegrations ?? []) {
        const u = unitOfV1.get(i.module);
        if (u && u !== n.code) opt.add(u);
      }
    }
    // unidade maior que já inclui outra (impliedBy do v1, ex.: Loja virtual inclui o Catálogo público): exige a menor
    for (const m of MODULES_CATALOG) {
      if (!(m.impliedBy ?? []).some((k) => n.v1Keys.includes(k))) continue;
      const u = unitOfV1.get(m.key);
      if (u && u !== n.code) req.add(u);
    }
    // grupos "basta um" (requiresAny do v1), traduzidos para unidades; grupo sem unidade v2 não entra
    const anyOf: string[][] = [];
    for (const k of n.v1Keys) {
      for (const group of MODULE_MAP.get(k)?.requiresAny ?? []) {
        const units = [...new Set(group.map((g) => unitOfV1.get(g)).filter((u): u is string => Boolean(u) && u !== n.code))].sort();
        if (units.length && !anyOf.some((a) => a.join("|") === units.join("|"))) anyOf.push(units);
      }
    }
    n.dependencies = { required: [...req].sort(), requiredAnyOf: anyOf, optional: [...opt].filter((x) => !req.has(x) && !anyOf.flat().includes(x)).sort() };
    // vendável (decisão do titular: dependente de integração externa ou em desenvolvimento só depois da homologação),
    // incluída no módulo NN (unidade principal; adicionais exigem item próprio) e tipos de empresa em que vale
    n.sellable = ["OP", "PARC", "FALHA"].includes(n.devStatus);
    n.includedInParent = n.commercialClass === "MODULO_COMERCIAL";
    n.companyKinds = [...new Set(n.v1Keys.flatMap((k) => MODULE_MAP.get(k)?.kinds ?? []))].sort();
  }
  // 8. rotas, APIs e permissões (evidência do app + superfícies v1 da unidade)
  for (const n of nodes.values()) {
    for (const e of n.evidence) {
      const file = e.split(":")[0];
      const m = /^src\/app\/(.+)\/(page\.tsx|route\.ts)$/.exec(file);
      if (!m) continue;
      const route = "/" + m[1].split("/").filter((s) => !/^\(.+\)$/.test(s)).join("/");
      (route.startsWith("/api/") ? n.apis : n.routes).push(route);
    }
    if (n.commercialUnit) {
      for (const k of n.v1Keys) {
        const d = MODULE_MAP.get(k)!;
        n.permissions.push(...(d.surfaces.permissions ?? []));
        if (!n.routes.length) n.routes.push(...(d.surfaces.routes ?? []));
        n.apis.push(...(d.surfaces.apis ?? []), ...(d.surfaces.webhooks ?? []));
      }
    }
    n.routes = [...new Set(n.routes)];
    n.apis = [...new Set(n.apis)];
    n.permissions = [...new Set(n.permissions)];
  }
  // 9. campos derivados, módulos e disponibilidade
  const slugs = new Set<string>();
  for (const n of [...nodes.values()].sort((a, b) => a.code.localeCompare(b.code))) {
    const ms = MODULE_SLUG[n.code.slice(0, 2)] ?? `modulo_${n.code.slice(0, 2)}`;
    n.slug = n.level === "module" ? ms : (PINNED_SLUGS[n.code] ?? `${ms}.${slugify(n.name)}`);
    if (slugs.has(n.slug)) n.slug = `${n.slug}_${n.code.replace(/\./g, "_")}`;
    slugs.add(n.slug);
    n.technicalName = n.slug.replace(/\./g, "__");
    if (n.level === "module") {
      const kids = [...nodes.values()].filter((k) => k.parent === n.code);
      const impl = kids.filter((k) => ["OP", "PARC", "FALHA"].includes(k.devStatus));
      n.devStatus = !impl.length ? (kids.some((k) => k.devStatus === "EXT") ? "EXT" : "NAO") : impl.length === kids.length && impl.every((k) => k.devStatus === "OP") ? "OP" : "PARC";
      n.commercialClass = ["24", "49"].includes(n.code) ? "CORE" : impl.length ? "MODULO_COMERCIAL" : "RECURSO_FUTURO";
      n.v1Keys = [...new Set(kids.flatMap((k) => k.v1Keys))];
    }
    n.devStatusLabel = DEV_STATUS_LABEL[n.devStatus];
    // só funcionalidade operacional e validada pode ser liberada pelo Interos
    n.availability = n.devStatus === "OP" && n.commercialClass !== "RECURSO_FUTURO" ? "disponivel" : "indisponivel";
    n.technicalClass = ({ CORE: "core", MODULO_COMERCIAL: "commercial", ADD_ON: "addon", INTEGRACAO: "integration", RECURSO_COMPARTILHADO: "shared", PERMISSAO: "permission", RECURSO_FUTURO: "future" } as const)[n.commercialClass];
  }
  const all = [...nodes.values()].sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }));
  return { nodes: all, audited, unitOfV1 };
}

export function catalogV2Document() {
  const { nodes, audited, unitOfV1 } = buildCatalogV2();
  const count = (f: (n: Node) => boolean) => nodes.filter(f).length;
  const v1Unmapped = MODULES_CATALOG.filter((m) => (m.classification === "commercial" || m.classification === "optional_function") && m.availability !== "planned" && !unitOfV1.has(m.key)).map((m) => m.key);
  return {
    catalog: "catalogo-modulos-erp-v2",
    catalogVersion: CATALOG_V2_VERSION,
    status: "Proposta 2.8.26 (23/12/2026, venda sem nota): permissão nova na Frente de caixa para desmarcar “Emitir NFC-e” e relatório “Vendas sem nota”. Nenhum código, preço, pacote ou unidade mudou; continuam 73 unidades e 63 vendáveis. Antes: proposta 2.8.25 (23/12/2026, NFC-e com devoluções): a 04.02 (NFC-e) passa a exigir a 08.04 (Devolução de produto) e, por ela, a 07.01 (Frente de caixa). Vale para contratação nova; empresa que já tem a 04.02 sem a 08.04 não muda sozinha. O modelo Varejo essencial, no Interos, deve incluir a 08.04 na base. Nenhum código, nome ou preço mudou; continuam 73 unidades e 63 vendáveis. Antes: proposta 2.8.24 (23/12/2026, prova da maquininha): tela e permissão temporárias, só da plataforma, para conferir o que o Mercado Pago devolve num pagamento pequeno; saem depois da prova. Nenhum código, preço, pacote ou unidade mudou; continuam 73 unidades e 63 vendáveis. Antes: proposta 2.8.23 (22/12/2026, reforma tributária na nota de serviço): a Reforma tributária passa a valer também para quem tem só a nota de serviço; tela e permissão novas só da plataforma para as alíquotas do IBS e da CBS por data. Nenhum código, preço, pacote ou unidade vendável mudou; continuam 73 unidades e 63 vendáveis. Antes: proposta 2.8.22 (22/12/2026, Food, fase 2 — dependências): a unidade prevista 14.36 Pedidos do Food passa a depender também de 07.01 Frente de caixa (que já traz 07.02 Abertura de caixa e a pré-venda) e de 04.02 Emissão de NFC-e, por causa do \"Enviar para o caixa\"; continua PLAN e não vendável. Nenhuma unidade existente mudou; continuam 73 unidades e 63 vendáveis. Antes: proposta 2.8.21 (22/12/2026, Food, fase 1 — cardápio): lista nova `plannedUnits` com as unidades previstas do Food (14.01 Cardápio digital, 14.36 Pedidos do Food e 14.09 Painel de cozinha), só para varejo e não vendáveis até o teste real; 14.01, 14.12, 14.13, 14.32 e 14.33 passam de não implementado para em desenvolvimento; item novo 14.36, PLAN. Nenhum código, dependência ou composição de unidade existente mudou; continuam 73 unidades e 63 vendáveis. Antes: proposta 2.8.20 (19/12/2026, etapa 9, catálogo e textos — item 2.5, nota do 04.07 e frase do 38.01): item novo 07.30 Programa de caixa (instalado no computador do caixa), PLAN, sem unidade — projeto próprio para depois do teste final; as notas do 23.17 e do 07.29 dizem que o mesmo programa vai servir aos três (NFC-e sem internet, impressão direta e maquininha integrada); regra de implantação nas notas do 07.18 e do 04.02: loja com NFC-e precisa de internet reserva (chip ou roteador 4G); nota do 04.07: aprovada junto com o teste A1, com a ressalva da transferência em homologação na primeira loja com duas filiais; nota do 38.01 limpa. Nenhuma situação mudou; continuam 73 unidades e 63 vendáveis. Antes: proposta 2.8.19 (19/12/2026, etapa 9, item 2.4 — QR Code versão 3 em produção): no SEFAZ direto a NFC-e sai com o QR Code versão 3 (sem CSC) em homologação e em produção; a versão 2 (com CSC) continua como opção da filial, só em produção e desmarcada por padrão. Só a nota do 04.02 mudou; nenhuma situação, unidade ou contagem mudou (73 unidades, 63 vendáveis). Antes: proposta 2.8.18 (19/12/2026, etapa 9, item 2.3 — regra por UF e liberação da produção): a produção do SEFAZ direto continua recusada por padrão e passa só com a liberação por filial e por modelo (NF-e e NFC-e separadas), feita pelo administrador da plataforma em Administração › Liberação da produção fiscal; o sistema confere sozinho (teste de conexão 107 e, na primeira filial de cada UF, nota do modelo autorizada em homologação por aquela filial; na NFC-e, o contador que deu o OK e a data); Santa Catarina fica sem NFC-e enquanto não houver programa de caixa homologado no estado; a primeira nota de produção de cada UF avisa a plataforma; as notas do 04.01 e do 04.02 passam a dizer o que OP quer dizer depois dos testes — homologação provada; produção liberada por loja; nenhuma situação mudou; seguem 73 unidades (63 vendáveis). Antes: proposta 2.8.17 (19/12/2026, etapa 9, item 2.2 — PDV no celular): a tela de conclusão da venda passa a caber no celular (sem rolar para o lado) e o PDV em celular e tablet lê o código de barras pela câmera, com o mesmo leitor da consulta de preços e os mesmos limites (navegador com leitor embutido — Chrome no Android; no iPhone, leitor ou digitação); só a nota e a evidência do 07.24 mudaram (segue PARC até o teste F6); seguem 73 unidades (63 vendáveis). Antes: proposta 2.8.16 (19/12/2026, etapa 9, item 2.1 — caixa preparado × NFC-e): ao habilitar a NFC-e numa filial, o preparo dos caixas dela para vender sem internet é revogado (o aparelho descarta no próximo contato com o servidor e avisa o operador), e a venda sem internet que chegar de filial que já emite NFC-e não entra calada: vira pendência para o gerente, com o motivo; só a nota do 07.18 mudou; seguem 73 unidades (63 vendáveis). Antes: proposta 2.8.15 (19/12/2026, decisões do titular da etapa 8 sobre maquininha, WhatsApp e impressora): o 07.24 passa a ser definido como PDV no celular ou tablet, pelo navegador, com cartão em maquininha avulsa (NSU digitado) — segue PARC até o teste em aparelho de verdade; a maquininha integrada vira o item novo 07.29 (PLAN, sem unidade, fora do 07.01); o 38.01 fica definido como régua por e-mail e aviso na tela (OP) e o envio automático pelo WhatsApp vira o item novo 18.47 (PLAN, sem unidade, fora do 18.02), com o 18.41 seguindo com envio manual; o 23.01 passa a ser descrito como impressão pelo navegador (segue EXT até o teste com a impressora) e o conector local vira o item novo 23.17 (PLAN, sem unidade). Continuam 73 unidades comerciais e 63 vendáveis; o 36.04 (Pix integrado, pacote base) e o 37.05 (aplicativo do gestor, adicional) só viram unidade depois do teste final. Antes: proposta 2.8.14 (19/12/2026, notas recebidas e manifestação direto na SEFAZ, decisão do titular): 03.03 e 03.04 (dentro do 05.06) passam a funcionar direto na SEFAZ, com o certificado A1 do cofre da loja e sem provedor — consulta pelo serviço nacional de distribuição com o último NSU guardado por CNPJ (nunca volta ao zero); sem documento novo, nova consulta só depois de 1 hora; no \"consumo indevido\" o ERP para por 1 hora e explica na tela; busca automática diária opcional, desligada; manifestação assinada com o certificado do cofre e gravada só depois do registro na SEFAZ (evento repetido conta como feito); \"Dar ciência e baixar o XML\" e depois \"Abrir recebimento\"; lista das notas que ainda pedem a manifestação final, com o prazo. O caminho pela Focus continua existindo; o padrão é o direto. Permissão nova fiscal.dfe_configure (não entra sozinha nos perfis); rotina diária nova fiscal.dfe_daily. 03.03 e 03.04 continuam EXT até o teste final. Nenhuma unidade nova, removida ou com regra de venda mudada. Antes: proposta 2.8.13 (19/12/2026, Pix no PDV sem internet com limite, decisão do titular): o 07.18 PDV sem internet passa a aceitar \"Pix a conferir\" — recurso próprio por filial, desligado em todas as empresas; para ligar, a loja define o valor máximo por venda (sem valor não liga; acima dele o caixa não registra) e o Pix integrado precisa estar ligado. O cliente paga na chave ou no QR Code fixo da loja; quando a internet volta, a venda entra na conferência de 24 horas e no casamento com o Mercado Pago ou com o extrato (18.12); no fechamento do caixa, \"Pix a conferir\" sai em linha separada, sem se misturar com dinheiro nem com Pix confirmado. 07.18 e 18.12 continuam EXT até o teste final. Nenhuma unidade nova, removida ou com regra de venda mudada. Antes: proposta 2.8.12 (19/12/2026, crediário vendido à parte, decisão do titular): o 18.25 Crediário sai do 07.01 Frente de caixa e passa a vir dentro do 07.27, que muda de nome para \"Crediário: venda e recebimento de parcelas no PDV\" (mesmo código e mesmo slug; exige 07.01 e 18.02). Sem o 07.27 habilitado, a forma de pagamento crediário não aparece no PDV; parcela já vendida continua sendo recebida em Financeiro › Contas a receber; nenhum dado é apagado. Empresa sem controle de módulos (anterior) segue como estava. Nenhuma unidade nova ou removida. Antes: proposta 2.8.11 (18/12/2026, Pix de venda feita sem internet casa também com o Mercado Pago da loja): o Pix registrado no caixa sem internet passa a casar também com um Pix aprovado do mesmo valor no Mercado Pago da loja, até 2 horas antes ou depois da venda (credencial da loja, do cofre) — antes casava só com o extrato conciliado (18.10, que não está no pacote varejo). Cada Pix do Mercado Pago casa com uma venda só e nunca com um Pix já usado pelo ERP; nada do pagador é lido nem gravado. Botão \"Procurar agora no Mercado Pago\" em Financeiro › Pix (quem confere o Pix, na auditoria). 18.12 continua EXT até o teste final. Nenhuma unidade nova, removida ou com regra de venda mudada. Antes: proposta 2.8.10 (18/12/2026, Pix de venda feita sem internet): 18.12 Conciliação Pix (dentro do 36.04) passa a avisar o gerente — no Painel do gestor, nas notificações e no celular — quando o Pix registrado no caixa sem internet não casa com um recebimento em 24 horas (o lançamento da venda conciliado com o extrato do banco). O aviso não leva dado de cliente e se encerra sozinho quando o extrato casa, quando a venda é cancelada ou quando quem confere o Pix marca \"conferido\" (com observação, na auditoria). Só com o Pix integrado ligado; continua EXT até o teste final. Nenhuma unidade nova, removida ou com regra de venda mudada. Antes: proposta 2.8.9 (18/12/2026, etapa 7 grupo 7 — app do gestor no celular): 37.05 sai de PARC para EXT: painel do dia, aprovações de compras e de contas a pagar pelo celular (senha ou PIN do aparelho pedidos de novo e auditoria com o aparelho), avisos no celular sem dado de cliente (só o tipo do aviso, conteúdo cifrado; a chave dos avisos é gerada pelo sistema e guardada no cofre) e desconexão de celular perdido pelo administrador (a sessão do aparelho cai na hora). Mesmo login e mesmas permissões; as permissões novas (mobile.use, mobile.devices) não entram sozinhas nos perfis. Tudo atrás de recurso desligado. O 37.05 ainda não é unidade: só depois do teste final em celular real. Nenhuma unidade nova, removida ou com regra de venda mudada. Antes: proposta 2.8.8 (18/12/2026, etapa 7 grupo 6 — Pix): 36.04 Pix integrado passa a incluir 07.13 Pix no PDV, 18.06 cobrança Pix do título, 18.12 conciliação Pix e 19.10 Pix dinâmico; 18.06 e 18.12 saem de PARC para EXT e todos ficam EXT até o teste final (credencial real do Mercado Pago da loja). O dinheiro cai direto na conta da loja, com a credencial dela guardada cifrada no cofre; só o aviso do provedor conferido dá o Pix como recebido, sem baixa em dobro; Pix marcado na mão no caixa exige gerente e fica na auditoria. Tudo atrás de recurso desligado. O 36.04 ainda não é unidade. Nenhuma unidade nova, removida ou com regra de venda mudada. Antes: proposta 2.8.7 (18/12/2026, etapa 7 grupo 5 — composição): viram OP 15.03 ficha técnica, 15.04 composição multinível, 15.16 simulação de custos e 15.19 composição por variação; 09.09 combos vira EXT (combo na nota em componentes com o NCM de cada um e preço rateado, ou kit com NCM próprio quando a empresa cadastrar; emissão real no teste final). Tudo dentro de produtos.kits, com recursos desligados por padrão e permissões próprias. Antes: proposta 2.8.6 (18/12/2026, etapa 7 grupo 4 — fiscal): viram EXT (código pronto; emissão e provedor dependem de certificado/credencial real, até o teste final) 04.15 NF-e complementar e 04.16 NF-e de ajuste a partir da NF-e autorizada, 04.08 remessas com controle do retorno, 03.03 consulta de notas recebidas (DF-e) e 03.04 manifestação do destinatário — o 03.04 passa a vir dentro do 05.06, junto do 03.03 —, e 04.13 contingência, que passa a vir dentro do 04.02 (NFC-e) com monitor das pendentes; 04.06 e 04.07 continuam EXT. Tudo atrás de recurso desligado; a emissão de hoje não muda. Nenhuma unidade nova, removida ou com regra de venda mudada. Antes: proposta 2.8.5 (18/12/2026, etapa 7 grupo 3 — clientes, fornecedores e contas a receber): viram OP 01.17 contatos, 01.18 endereços (busca pelo CEP), 06.22 carteira de clientes, 24.22 consentimentos, 01.10 transportadoras, 19.15 alteração de vencimento e 38.01 régua de cobrança (e-mail com consentimento e aviso na tela; WhatsApp automático continua EXT, depende do provedor; só para quem tem o 18.41). Tudo atrás de recurso desligado. Nenhuma unidade nova, removida ou com regra de venda mudada. Antes: proposta 2.8.4 (18/12/2026, ajustes pedidos pelo INTEROS): as 4 permissões de plataforma (network.manage, certification.operate, homologacao.pilot, platform.permission_audit) saem da lista de permissões servida (não valem para empresa cliente); 09.07 fica OP como o 46.08, do qual é alias; rotina de manutenção admin.finance_p1_cleanup (limpeza autorizada, uma vez por empresa). Nenhuma unidade nova, removida ou com regra de venda mudada. Antes: proposta 2.8.3 (17/12/2026, conferência de permissões): permissão nova de plataforma platform.permission_audit (tela só de leitura /administracao/conferencia-permissoes). Nenhum item com situação mudada; nenhuma unidade nova, removida ou com regra de venda mudada. Antes: proposta 2.8.2 (17/12/2026, etapa 7 grupo 2 — PDV): viram OP 47.05 venda por grade, 14.04 balcão (pré-venda sem caixa), 06.23 políticas comerciais, 13.07 confirmação de pedido pelo WhatsApp, 13.09 envio da nota por link (DANFE e XML) e 23.16 monitoramento de equipamentos; 23.01 impressora térmica vira EXT (recibo pelo conector pronto, depende do teste com a impressora); 07.24 continua PARC (falta SDK de maquininha). Tudo atrás de recurso desligado ou opção do terminal. Nenhuma unidade nova, removida ou com regra de venda mudada. Antes: proposta 2.8.1 (17/12/2026, etapa 7 grupo 1 — produtos e recebimento): viram OP 09.21 código de barras da embalagem (PDV, sem internet e consulta de preços), 15.13 conversão de unidade na entrada pela nota com aviso, 46.08 compra fechada e venda fracionada, 09.19 características, 09.20 dimensões, 09.23 ciclo de vida, 03.15 conferência fiscal da nota (NCM, CEST, origem) e 41.02 mapa de endereços; 09.07 vira alias do 46.08 (mesmo recurso). Nenhuma unidade nova, removida ou com regra de venda mudada. Antes: proposta 2.8.0 (17/12/2026, aprovada na etapa 4): 11.01 Catálogo público vira unidade própria, vendável e de varejo (exige 01.04; inclui 11.03 a 11.07 e 11.12, com 11.07 compartilhar e 11.12 pedido pelo WhatsApp agora OP; entra na área comercio_digital); 12.01 Loja virtual passa a exigir 11.01 (quem já tem a 12.01 continua com a vitrine, sem ação); 12.14 sai do 04.01 para o 12.01; 20.01, 20.02, 20.10, 20.18 e 21.22 saem do 01.02 para o 20.03; 15.02, 39.01, 23.07, 36.03, 41.01, 15.08, 15.10, 16.15, 16.16, 16.18, 14.29, 46.07, 46.09 e 14.20 ficam sem unidade; 18.36 vira OP; rotas e permissões do 18.03 e do 18.18 ficam oficiais. Nenhum item removido. Antes: propostas 2.2.0 a 2.6.0 (15/12/2026): unidades novas, não vendáveis até o teste real (2.6.0: tela “Teste real” na administração, sem liberar unidade) — 46.11 Consulta de preços em loja; 07.18 PDV sem internet e sincronização; 04.05 MDF-e de carga própria; 04.04 CT-e (exige 04.05); 04.27 Geração de CIOT (adicional, exige 04.05). Base validada pelo titular em 11/12/2026 (2.0.0: 67 de 67 unidades)",
    product: { code: "ERP", name: "ERP Intercert", slug: "erp_intercert" },
    hierarchy: ["Produto", "Módulo (NN)", "Submódulo (NN.SS)", "Recurso (NN.SS.RR)", "Permissão (perfil)"],
    devStatus: DEV_STATUS_LABEL,
    commercialClasses: {
      CORE: "Essencial ao funcionamento, segurança e integridade; não pode ser desativado",
      MODULO_COMERCIAL: "Contratável independentemente", ADD_ON: "Adicional vinculado a um módulo principal",
      INTEGRACAO: "Conector com serviço externo", RECURSO_COMPARTILHADO: "Usado por vários módulos; proprietário técnico único",
      PERMISSAO: "Ação controlada pelo perfil do usuário (não comercial)", RECURSO_FUTURO: "Planejado ou inexistente; indisponível comercialmente",
    },
    totals: {
      modules: count((n) => n.level === "module"), submodules: count((n) => n.level === "submodule"), resources: count((n) => n.level === "resource"),
      operational: count((n) => n.level !== "module" && n.devStatus === "OP"), partial: count((n) => n.level !== "module" && ["PARC", "FALHA"].includes(n.devStatus)),
      external: count((n) => n.level !== "module" && n.devStatus === "EXT"), future: count((n) => n.level !== "module" && ["NAO", "PLAN", "DEV"].includes(n.devStatus)),
      commercialUnits: count((n) => Boolean(n.commercialUnit)), aliases: count((n) => Boolean(n.aliasOf)), audited: audited.size,
    },
    v1Compatibility: { unitsByV1Key: Object.fromEntries([...unitOfV1.entries()].sort()), v1KeysWithoutV2Unit: v1Unmapped },
    /**
     * Tradução publicada (pendência 4): as unidades v2 são a referência do contrato; o módulo amplo do provisionamento
     * (PUT /api/interos/v1/empresas/{id}/modulos) e a chave v1 são traduções delas.
     */
    translations: {
      provisioningModules: Object.fromEntries(CONTRACT_MODULES.map((m) => [m.key, {
        label: m.label,
        companyKinds: m.kinds,
        units: [...new Set((CONTRACT_MODULE_V1_KEYS[m.key] ?? []).map((k) => unitOfV1.get(k)).filter((u): u is string => Boolean(u)))].sort(),
      }])),
      v1Keys: Object.fromEntries([...unitOfV1.entries()].sort()),
    },
    permissions: SPECIAL_ACTIONS.filter((a) => !(PLATFORM_ACTIONS as string[]).includes(a.key)).map((a) => ({ key: a.key, label: a.label, classification: "PERMISSAO", units: nodes.filter((n) => n.permissions.includes(a.key) && n.commercialUnit).map((n) => n.code) })),
    /**
     * Unidades previstas (Food): o que virá a ser vendido, de que depende e para quem. NÃO são unidades comerciais: ficam
     * fora de `totals.commercialUnits`, de `v1Compatibility` e da licença até o teste real (só então entram em unidades.tsv).
     */
    plannedUnits: readTsv(path.join(DIR, "unidades-previstas.tsv")).map(([code, v1Key, requires, includes, kinds, phase]) => {
      const list = (v: string) => (v && v !== "-" ? v.split(",") : []);
      const n = nodes.find((x) => x.code === code);
      const missing = [code, ...list(requires), ...list(includes)].find((c) => !nodes.some((x) => x.code === c));
      if (!n || missing) throw new Error(`unidades-previstas.tsv: código v2 inexistente ${missing}`);
      if (n.commercialUnit || n.includedIn) throw new Error(`unidades-previstas.tsv: ${code} já é unidade ou já está incluído em ${n.includedIn}`);
      if (v1Key !== "-" && MODULE_MAP.get(v1Key)?.availability !== "planned") throw new Error(`unidades-previstas.tsv: ${v1Key} precisa estar como "planned" no catálogo v1`);
      return { code, name: n.name, slug: n.slug, v1Key: v1Key === "-" ? null : v1Key, devStatus: n.devStatus, sellable: false, companyKinds: list(kinds), requires: list(requires), includes: list(includes), phase };
    }),
    items: nodes,
  };
}

function markdown(doc: ReturnType<typeof catalogV2Document>): string {
  const t = doc.totals;
  let md = `# Catálogo de módulos v2 (${doc.catalogVersion})\n\n> Gerado por \`npx tsx scripts/modules/build-catalog-v2.ts\`. ${doc.status}.\n\n`;
  md += `| Módulos | Submódulos | Recursos | Operacionais | Parciais | Dependentes de integração | Futuros | Unidades comerciais | Aliases |\n|---|---|---|---|---|---|---|---|---|\n`;
  md += `| ${t.modules} | ${t.submodules} | ${t.resources} | ${t.operational} | ${t.partial} | ${t.external} | ${t.future} | ${t.commercialUnits} | ${t.aliases} |\n\n`;
  md += `Legenda — Classe: CORE · MOD (módulo comercial) · ADD (add-on) · INT (integração) · COMP (compartilhado) · PERM (permissão) · FUT (futuro). Unidade: **U** = vendida por si; → código = incluída em; ≡ código = alias de.\n`;
  const short: Record<string, string> = { CORE: "CORE", MODULO_COMERCIAL: "MOD", ADD_ON: "ADD", INTEGRACAO: "INT", RECURSO_COMPARTILHADO: "COMP", PERMISSAO: "PERM", RECURSO_FUTURO: "FUT" };
  for (const m of doc.items.filter((n) => n.level === "module")) {
    md += `\n## ${m.code} — ${m.name} · \`${m.slug}\` · ${m.devStatusLabel} · ${short[m.commercialClass]}\n\n| Código | Submódulo / recurso | Slug | Status | Classe | Unidade | Dependências | Chave v1 | Evidência / observação |\n|---|---|---|---|---|---|---|---|---|\n`;
    for (const n of doc.items.filter((x) => x.code.startsWith(m.code + ".")).sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }))) {
      const unit = n.aliasOf ? `≡ ${n.aliasOf}` : n.commercialUnit ? "**U**" : n.includedIn ? `→ ${n.includedIn}` : "";
      md += `| ${n.code} | ${n.level === "resource" ? "↳ " : ""}${n.name}${n.origin === "auditoria" ? " *(achado na auditoria)*" : ""} | \`${n.slug}\` | ${n.devStatus} | ${short[n.commercialClass]} | ${unit} | ${n.dependencies.required.join(", ")} | ${n.v1Keys.map((k) => `\`${k}\``).join(" ")} | ${[n.evidence.slice(0, 2).map((e) => `\`${e}\``).join(" "), n.notes].filter(Boolean).join(" — ").replace(/\|/g, "/")} |\n`;
    }
  }
  return md;
}

/**
 * Módulo de runtime compacto (src/lib/modules/units-v2.generated.ts): unidades comerciais v2 ↔ chaves v1, aliases,
 * inclusões e o que é vendável. Decisão do titular (26/11/2026): unidade dependente de integração externa (EXT) ou em
 * desenvolvimento só é vendável depois da homologação; parcial é vendável pelo que existe.
 */
export function runtimeUnitsModule(doc: ReturnType<typeof catalogV2Document>): string {
  const units = doc.items.filter((n) => n.commercialUnit).map((n) => ({
    code: n.code, name: n.name, slug: n.slug, v1Key: Object.entries(doc.v1Compatibility.unitsByV1Key).find(([, c]) => c === n.code)?.[0] ?? null,
    devStatus: n.devStatus, sellable: Boolean(n.sellable), includedInParent: Boolean(n.includedInParent), companyKinds: n.companyKinds ?? [],
    requires: n.dependencies.required, requiresAny: n.dependencies.requiredAnyOf,
  }));
  const aliasOf = Object.fromEntries(doc.items.filter((n) => n.aliasOf).map((n) => [n.code, n.aliasOf]));
  const includedIn = Object.fromEntries(doc.items.filter((n) => n.includedIn && !n.aliasOf).map((n) => [n.code, n.includedIn]));
  const known = doc.items.map((n) => n.code);
  return `// GERADO por scripts/modules/build-catalog-v2.ts — não edite. Catálogo ${doc.catalogVersion}.
export const CATALOG_V2_VERSION = ${JSON.stringify(doc.catalogVersion)};
export interface UnitV2 { code: string; name: string; slug: string; v1Key: string | null; devStatus: string; sellable: boolean; includedInParent: boolean; companyKinds: string[]; requires: string[]; requiresAny: string[][] }
export const UNITS_V2: UnitV2[] = ${JSON.stringify(units, null, 1)};
export const ALIAS_OF: Record<string, string> = ${JSON.stringify(aliasOf)};
export const INCLUDED_IN: Record<string, string> = ${JSON.stringify(includedIn)};
export const KNOWN_CODES: string[] = ${JSON.stringify(known)};
`;
}

if (require.main === module) {
  const doc = catalogV2Document();
  const unitsFile = path.join(ROOT, "src/lib/modules/units-v2.generated.ts");
  const unitsSrc = runtimeUnitsModule(doc);
  const json = JSON.stringify(doc, null, 2) + "\n";
  const md = markdown(doc);
  const jf = path.join(DIR, "catalogo-modulos-erp-v2.json");
  const mf = path.join(DIR, "catalogo-v2.md");
  if (process.argv.includes("--check")) {
    if (fs.readFileSync(jf, "utf8") !== json || fs.readFileSync(mf, "utf8") !== md || fs.readFileSync(unitsFile, "utf8") !== unitsSrc) {
      console.error("catálogo v2 desatualizado: rode npx tsx scripts/modules/build-catalog-v2.ts");
      process.exit(1);
    }
    console.log("catálogo v2 em dia");
  } else {
    fs.writeFileSync(jf, json);
    fs.writeFileSync(mf, md);
    fs.writeFileSync(unitsFile, unitsSrc);
    console.log(JSON.stringify(doc.totals), "v1 sem unidade v2:", doc.v1Compatibility.v1KeysWithoutV2Unit);
  }
}
