import { describe, it, expect, afterEach } from "vitest";
import crypto from "node:crypto";
import { gerarHomologacao, formatar, ERP_HOMOLOGACAO_URL, BRANCH_HOMOLOGACAO } from "../scripts/interos/credenciais-homologacao.mjs";
import { authenticateService, setServiceCredentials, signingSecrets } from "@/lib/service/credentials";
import { signBody, verifySignature } from "@/lib/service/signature";

/**
 * Gerador de um comando só para a homologação (docs/interos/credenciais.md §7): os valores dos dois lados se
 * correspondem e o registro gerado autentica pelo caminho real do ERP (variável de ambiente). Bytes determinísticos:
 * nenhum segredo de verdade é gerado nos testes.
 */
const A = "c657fe5b0fab0677a275bc45f9b378ce";
const B = "e90d007639b0684d930829cffb8a5b3c";

function aleatorioDeTeste() {
  let i = 0;
  return (n: number) => crypto.createHash("sha512").update(`teste-${i++}`).digest().subarray(0, n);
}

afterEach(() => {
  delete process.env.INTEROS_CREDENCIAIS;
  delete process.env.INTEROS_ASSINATURA_HML;
  setServiceCredentials(null);
});

describe("gerador da homologação", () => {
  it("os pares dos dois lados batem e as três credenciais autenticam pela variável de ambiente", () => {
    const v = gerarHomologacao({ empresas: [A, B], aleatorio: aleatorioDeTeste() });
    const interos = Object.fromEntries(v.interos);
    const erp = Object.fromEntries(v.erp);

    expect(v.interos.map(([k]) => k)).toEqual([
      "ERP_INTERCERT_URL",
      "ERP_INTERCERT_AMBIENTE",
      "ERP_INTERCERT_TOKEN_LICENCAS",
      "ERP_INTERCERT_CREDENCIAL_PROVISIONAMENTO",
      "ERP_INTERCERT_CREDENCIAL_TORRE",
      "ERP_INTERCERT_SEGREDO_ASSINATURA",
      "ERP_INTERCERT_SEGREDO_EVENTOS",
    ]);
    expect(v.erp.map(([k]) => k)).toEqual(["INTEROS_CREDENCIAIS", "INTEROS_ASSINATURA_HML", "INTEROS_OUTBOUND_SECRET"]);
    expect(interos.ERP_INTERCERT_URL).toBe(ERP_HOMOLOGACAO_URL);
    expect(interos.ERP_INTERCERT_AMBIENTE).toBe("homologacao");

    // o mesmo segredo nos dois lados; segredos diferentes entre si e com 32 caracteres ou mais
    expect(erp.INTEROS_ASSINATURA_HML).toBe(interos.ERP_INTERCERT_SEGREDO_ASSINATURA);
    expect(erp.INTEROS_OUTBOUND_SECRET).toBe(interos.ERP_INTERCERT_SEGREDO_EVENTOS);
    const segredos = [
      interos.ERP_INTERCERT_TOKEN_LICENCAS.split(".")[1],
      interos.ERP_INTERCERT_CREDENCIAL_PROVISIONAMENTO.split(".")[1],
      interos.ERP_INTERCERT_CREDENCIAL_TORRE.split(".")[1],
      interos.ERP_INTERCERT_SEGREDO_ASSINATURA,
      interos.ERP_INTERCERT_SEGREDO_EVENTOS,
    ];
    expect(new Set(segredos).size).toBe(5);
    for (const s of segredos) expect(s.length).toBeGreaterThanOrEqual(32);

    // caminho real: o ERP lê INTEROS_CREDENCIAIS e a variável da assinatura
    setServiceCredentials(null);
    process.env.INTEROS_CREDENCIAIS = erp.INTEROS_CREDENCIAIS;
    process.env.INTEROS_ASSINATURA_HML = erp.INTEROS_ASSINATURA_HML;

    const lic = authenticateService(`Bearer ${interos.ERP_INTERCERT_TOKEN_LICENCAS}`);
    expect(lic).toMatchObject({
      id: "interos-licencas-hml",
      familia: "licencas",
      escopos: ["erp.license.read", "erp.license.write", "erp.modules.read", "erp.usage.read"],
      empresas: [A, B],
      assinatura: ["INTEROS_ASSINATURA_HML"],
    });
    expect(signingSecrets(lic!)).toEqual([interos.ERP_INTERCERT_SEGREDO_ASSINATURA]);
    const corpo = JSON.stringify({ licenseVersion: 1 });
    expect(verifySignature(signingSecrets(lic!)[0], signBody(interos.ERP_INTERCERT_SEGREDO_ASSINATURA, corpo), corpo).ok).toBe(true);

    expect(authenticateService(`Bearer ${interos.ERP_INTERCERT_CREDENCIAL_PROVISIONAMENTO}`)).toMatchObject({
      id: "interos-prov-hml",
      familia: "provisionamento",
      empresas: null,
      assinatura: [],
    });
    expect(authenticateService(`Bearer ${interos.ERP_INTERCERT_CREDENCIAL_TORRE}`)).toMatchObject({
      id: "interos-torre-hml",
      familia: "torre",
      escopos: ["torre:resumo", "torre:detalhe", "torre:transacoes"],
      empresas: null,
    });

    // a lista substitui a anterior: um token de mesmo id e outro segredo não entra
    expect(authenticateService(`Bearer interos-licencas-hml.${"x".repeat(43)}`)).toBeNull();
  });

  it("a saída numera cada valor numa linha própria, sem espaço antes, com o destino de cada bloco", () => {
    const v = gerarHomologacao({ empresas: [A, B], aleatorio: aleatorioDeTeste() });
    const texto = formatar(v);
    const linhas = texto.split("\n");

    const pares = [...v.interos, ...v.erp];
    pares.forEach(([nome, valor], i) => {
      const titulo = linhas.findIndex((l) => l.startsWith(`${i + 1}. ${nome}`));
      expect(titulo).toBeGreaterThan(-1);
      expect(linhas.slice(titulo + 1, titulo + 1 + valor.split("\n").length).join("\n")).toBe(valor);
    });
    // linhas de valor curtas (não quebram no terminal) e sem espaço no começo do valor
    for (const [, valor] of pares) {
      for (const l of valor.split("\n")) expect(l.length).toBeLessThanOrEqual(100);
      expect(valor).toBe(valor.trim());
    }
    const blocoErp = texto.indexOf("=== VERCEL DO ERP");
    expect(texto.indexOf("=== VERCEL DO INTEROS")).toBeLessThan(blocoErp);
    expect(texto.slice(blocoErp)).toContain(BRANCH_HOMOLOGACAO);
    expect(texto.slice(blocoErp)).toContain("nunca Production");
  });

  it("recusa sem empresas ou com identificador inválido", () => {
    expect(() => gerarHomologacao({ empresas: [], aleatorio: aleatorioDeTeste() })).toThrow(/--empresas/);
    expect(() => gerarHomologacao({ empresas: ["a b"], aleatorio: aleatorioDeTeste() })).toThrow(/--empresas/);
  });
});
