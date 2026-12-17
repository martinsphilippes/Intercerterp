import { describe, it, expect, beforeEach, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/bootstrap", () => ({ ensureBootstrap: async () => undefined }));
import fs from "node:fs";
import path from "node:path";
import { freshStore } from "./helpers";
import type { MemoryStore } from "@/lib/db/memory-store";
import type { Doc } from "@/lib/db/types";
import type { Ctx } from "@/lib/core/ctx";
import { listAll } from "@/lib/db";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { createCompanyWithDefaults } from "@/domain/setup";
import { provisionModules } from "@/domain/modules/baseline";
import { decide, loadCompanyModules } from "@/lib/modules/access";
import { MODULES_CATALOG, MODULE_MAP } from "@/lib/modules/catalog";
import { missingDependencies, validateCatalog } from "@/lib/modules/graph";
import { modulesForPath } from "@/lib/modules/surfaces";
import { INCLUDED_IN, UNITS_V2 } from "@/lib/modules/units-v2.generated";
import { CONTRACT_MODULE_V1_KEYS, contractModuleOfV1Key, v1KeysForContract } from "@/domain/tenancy/contract";
import { resolveCode, type LicenseSnapshot } from "@/domain/licensing/effective";
import { applyLicense } from "@/domain/licensing/license";
import { absoluteUrl, storefrontMode, whatsappDigits, whatsappOrderText, whatsappOrderUrl, whatsappShareUrl } from "@/domain/ecommerce/catalog-mode";
import { createStore, publishStore, readiness, saveLegalContact, storeModeOf } from "@/domain/ecommerce/store";
import { addToCatalog, publicCatalog, saveListing } from "@/domain/ecommerce/catalog";
import { storeOfCompany } from "@/domain/ecommerce/common";

/**
 * Etapa 5 (catálogo 2.8.0-proposta): 11.01 Catálogo público como unidade própria e vendável (vitrine sem carrinho, com
 * compartilhar e pedido pelo WhatsApp), Loja virtual exigindo o 11.01 sem que quem já tem a Loja perca nada, saídas e
 * mudanças de unidade aprovadas e 18.36 operacional.
 */

const ROOT = path.resolve(__dirname, "..");
const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/MODULE_CATALOG/catalogo-modulos-erp-v2.json"), "utf8"));
const item = (code: string) => catalog.items.find((n: any) => n.code === code);
const unit = (code: string) => UNITS_V2.find((u) => u.code === code)!;

describe("modo da vitrine e WhatsApp (puro)", () => {
  it("com a Loja virtual nada muda; só o Catálogo público, sem a Loja, abre o modo catálogo", () => {
    expect(storefrontMode("full", "full")).toEqual({ mode: "store", level: "full" });
    expect(storefrontMode("drain", "drain")).toEqual({ mode: "store", level: "drain" });
    expect(storefrontMode("read", "read")).toEqual({ mode: "store", level: "read" });
    expect(storefrontMode("none", "full")).toEqual({ mode: "catalog", level: "full" });
    // Loja desligada (consulta ou conclusão) com o Catálogo contratado: a vitrine segue no ar como catálogo
    expect(storefrontMode("read", "full")).toEqual({ mode: "catalog", level: "full" });
    expect(storefrontMode("drain", "full")).toEqual({ mode: "catalog", level: "full" });
    expect(storefrontMode("none", "read")).toBeNull();
    expect(storefrontMode("none", "none")).toBeNull();
  });

  it("WhatsApp: código do Brasil, mensagem com produto, variação, código, quantidade, preço e link", () => {
    expect(whatsappDigits("(11) 99999-0000")).toBe("5511999990000");
    expect(whatsappDigits("5511999990000")).toBe("5511999990000");
    expect(whatsappDigits("123")).toBeNull();
    expect(whatsappDigits(null)).toBeNull();
    const text = whatsappOrderText({ storeName: "Loja Teste", title: "Boné", variant: "Azul", sku: "BON-01", price: 4990, qty: 2, url: "https://x.com.br/loja/teste/produto/bone" });
    expect(text).toContain("2 × Boné (Azul)");
    expect(text).toContain("Código: BON-01");
    expect(text).toMatch(/R\$\s?49,90 cada \(R\$\s?99,80 no total\)/);
    expect(text).toContain("https://x.com.br/loja/teste/produto/bone");
    const url = whatsappOrderUrl("11999990000", { storeName: "Loja Teste", title: "Boné" })!;
    expect(url.startsWith("https://wa.me/5511999990000?text=")).toBe(true);
    expect(decodeURIComponent(url.split("text=")[1])).toContain("1 × Boné");
    expect(whatsappOrderUrl("", { storeName: "x", title: "y" })).toBeNull();
    expect(whatsappShareUrl("Boné — Loja", "https://a.b/c")).toBe(`https://wa.me/?text=${encodeURIComponent("Boné — Loja\nhttps://a.b/c")}`);
    expect(absoluteUrl("https://erp.com.br/", "/loja/x")).toBe("https://erp.com.br/loja/x");
    expect(absoluteUrl("https://erp.com.br", "https://minhaloja.com.br")).toBe("https://minhaloja.com.br");
  });
});

describe("catálogo do runtime: Catálogo público incluído na Loja virtual", () => {
  it("chave nova, sem ciclo nem referência inválida; exige só produtos; Loja virtual não ganhou dependência no runtime", () => {
    expect(validateCatalog(MODULES_CATALOG)).toEqual([]);
    const cat = MODULE_MAP.get("ecommerce.catalogo")!;
    expect(cat).toMatchObject({ classification: "commercial", kinds: ["retail"], requires: ["cadastros.produtos"], impliedBy: ["ecommerce.loja"] });
    expect(missingDependencies(MODULES_CATALOG, new Set(["ecommerce.catalogo", "cadastros.produtos"]))).toEqual([]);
    // a Loja virtual continua exigindo só o que já exigia: quem tem a Loja não precisa de ação nenhuma
    expect(MODULE_MAP.get("ecommerce.loja")!.requires).toEqual(["cadastros.produtos", "fiscal.nfe"]);
    expect(missingDependencies(MODULES_CATALOG, new Set(["ecommerce.loja", "cadastros.produtos", "fiscal.nfe"]))).toEqual([]);
  });

  it("nenhuma tela da Loja virtual perdeu dono; as telas da vitrine passaram a ter os dois donos", () => {
    for (const r of MODULE_MAP.get("ecommerce.loja")!.surfaces.routes ?? []) expect(modulesForPath(r)!.modules, r).toContain("ecommerce.loja");
    for (const r of ["/comercio-digital", "/comercio-digital/editor", "/comercio-digital/catalogo", "/comercio-digital/modelos", "/comercio-digital/ver-loja", "/loja/minha-loja"]) {
      expect(modulesForPath(r)!.modules.sort(), r).toEqual(["ecommerce.catalogo", "ecommerce.loja"]);
    }
    for (const r of ["/comercio-digital/pedidos", "/comercio-digital/pagamentos", "/comercio-digital/frete", "/comercio-digital/expedicao", "/comercio-digital/monitor"]) {
      expect(modulesForPath(r)!.modules, r).toEqual(["ecommerce.loja"]);
    }
  });

  it("área comercio_digital inclui o 11.01 (menu do ERP e provisionamento)", () => {
    expect(CONTRACT_MODULE_V1_KEYS.comercio_digital).toContain("ecommerce.catalogo");
    expect(contractModuleOfV1Key("ecommerce.catalogo")).toBe("comercio_digital");
    expect(catalog.translations.provisioningModules.comercio_digital.units).toEqual(expect.arrayContaining(["11.01", "12.01"]));
    expect(catalog.translations.v1Keys["ecommerce.catalogo"]).toBe("11.01");
  });

  it("provisionamento por área: comércio digital liga o Catálogo público junto (só acrescenta)", async () => {
    const keys = await v1KeysForContract(["comercio_digital"], "retail");
    expect(keys).toContain("ecommerce.catalogo");
    expect(await v1KeysForContract(["comercio_digital"], "accounting")).not.toContain("ecommerce.catalogo");
  });
});

describe("catálogo v2 2.8.0-proposta", () => {
  it("versão nova e status descrevendo as mudanças", () => {
    // a partir da 2.8.0; cada entrega seguinte sobe a versão (regra do titular: toda mudança no catálogo sai com versão nova)
    expect(catalog.catalogVersion).toMatch(/^2\.8\.\d+-proposta$/);
    expect(catalog.status).toContain("11.01");
    expect(catalog.status).toContain("Nenhum item removido");
  });

  it("11.01: unidade própria, vendável, de varejo, exige 01.04; 12.01 exige 11.01 e continua vendável", () => {
    expect(item("11.01")).toMatchObject({ commercialUnit: "11.01", includedIn: null, devStatus: "OP", availability: "disponivel", commercialClass: "MODULO_COMERCIAL" });
    expect(item("11.01").dependencies.required).toEqual(["01.04"]);
    expect(item("11.01").dependencies.required).not.toContain("04.01");
    expect(unit("11.01")).toMatchObject({ sellable: true, companyKinds: ["retail"], v1Key: "ecommerce.catalogo", requires: ["01.04"] });
    expect(unit("12.01").requires).toEqual(["01.04", "04.01", "11.01"]);
    expect(unit("12.01").sellable).toBe(true);
  });

  it("dentro do 11.01: 11.03 a 11.07 e 11.12 (11.07 e 11.12 agora OP); carrinho, pedido e domínio ficam na Loja", () => {
    for (const c of ["11.03", "11.04", "11.05", "11.06", "11.07", "11.12"]) expect(INCLUDED_IN[c], c).toBe("11.01");
    for (const c of ["11.07", "11.12"]) expect(item(c)).toMatchObject({ devStatus: "OP", availability: "disponivel" });
    for (const c of ["11.09", "11.11"]) expect(INCLUDED_IN[c], c).toBe("12.01");
    expect(resolveCode("11.12").units).toEqual(["11.01"]);
  });

  it("mudanças de unidade aprovadas", () => {
    for (const c of ["20.01", "20.02", "20.10", "20.18", "21.22"]) expect(INCLUDED_IN[c], c).toBe("20.03");
    expect(INCLUDED_IN["12.14"]).toBe("12.01");
  });

  it("saídas sem unidade: continuam no catálogo, com as chaves v1 só como rastreabilidade", () => {
    for (const c of ["15.02", "39.01", "23.07", "36.03", "41.01", "15.08", "15.10", "16.15", "16.16", "16.18", "14.29", "46.07", "46.09", "14.20"]) {
      expect(item(c), c).toBeTruthy();
      expect(item(c).includedIn, c).toBeNull();
      expect(item(c).v1Keys.length, c).toBeGreaterThan(0);
      expect(item(c).notes, c).toContain("Fora de unidade comercial");
      expect(INCLUDED_IN[c], c).toBeUndefined();
    }
  });

  it("18.36 operacional; nenhuma unidade licenciável perdeu o vendável", () => {
    expect(item("18.36")).toMatchObject({ devStatus: "OP", availability: "disponivel" });
    const before = ["01.04", "01.02", "07.01", "10.01", "12.01", "15.01", "18.03", "18.18", "20.03", "46.01", "05.06"];
    for (const c of before) expect(unit(c).sellable, c).toBe(true);
  });
});

describe("acesso: quem tem a Loja virtual continua com a vitrine", () => {
  let store: MemoryStore;
  let A: Doc;
  const meta = { clientId: "interos-test", source: "push" as const };
  const snap = (companyId: string, version: number, items: LicenseSnapshot["items"]): LicenseSnapshot => ({ licenseVersion: version, companyId, product: "erp-intercert", commercialStatus: "active", items, issuedAt: new Date().toISOString(), controlMode: "enforced" } as LicenseSnapshot);

  beforeEach(async () => {
    store = freshStore();
    A = (await createCompanyWithDefaults(store, { name: "Alfa Catálogo Ficticia", cnpj: "33333333000191", key: "alfa-cat" })).company;
  });

  it("empresa com a Loja virtual: o Catálogo vale como ligado sem registro próprio e a vitrine segue no modo loja", async () => {
    await provisionModules(store, A.id, ["cadastros.produtos", "fiscal.nfe", "ecommerce.loja"], "teste");
    const doc = await loadCompanyModules(store, A.id);
    expect(doc!.modules["ecommerce.catalogo"]?.state).not.toBe("enabled");
    expect(decide(doc, "ecommerce.catalogo").level).toBe("full");
    expect(await storeModeOf(store, A.id)).toEqual({ mode: "store", level: "full" });
  });

  it("só o Catálogo público: modo catálogo; sem nenhum dos dois a vitrine sai do ar", async () => {
    await provisionModules(store, A.id, ["cadastros.produtos", "ecommerce.catalogo"], "teste");
    const doc = await loadCompanyModules(store, A.id);
    expect(decide(doc, "ecommerce.loja").level).toBe("none");
    expect(decide(doc, "ecommerce.catalogo").level).toBe("full");
    expect(await storeModeOf(store, A.id)).toEqual({ mode: "catalog", level: "full" });
    const B = (await createCompanyWithDefaults(store, { name: "Beta Sem Vitrine Ficticia", cnpj: "44444444000191", key: "beta-cat" })).company;
    await provisionModules(store, B.id, ["cadastros.produtos"], "teste");
    expect(await storeModeOf(store, B.id)).toBeNull();
  });

  it("licença com 01.04 e 11.01 liga o Catálogo público; retrato só com a 12.01 não pede o 11.01 nem desliga nada", async () => {
    await provisionModules(store, A.id, ["cadastros.produtos"], "teste");
    const r1 = await applyLicense(store, A.id, snap(A.id, 1, [{ code: "01.04", state: "active" }, { code: "11.01", state: "active" }]), meta);
    expect(r1.status).toBe("applied");
    expect(r1.plan!.rejectedItems).toEqual([]);
    expect(decide(await loadCompanyModules(store, A.id), "ecommerce.catalogo").level).toBe("full");
    expect(await storeModeOf(store, A.id)).toEqual({ mode: "catalog", level: "full" });
  });

  it("retrato só com a 12.01 (sem o 11.01) para quem já tem a Loja: nada é recusado nem desligado", async () => {
    await provisionModules(store, A.id, ["cadastros.produtos", "fiscal.nfe", "ecommerce.loja"], "teste");
    const r = await applyLicense(store, A.id, snap(A.id, 1, [{ code: "01.04", state: "active" }, { code: "04.01", state: "active" }, { code: "12.01", state: "active" }]), meta);
    expect(r.status).toBe("applied");
    expect(r.plan!.rejectedItems).toEqual([]);
    expect(r.plan!.changes.filter((c) => c.action === "disable")).toEqual([]);
    const doc = await loadCompanyModules(store, A.id);
    expect(decide(doc, "ecommerce.loja").level).toBe("full");
    expect(decide(doc, "ecommerce.catalogo").level).toBe("full");
    expect(await storeModeOf(store, A.id)).toEqual({ mode: "store", level: "full" });
  });
});

describe("vitrine só catálogo: publicar sem recebimentos, entrega nem NF-e, com WhatsApp", () => {
  let store: MemoryStore;
  let refs: DemoRefs;
  let admin: Ctx;

  beforeEach(async () => {
    store = freshStore();
    refs = await seedBase(store);
    admin = await refs.ctxFor("admin", "matriz");
  }, 120_000);

  const prepare = async (whatsapp: string) => {
    await createStore(admin, { name: "Catálogo Teste" });
    await saveLegalContact(admin, { companyName: "Comércio Teste Ltda", cnpj: "11222333000181", address: "Rua das Flores, 100 — Centro — São Paulo/SP", email: "contato@loja-teste.com.br", phone: "1133334444" }, { whatsapp, email: "contato@loja-teste.com.br", phone: "1133334444", hours: "9h às 18h" });
    await addToCatalog(admin, [refs.products.caderno.id]);
    await saveListing(admin, refs.products.caderno.id, { title: "Caderno", description: "Caderno da vitrine de testes.", images: [], featured: false, published: true, weightGrams: 400 });
  };

  it("empresa sem controle de módulos (legado) continua no modo loja, com os mesmos requisitos de sempre", async () => {
    expect(await storeModeOf(store, admin.companyId)).toEqual({ mode: "store", level: "full" });
    await prepare("11999990000");
    const st = (await storeOfCompany(store, admin.companyId))!;
    expect((await readiness(admin, st)).map((r) => r.key)).toEqual(["identity", "catalog", "payments", "shipping", "legal", "pages", "fiscal", "domain"]);
  });

  it("só catálogo: requisitos sem pagamento/entrega/NF-e; WhatsApp obrigatório; publicada, a vitrine mostra o produto", async () => {
    expect((await provisionModules(store, admin.companyId, ["cadastros.produtos", "ecommerce.catalogo"], "teste")).created).toBe(true);
    await prepare("");
    let st = (await storeOfCompany(store, admin.companyId))!;
    const items = await readiness(admin, st);
    expect(items.map((r) => r.key)).toEqual(["identity", "catalog", "whatsapp", "legal", "pages"]);
    expect(items.find((r) => r.key === "whatsapp")).toMatchObject({ ok: false, blocking: true });
    await expect(publishStore(admin)).rejects.toMatchObject({ code: "not_ready" });
    await saveLegalContact(admin, { companyName: "Comércio Teste Ltda", cnpj: "11222333000181", address: "Rua das Flores, 100 — Centro — São Paulo/SP", email: "contato@loja-teste.com.br", phone: "1133334444" }, { whatsapp: "11999990000", email: "contato@loja-teste.com.br", phone: "1133334444", hours: "9h às 18h" });
    await publishStore(admin);
    st = (await storeOfCompany(store, admin.companyId))!;
    expect(st.status).toBe("published");
    const cat = await publicCatalog(store, st);
    expect(cat.cards.map((c) => c.productId)).toEqual([refs.products.caderno.id]);
    const audits = await listAll(store, "audit_logs", { filters: [["eq", "companyId", admin.companyId], ["eq", "action", "ecommerce.store_publish"]] });
    expect(audits.length).toBe(1);
  });
});
