import { listAll } from "@/lib/db";
import type { Doc } from "@/lib/db/types";
import { assert } from "@/lib/core/errors";
import { requireAction, type Ctx } from "@/lib/core/ctx";
import { onlyDigits } from "@/lib/core/text";
import { UNITS_V2 } from "@/lib/modules/units-v2.generated";
import { getFiscalConfig } from "@/domain/fiscal/service";
import { certificateDaysLeft, issuerChecklist } from "@/domain/fiscal/config";
import { pdvOfflineSettings, realNfceBranch } from "@/domain/pdv-offline";
import { mdfeSettings } from "@/domain/transport/mdfe";
import { cteSettings } from "@/domain/transport/cte";
import { ciotSettings } from "@/domain/transport/ciot";

/**
 * Fase 7 — o que falta para o teste real (homologação) das entregas novas, por filial. Só leitura: confere o que o
 * ERP sabe (cadastros, certificado, configurações) e lista o que depende de fora (aparelhos, ANTT, IPEF). Nenhuma
 * unidade é liberada aqui: a liberação no catálogo só acontece depois do teste real registrado em docs/validacao.md.
 */

export interface CheckItem {
  label: string;
  ok: boolean;
  /** onde resolver no ERP */
  href?: string;
}

export interface UnitReadiness {
  code: string;
  name: string;
  devStatus: string;
  sellable: boolean;
  moduleOn: boolean;
  items: CheckItem[];
  /** o que depende de fora do ERP (aparelhos, órgãos, decisões do titular) — sempre conferido à mão */
  external: string[];
  ready: boolean;
}

export interface RealTestReadiness {
  base: CheckItem[];
  units: UnitReadiness[];
}

const unit = (code: string) => {
  const u = UNITS_V2.find((x) => x.code === code);
  assert(u, `Unidade ${code} fora do catálogo.`);
  return u;
};

/** Chaves de módulo conferidas (a tela resolve a habilitação no servidor e passa o resultado). */
export const REAL_TEST_MODULES = ["vendas.consulta_precos", "vendas.pdv_offline", "fiscal.mdfe_carga_propria", "fiscal.cte_emissao", "fiscal.ciot"] as const;

