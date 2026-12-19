import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Etapa 9, item 2.2 — PDV no celular (07.24): a tela de conclusão da venda cabe na tela do celular (itens e pagamentos
 * em lista, sem tabela larga) e o PDV lê o código de barras pela câmera com o mesmo leitor da consulta de preços.
 * A prova em navegador (390, 360 e 820 px de largura; câmera simulada) está em docs/progresso.md.
 */
const ROOT = path.resolve(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");
const catalog = JSON.parse(read("docs/MODULE_CATALOG/catalogo-modulos-erp-v2.json"));
const node = (code: string) => catalog.items.find((n: any) => n.code === code);

describe("tela de conclusão da venda no celular", () => {
  const page = read("src/app/(app)/vendas/[id]/conclusao/page.tsx");

  it("no celular, itens e pagamentos viram lista; as tabelas ficam só da tela média para cima", () => {
    expect(page).toContain('aria-label="Itens da venda (celular)"');
    expect(page).toContain('aria-label="Pagamentos (celular)"');
    expect(page.match(/sm:hidden/g)?.length).toBeGreaterThanOrEqual(2);
    // nenhuma tabela da tela aparece no celular
    const tables = page.match(/<table className="[^"]*"/g) ?? [];
    expect(tables.length).toBe(2);
    for (const t of tables) expect(t).toMatch(/hidden .*sm:table/);
  });

  it("a lista do celular mostra o mesmo conteúdo da tabela: item, quantidade, desconto, total, NSU e troco", () => {
    const mobile = page.slice(page.indexOf('aria-label="Itens da venda (celular)"'), page.indexOf('<table className="table-base hidden w-full text-sm sm:table">'));
    for (const piece of ["i.description", "i.sku", "i.promoName", "formatQty(i.qty, i.unitCode)", "i.itemDiscount + i.globalDiscount", "formatMoney(i.total)", "sale.subtotal", "sale.discountTotal", "sale.surchargeTotal", "formatMoney(sale.total)", "p.methodName", "p.nsu", "p.authCode", "p.change", "formatMoney(p.amount)", "p.titleId"]) {
      expect(mobile, piece).toContain(piece);
    }
  });

  it("os blocos da grade não alargam a página (min-w-0) e o aviso de venda concluída não exige largura mínima fixa", () => {
    expect(page).toContain('className="min-w-0 lg:col-span-2"');
    expect(page).toContain('<div className="min-w-0 space-y-4">');
    expect(page).not.toContain("min-w-[240px]");
  });
});

describe("leitura do código de barras pela câmera no PDV", () => {
  const shared = read("src/components/barcode-camera.tsx");
  const kiosk = read("src/app/consulta-precos/kiosk.tsx");
  const search = read("src/app/(app)/pdv/product-search.tsx");

  it("o PDV usa o mesmo leitor da consulta de preços (um código só, mesmos formatos)", () => {
    expect(shared).toContain('["ean_13", "ean_8", "upc_a", "upc_e", "code_128"]');
    expect(shared).toContain('facingMode: "environment"');
    expect(kiosk).toContain('from "@/components/barcode-camera"');
    expect(kiosk).toContain("useBarcodeCamera(");
    expect(kiosk).not.toContain("new (window as any).BarcodeDetector");
    expect(search).toContain('from "@/components/barcode-camera"');
    expect(search).toContain("useBarcodeCamera(camera");
  });

  it("mesmos limites: o botão só aparece onde o navegador tem leitor embutido e a tela é de toque", () => {
    expect(shared).toContain('"BarcodeDetector" in window');
    expect(shared).toContain('matchMedia("(pointer: coarse)")');
    expect(search).toContain("{canScan && (");
    expect(search).toContain('aria-label="Ler o código de barras com a câmera"');
    expect(search).toContain("Fechar câmera");
  });

  it("o código lido segue o caminho do leitor: produto exato, etiqueta de balança ou embalagem; código desconhecido avisa", () => {
    const scan = search.slice(search.indexOf("const scanCode"), search.indexOf("const canScan"));
    expect(scan).toContain("fetchHits({ code })");
    expect(scan).toContain("r.scale?.ok");
    expect(scan).toContain("r.pack");
    expect(scan).toContain("Nenhum produto com o código");
  });

  it("a câmera é desligada ao ler, ao fechar e ao sair da tela", () => {
    expect(shared).toContain("stream?.getTracks().forEach((t) => t.stop())");
    expect(shared).toContain("cb.current.onStop();");
  });
});

describe("catálogo: 07.24", () => {
  it("segue PARC até o teste em aparelho de verdade e a nota diz o limite da câmera", () => {
    const n = node("07.24");
    expect(n.devStatus).toBe("PARC");
    expect(String(n.notes ?? n.note ?? JSON.stringify(n))).toMatch(/câmera/);
    expect(JSON.stringify(n)).toMatch(/iPhone/);
  });
});
