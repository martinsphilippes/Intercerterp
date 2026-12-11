import crypto from "node:crypto";

/**
 * Chave de acesso da NF-e/NFC-e (44 dígitos — MOC 7.0, item 5.4):
 * cUF(2) AAMM(4) CNPJ(14) mod(2) serie(3) nNF(9) tpEmis(1) cNF(8) cDV(1).
 */
export interface AccessKeyParts {
  cUF: string;
  /** ano e mês da emissão (AAMM) */
  aamm: string;
  cnpj: string;
  model: "55" | "65";
  series: string | number;
  number: number;
  tpEmis: string | number;
  cNF: string;
}

/** Dígito verificador módulo 11, pesos 2..9 da direita para a esquerda; resto 0 ou 1 → DV 0. */
export function mod11(base: string): number {
  let sum = 0;
  let w = 2;
  for (let i = base.length - 1; i >= 0; i--) {
    sum += Number(base[i]) * w;
    w = w === 9 ? 2 : w + 1;
  }
  const r = sum % 11;
  return r < 2 ? 0 : 11 - r;
}

export function buildAccessKey(p: AccessKeyParts): string {
  const base =
    p.cUF.padStart(2, "0") +
    p.aamm +
    p.cnpj.padStart(14, "0") +
    p.model +
    String(p.series).padStart(3, "0") +
    String(p.number).padStart(9, "0") +
    String(p.tpEmis) +
    p.cNF.padStart(8, "0");
  if (!/^\d{43}$/.test(base)) throw new Error(`Chave de acesso inválida (${base.length} dígitos sem DV): confira UF, CNPJ, série e número.`);
  return base + mod11(base);
}

export function isValidAccessKey(key: string): boolean {
  return /^\d{44}$/.test(key) && mod11(key.slice(0, 43)) === Number(key[43]);
}

/**
 * Código numérico (cNF) aleatório de 8 dígitos. Não pode repetir o número da nota (rejeição 897) nem ser uma sequência
 * trivial: ele protege a chave contra adivinhação.
 */
export function randomCNF(number: number): string {
  const nNF = String(number).padStart(8, "0").slice(-8);
  for (;;) {
    const c = String(crypto.randomInt(0, 100_000_000)).padStart(8, "0");
    if (c === nNF || /^(\d)\1{7}$/.test(c) || c === "12345678" || c === "87654321") continue;
    return c;
  }
}

/** AAMM da emissão a partir da data local já formatada (AAAA-MM-DDT...). */
export function aammFrom(nfeDateTime: string): string {
  return nfeDateTime.slice(2, 4) + nfeDateTime.slice(5, 7);
}