export async function realTestReadiness(ctx: Ctx, company: Record<string, any> | null, modulesOn: Partial<Record<(typeof REAL_TEST_MODULES)[number], boolean>> = {}): Promise<RealTestReadiness> {
  requireAction(ctx, "homologacao.view");
  const branchId = ctx.branchId;
  assert(branchId, "Selecione a filial no topo da tela.");
  const branch = await ctx.store.get("branches", branchId);
  assert(branch && branch.companyId === ctx.companyId, "Filial não encontrada.");
  const comp = (company ?? (await ctx.store.getOrThrow("companies", ctx.companyId))) as Doc;
  const cfg = await getFiscalConfig(ctx.store, ctx.companyId, branchId);
  const days = certificateDaysLeft(cfg?.certificate ?? null);
  const hasCert = Boolean(cfg?.certificate?.fileId) && days != null && days > 0;
  const issuer = issuerChecklist(comp, branch).filter((c) => !c.label.startsWith("Inscrição municipal"));
  const base: CheckItem[] = [
    ...issuer.map((c) => ({ ...c, href: "/fiscal/configuracoes" })),
    { label: hasCert ? `Certificado A1 no cofre fiscal (vence em ${days} dias)` : "Certificado A1 válido no cofre fiscal", ok: hasCert, href: "/fiscal/configuracoes" },
  ];
  const certOk = hasCert && issuer.every((c) => c.ok);

  const byBranch = (rows: Doc[]) => rows.filter((r) => r.branchId === branchId);
  const on = async (key: (typeof REAL_TEST_MODULES)[number]) => modulesOn[key] === true;
  const units: UnitReadiness[] = [];
  const push = (code: string, moduleOn: boolean, items: CheckItem[], external: string[]) => {
    const u = unit(code);
    const all = [{ label: "Módulo habilitado para a empresa", ok: moduleOn, href: "/administracao/modulos" }, ...items];
    units.push({ code, name: u.name, devStatus: u.devStatus, sellable: u.sellable, moduleOn, items: all, external, ready: all.every((i) => i.ok) });
  };

  // 46.11 — Consulta de preços
  const devices = byBranch(await listAll(ctx.store, "price_check_devices", { filters: [["eq", "companyId", ctx.companyId]] }));
  push("46.11", await on("vendas.consulta_precos"), [{ label: "Um aparelho pareado nesta filial", ok: devices.some((d) => d.status === "active"), href: "/administracao/terminais/consulta-precos" }], [
    "Tablet ou celular (Android com Chrome, de preferência) na loja",
    "Leitor de código de barras USB ou Bluetooth em modo teclado",
  ]);

  // 07.18 — PDV sem internet
  const offline = await pdvOfflineSettings(ctx.store, ctx.companyId, branchId);
  const realNfce = await realNfceBranch(ctx.store, ctx.companyId, branchId);
  const packages = byBranch(await listAll(ctx.store, "pdv_offline_packages", { filters: [["eq", "companyId", ctx.companyId]] }));
  push("07.18", await on("vendas.pdv_offline"), [
    { label: "Venda sem internet ligada nesta filial", ok: offline.enabled, href: "/pdv/sem-internet" },
    { label: "Filial sem NFC-e real (até a decisão sobre o conector do caixa)", ok: !realNfce, href: "/fiscal/configuracoes" },
    { label: "Um pacote do caixa já baixado", ok: packages.length > 0, href: "/pdv/sem-internet" },
  ], ["Computador ou tablet de caixa com leitor de código de barras"]);

  // 04.05 — MDF-e
  const mdfe = await mdfeSettings(ctx, branchId);
  const vehicles = (await listAll(ctx.store, "transport_vehicles", { filters: [["eq", "companyId", ctx.companyId]] })).filter((v) => v.active);
  const drivers = (await listAll(ctx.store, "transport_drivers", { filters: [["eq", "companyId", ctx.companyId]] })).filter((d) => d.active);
  push("04.05", await on("fiscal.mdfe_carga_propria"), [
    { label: "Cadastro e certificado da filial completos (acima)", ok: certOk, href: "/fiscal/configuracoes" },
    { label: "MDF-e em “SEFAZ direto — homologação”", ok: mdfe.provider === "sefaz", href: "/transporte/mdfe" },
    { label: "Um veículo de tração com RENAVAM", ok: vehicles.some((v) => v.kind === "traction" && /^\d{9,11}$/.test(String(v.renavam ?? ""))), href: "/transporte/veiculos" },
    { label: "Um motorista cadastrado", ok: drivers.length > 0, href: "/transporte/motoristas" },
  ], ["Veículo e motorista reais (placa, RENAVAM, tara; nome e CPF)", "NF-e autorizada em homologação para levar no manifesto"]);

  // 04.04 — CT-e
  const cte = await cteSettings(ctx, branchId);
  const customers = await listAll(ctx.store, "customers", { filters: [["eq", "companyId", ctx.companyId]] });
  const withAddress = customers.filter((c) => c.status !== "inactive" && onlyDigits(c.doc ?? "") && Array.isArray(c.addresses) && c.addresses.some((a: any) => /^\d{7}$/.test(String(a?.cityCode ?? ""))));
  push("04.04", await on("fiscal.cte_emissao"), [
    { label: "Cadastro e certificado da filial completos (acima)", ok: certOk, href: "/fiscal/configuracoes" },
    { label: "CT-e em “SEFAZ direto — homologação”", ok: cte.provider === "sefaz", href: "/transporte/cte" },
    { label: "RNTRC da empresa (8 dígitos)", ok: /^\d{8}$/.test(cte.rntrc), href: "/transporte/cte" },
    { label: "Remetente e destinatário cadastrados com município (IBGE)", ok: withAddress.length >= 2, href: "/clientes" },
  ], ["Cliente real para o frete de teste"]);

  // 04.27 — CIOT
  const ciot = await ciotSettings(ctx, branchId);
  push("04.27", await on("fiscal.ciot"), [
    { label: "Cadastro e certificado da filial completos (acima)", ok: certOk, href: "/fiscal/configuracoes" },
    { label: "CIOT em “ANTT direto — homologação”", ok: ciot.provider === "antt", href: "/transporte/ciot" },
    { label: "RNTRC da empresa (8 dígitos)", ok: /^\d{8}$/.test(cte.rntrc), href: "/transporte/cte" },
  ], [
    "Certificado A1 cadastrado na ANTT",
    "Host e contexto da API de homologação confirmados pela ANTT (pef@antt.gov.br)",
    "Programa oficial da ANTT que gera o código da operação (12 dígitos)",
    "Caminhoneiro (TAC) ou transportadora real, com RNTRC ativo",
    "Escolha de uma IPEF (opcional: só para cartão pré-pago ou para não usar a ANTT direto)",
  ]);

  return { base, units };
}
