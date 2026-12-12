#!/usr/bin/env node
// Homologação com o Interos (docs/interos/credenciais.md §7): gera DE UMA VEZ as três credenciais, o segredo de
// assinatura e o segredo dos avisos, e mostra cada valor numerado, numa linha própria, com a variável e o projeto da
// Vercel onde ele vai. O INTEROS_CREDENCIAIS sai pronto (lista com as três entradas, só hashes).
//
// Rode no SEU computador, nunca num servidor ou num chat. Nada é gravado em disco: os valores aparecem uma única vez.
// Uso: node scripts/interos/credenciais-homologacao.mjs --empresas=<id ERP>,<id ERP>
//   --empresas: as empresas do piloto que a credencial de licenças alcança (provisionamento e Torre ficam sem lista, §4).
// A lista nova SUBSTITUI o INTEROS_CREDENCIAIS inteiro da prévia: as credenciais anteriores deixam de valer.
// Para uma credencial avulsa, continua valendo scripts/interos/credencial.mjs.
import crypto from "node:crypto";

export const ERP_HOMOLOGACAO_URL = "https://intercerterp-git-claude-eager-tesla-oark2w-martinsphilippes.vercel.app";
export const BRANCH_HOMOLOGACAO = "claude/eager-tesla-oark2w";

const CREDENCIAIS = [
  { id: "interos-licencas-hml", variavel: "ERP_INTERCERT_TOKEN_LICENCAS", licencas: true,
    escopos: ["erp.license.read", "erp.license.write", "erp.modules.read", "erp.usage.read"] },
  { id: "interos-prov-hml", variavel: "ERP_INTERCERT_CREDENCIAL_PROVISIONAMENTO",
    escopos: ["provisionamento:leitura", "provisionamento:escrita"] },
  { id: "interos-torre-hml", variavel: "ERP_INTERCERT_CREDENCIAL_TORRE",
    escopos: ["torre:resumo", "torre:detalhe", "torre:transacoes"] },
];

const NOTAS = {
  ERP_INTERCERT_URL: "não é segredo",
  ERP_INTERCERT_AMBIENTE: "não é segredo",
  INTEROS_CREDENCIAIS: "substitui o valor inteiro; cole do [ até o ]",
  INTEROS_ASSINATURA_HML: "o mesmo valor do ERP_INTERCERT_SEGREDO_ASSINATURA",
  INTEROS_OUTBOUND_SECRET: "o mesmo valor do ERP_INTERCERT_SEGREDO_EVENTOS",
};

/**
 * Gera os valores dos dois lados. `aleatorio(n)` devolve n bytes: o padrão é o gerador criptográfico; os testes passam
 * um determinístico, para nunca gerar segredo de verdade fora do computador do titular.
 */
export function gerarHomologacao({ empresas, aleatorio = (n) => crypto.randomBytes(n) }) {
  if (!Array.isArray(empresas) || !empresas.length || empresas.some((c) => !/^[A-Za-z0-9_-]{1,64}$/.test(c))) {
    throw new Error("--empresas: identificadores ERP das empresas do piloto, separados por vírgula.");
  }
  const sha256 = (v) => crypto.createHash("sha256").update(v, "utf8").digest("hex");
  const tokens = [];
  const entradas = [];
  for (const c of CREDENCIAIS) {
    const segredo = aleatorio(32).toString("base64url");
    tokens.push([c.variavel, `${c.id}.${segredo}`]);
    entradas.push({
      id: c.id,
      nome: c.id,
      escopos: c.escopos,
      hash: `sha256:${sha256(segredo)}`,
      ...(c.licencas ? { empresas: [...new Set(empresas)], assinatura: "INTEROS_ASSINATURA_HML" } : {}),
    });
  }
  const assinatura = aleatorio(36).toString("base64url");
  const avisos = aleatorio(36).toString("base64url");
  return {
    interos: [
      ["ERP_INTERCERT_URL", ERP_HOMOLOGACAO_URL],
      ["ERP_INTERCERT_AMBIENTE", "homologacao"],
      ...tokens,
      ["ERP_INTERCERT_SEGREDO_ASSINATURA", assinatura],
      ["ERP_INTERCERT_SEGREDO_EVENTOS", avisos],
    ],
    // JSON com quebras de linha: linhas curtas não quebram no terminal na hora de copiar (a Vercel aceita assim)
    erp: [
      ["INTEROS_CREDENCIAIS", JSON.stringify(entradas, null, 2)],
      ["INTEROS_ASSINATURA_HML", assinatura],
      ["INTEROS_OUTBOUND_SECRET", avisos],
    ],
  };
}

/** Texto para o terminal: cada valor numerado, numa linha própria e sem espaço antes (espaço a mais quebra a assinatura). */
export function formatar({ interos, erp }) {
  const linhas = [];
  let n = 0;
  const bloco = (titulo, itens) => {
    linhas.push(titulo, "");
    for (const [nome, valor] of itens) {
      n += 1;
      linhas.push(`${n}. ${nome}${NOTAS[nome] ? ` (${NOTAS[nome]})` : ""}`, valor, "");
    }
  };
  bloco("=== VERCEL DO INTEROS: projeto da instância de teste, ambiente Production ===", interos);
  bloco(`=== VERCEL DO ERP: projeto intercerterp, só a linha Preview da branch ${BRANCH_HOMOLOGACAO} (nunca Production) ===`, erp);
  linhas.push(
    "Cada valor vai direto para a variável indicada: nunca por chat, e-mail ou documento.",
    "Feche este terminal ao terminar: os valores não ficam guardados em lugar nenhum.",
  );
  return linhas.join("\n");
}

// Executado pelo node (não quando um teste importa as funções acima)
if (process.argv[1]?.endsWith("credenciais-homologacao.mjs")) {
  const flag = process.argv.slice(2).find((a) => a.startsWith("--empresas="));
  const empresas = flag ? flag.slice("--empresas=".length).split(",").map((s) => s.trim()).filter(Boolean) : [];
  try {
    console.log(formatar(gerarHomologacao({ empresas })));
  } catch (e) {
    console.error(e.message);
    console.error("Uso: node scripts/interos/credenciais-homologacao.mjs --empresas=<id ERP>,<id ERP>");
    process.exit(1);
  }
}
