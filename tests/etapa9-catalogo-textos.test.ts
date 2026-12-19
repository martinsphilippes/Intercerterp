import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { freshStore } from "./helpers";
import { seedBase } from "@/domain/seed/base";
import { saveFiscalConfig } from "@/domain/fiscal/service";
import { offlineBlockReason, savePdvOfflineSettings } from "@/domain/pdv-offline";
import { HELP_ARTICLES } from "@/domain/help-content";

/**
 * Etapa 9 — catálogo e textos (item 2.5, nota do 04.07 e frase do 38.01): regra de implantação da internet reserva,
 * item novo do programa de caixa (PLAN, sem unidade) e notas ajustadas. Nenhuma situação nem contagem muda.
 */

const ROOT = path.resolve(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");
const catalog = JSON.parse(read("docs/MODULE_CATALOG/catalogo-modulos-erp-v2.json"));
const node = (code: string) => catalog.items.find((n: any) => n.code === code);

describe("internet reserva: regra de implantação da loja com NFC-e", () => {
  it("o aviso “Indisponível nesta filial” diz a saída (internet reserva) e continua dizendo como desmarcar a NFC-e", async () => {
    const store = freshStore();
    const refs = await seedBase(store);
    const ctx = await refs.ctxFor("admin", "matriz");
    const branchId = refs.branches.matriz.id;
    await savePdvOfflineSettings(ctx, branchId, { enabled: true });
    await saveFiscalConfig(ctx, branchId, { provider: "sefaz", environment: "homologacao", nfceEnabled: true });
    const msg = await offlineBlockReason(store, refs.company.id, branchId);
    expect(msg).toMatch(/internet reserva/);
    expect(msg).toMatch(/chip ou roteador 4G/);
    expect(msg).toMatch(/desmarque “Habilitar NFC-e”/);
    // filial sem NFC-e de verdade: nada muda
    await saveFiscalConfig(ctx, branchId, { nfceEnabled: false });
    expect(await offlineBlockReason(store, refs.company.id, branchId)).toBeNull();
  });

  it("a ajuda, a tela do gerente e a aba que habilita a NFC-e dizem a regra", () => {
    const help = JSON.stringify(HELP_ARTICLES);
    expect(help.match(/internet reserva \(chip ou roteador 4G\)/g)!.length).toBeGreaterThanOrEqual(2);
    expect(read("src/app/(app)/pdv/sem-internet/page.tsx")).toMatch(/internet reserva \(chip ou roteador 4G\)/);
    expect(read("src/app/(app)/fiscal/configuracoes/page.tsx")).toMatch(/Loja com NFC-e precisa de internet reserva \(chip ou roteador 4G\)/);
  });

  it("as notas do 07.18 e do 04.02 dizem a regra e apontam o programa de caixa", () => {
    for (const code of ["07.18", "04.02"]) {
      expect(node(code).notes).toMatch(/loja com NFC-e precisa de internet reserva \(chip ou roteador 4G\)/);
      expect(node(code).notes).toContain("07.30");
      expect(node(code).devStatus).toBe("EXT");
    }
  });
});

describe("programa de caixa: item planejado, sem unidade", () => {
  it("07.30 é PLAN, sem unidade e indisponível; nada foi começado", () => {
    const pc = node("07.30");
    expect(pc).toMatchObject({ devStatus: "PLAN", commercialUnit: null, includedIn: null, availability: "indisponivel" });
    expect(pc.name).toMatch(/^Programa de caixa/);
    expect(pc.notes).toMatch(/só depois do teste final/);
    expect(pc.notes).toMatch(/internet reserva/);
    expect(fs.existsSync(path.join(ROOT, "src/app/programa-de-caixa"))).toBe(false);
  });

  it("as notas do 23.17 e do 07.29 dizem que o mesmo programa vai servir aos três", () => {
    for (const code of ["23.17", "07.29", "07.30"]) expect(node(code).notes).toMatch(/o mesmo programa(?: de caixa \(07\.30\))? vai servir aos três/);
    for (const code of ["23.17", "07.29"]) expect(node(code)).toMatchObject({ devStatus: "PLAN", commercialUnit: null });
  });
});

describe("notas ajustadas", () => {
  it("04.07: aprovada junto com o A1, com a ressalva; continua EXT até o teste", () => {
    expect(node("04.07").devStatus).toBe("EXT");
    expect(node("04.07").notes).toMatch(/aprovada junto com o teste A1/);
    expect(node("04.07").notes).toMatch(/primeira loja com duas filiais faz uma transferência em homologação antes de usar/);
  });

  it("38.01: nota limpa, sem citar o WhatsApp; continua OP e aponta os outros itens pelo código", () => {
    expect(node("38.01").devStatus).toBe("OP");
    expect(node("38.01").notes).not.toMatch(/whatsapp/i);
    expect(node("38.01").notes).toMatch(/e-mail \(com consentimento\) e aviso na tela/);
    expect(node("38.01").notes).toContain("18.41");
    expect(node("38.01").notes).toContain("18.47");
  });

  it("nenhuma situação nem contagem mudou: 73 unidades, 63 vendáveis", () => {
    const units = catalog.items.filter((n: any) => n.commercialUnit);
    expect(units).toHaveLength(73);
    expect(units.filter((n: any) => ["OP", "PARC", "FALHA"].includes(n.devStatus))).toHaveLength(63);
  });
});
