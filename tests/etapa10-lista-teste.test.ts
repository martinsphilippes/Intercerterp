import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { TEST_BLOCKS, TEST_PREREQUISITES, orderedTestCodes } from "@/domain/release/test-list";

/** Etapa 10, item d — a lista do teste final na tela “Teste real”: inteira, corrigida, na ordem recomendada, só texto. */

const ROOT = path.resolve(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");
const catalog = JSON.parse(read("docs/MODULE_CATALOG/catalogo-modulos-erp-v2.json"));
const codes = new Set(catalog.items.map((n: any) => n.code));
const step = (code: string) => TEST_BLOCKS.flatMap((b) => b.steps).find((s) => s.code === code)!;

describe("lista do teste final", () => {
  it("tem os blocos A a G com todos os testes, com o F6 e sem o A6", () => {
    const all = orderedTestCodes();
    const expected = ["A1", "A2", "A3", "A4", "A5", "A7", "A8", "A9", "A10", "A11", "A12", "A13", "A14", "A15", "A16", "A17", "B1", "B2", "B3", "B4", "C1", "C2", "D1", "D2", "E1", "E2", "E3", "E4", "F1", "F2", "F3", "F4", "F5", "F6", "G1", "G2", "G3"];
    expect([...all].sort()).toEqual([...expected].sort());
    expect(new Set(all).size).toBe(all.length);
    expect(all).not.toContain("A6");
    expect(step("A1").releases).toContain("04.07");
    expect(step("A1").notes!.join(" ")).toMatch(/primeira loja com duas filiais faz uma transferência em homologação antes de usar/);
  });

  it("ordem recomendada: C2 antes da NFC-e e A13 a A17 por último", () => {
    const all = orderedTestCodes();
    expect(all.slice(-5)).toEqual(["A13", "A14", "A15", "A16", "A17"]);
    expect(all.indexOf("C2")).toBeLessThan(all.indexOf("A13"));
    expect(TEST_BLOCKS[TEST_BLOCKS.length - 1].warnings!.join(" ")).toMatch(/O C2 tem de ter sido feito antes/);
  });

  it("cada teste diz o que fazer, o que deve aparecer e qual item libera (códigos que existem no catálogo)", () => {
    for (const b of TEST_BLOCKS) {
      expect(b.steps.length).toBeGreaterThan(0);
      for (const s of b.steps) {
        expect(s.todo.length, s.code).toBeGreaterThan(0);
        expect(s.expect.length, s.code).toBeGreaterThan(0);
        expect(s.releases.length, s.code).toBeGreaterThan(0);
        for (const c of s.releases) expect(codes.has(c), `${s.code} → ${c}`).toBe(true);
      }
    }
  });

  it("traz as linhas novas da etapa 9", () => {
    const nfce = TEST_BLOCKS.find((b) => b.key === "NFCE")!;
    expect(nfce.warnings!.join(" ")).toMatch(/preparo dos caixas para vender sem internet é cancelado.*até 30 segundos/);
    expect(nfce.warnings!.join(" ")).toMatch(/internet reserva \(chip ou roteador 4G\)/);
    const a13 = [...step("A13").todo, ...step("A13").expect].join(" ");
    expect(a13).toMatch(/versão 3, o mesmo caminho da produção/);
    expect(a13).toMatch(/“Indisponível nesta filial”, dizendo que a saída é a internet reserva/);
    expect(a13).toMatch(/o preparo foi cancelado/);
    expect(step("A13").title).toMatch(/não precisa de CSC/);
    const f6 = [...step("F6").todo, ...step("F6").expect].join(" ");
    expect(f6).toMatch(/toque em “Câmera” e leia um código de barras/);
    expect(f6).toMatch(/No iPhone o botão “Câmera” não aparece/);
    expect(f6).toMatch(/sem rolar a tela para o lado/);
    expect(TEST_PREREQUISITES.flatMap((g) => g.items).join(" ")).toMatch(/CSC: não precisa/);
  });

  it("a tela só mostra texto: sem formulário, botão ou ação de aprovar", () => {
    const tsx = read("src/app/(app)/administracao/teste-real/test-list.tsx");
    expect(tsx).not.toMatch(/<form|<button|ActionForm|ActionButton|"use server"|"use client"|onClick/);
    expect(read("src/domain/release/test-list.ts")).not.toMatch(/store\.|import .*@\/lib\/db/);
    expect(read("src/app/(app)/administracao/teste-real/page.tsx")).toMatch(/<TestList \/>/);
  });
});
