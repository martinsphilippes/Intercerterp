import { describe, it, expect, beforeAll, beforeEach, afterEach } from "vitest";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { listAll } from "@/lib/db";
import type { Ctx } from "@/lib/core/ctx";
import type { MemoryStore } from "@/lib/db/memory-store";
import { setSetting } from "@/lib/core/settings";
import { loadPfx, type SigningCredentials } from "@/domain/fiscal/sefaz/sign";
import { SoapTransportError, type SoapTransport } from "@/domain/fiscal/sefaz/soap";
import {
  CiotRuleError, brasiliaDateTime, cancelJson, cancelWindowOpen, closeJson, declarationJson, normalizeRntrc, rectifyJson, rntrcForMdfe, simulatedOperationId, validateDeclaration, type CiotDeclarationInput,
} from "@/domain/transport/ciot-rules";
import { AnttCiotProvider, CIOT_ENDPOINTS_SOURCE, CIOT_PRODUCTION_RELEASED, ciotEndpoint } from "@/domain/transport/ciot-provider";
import {
  CIOT_SETTINGS_KEY, cancelCiot, checkCiotCarrier, ciotSettings, closeCiot, consultCiot, createCiotDraft, declareCiot, discardCiotDraft, getCiot, listCiot, rectifyCiot, saveCiotSettings, setCiotDepsForTests, type CiotDraftInput,
} from "@/domain/transport/ciot";
import { emitterPfx, makeCa } from "./sefaz-support";

/**
 * CIOT (04.27): regras do DCS PEF v1.2 da ANTT conferidas localmente; ANTT direto com servidor falso (contrato JSON,
 * códigos 110/111 e de rejeição, HTTP 403, falha de conexão); Simulação.
 */

const TAC = "52998224725"; // CPF válido do contratado (TAC)
const DEST = "34028316000103";
const OWN = "11222333000181"; // CNPJ da matriz no seed
const NOW = new Date("2026-12-15T13:00:00Z"); // 10:00 em Brasília

const decl = (over: Partial<CiotDeclarationInput> = {}): CiotDeclarationInput => ({
  operationId: "123456789012",
  type: 1,
  contractedDoc: TAC,
  contractedRntrc: "12345678",
  contractorDoc: OWN,
  recipientDoc: DEST,
  freight: 350000,
  declaredAt: NOW,
  contingency: false,
  tripStart: "2026-12-16",
  tripEnd: "2026-12-18",
  vehicles: [{ plate: "ABC1D23", axles: 3, kind: "automotor", rntrc: "12345678" }],
  routes: [{ origin: { cityCode: "3550308" }, destination: { cityCode: "3304557" }, distanceKm: 430 }],
  cargo: { natureCode: "0001", weightGrams: 12_000_500, typeCode: 5 },
  payments: [{ type: 6, pixKey: "motorista@example.com", creditedDoc: TAC }],
  indicators: { highPerformance: false, emptyReturn: true, composition: false },
  ...over,
});
const err = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(CiotRuleError);
    return (e as Error).message;
  }
  throw new Error("esperava recusa");
};

describe("CIOT — regras do DCS PEF v1.2", () => {
  it("RNTRC: 8 dígitos ganha zero à esquerda; 9 mantém; outro tamanho é recusado (B60); MDF-e usa 8", () => {
    expect(normalizeRntrc("12345678")).toBe("012345678");
    expect(normalizeRntrc("012345678")).toBe("012345678");
    expect(err(() => normalizeRntrc("1234567"))).toContain("B60");
    expect(rntrcForMdfe("012345678")).toBe("12345678");
    expect(() => rntrcForMdfe("912345678")).toThrow(CiotRuleError);
  });

  it("declaração de carga lotação: JSON na forma do exemplo oficial (nomes, tipos e horário de Brasília)", () => {
    const j = declarationJson(decl());
    expect(j).toEqual({
      IdOperacaoTransporte: "123456789012",
      TipoOperacao: 1,
      CpfCnpjContratado: TAC,
      RNTRCContratado: "012345678",
      CpfCnpjContratante: OWN,
      CpfCnpjDestinatario: DEST,
      ValorFrete: "3500.00",
      DataDeclaracao: "2026-12-15T10:00:00",
      IndContingencia: "false",
      DataInicioViagem: "2026-12-16",
      DataFimViagem: "2026-12-18",
      Veiculos: [{ Placa: "ABC1D23", RNTRC: "012345678", NumeroEixos: "3" }],
      OrigemDestino: [{ Origem: { CodigoMunicipioOrigem: "3550308" }, Destino: { CodigoMunicipioDestino: "3304557" }, DistanciaPercorrida: 430 }],
      DadosCarga: { CodigoNaturezaCarga: "0001", PesoCarga: "12000.50", CodigoTipoCarga: "5" },
      InfPagamento: [{ TipoPagamento: 6, CpfCnpjCreditado: TAC, ChavePix: "motorista@example.com", IndPagamento: "0" }],
      InfIndicadoresOperacionais: { IndAltoDesempenho: "false", IndRetornoVazio: "true", ComposicaoVeicular: "false" },
    });
    expect(brasiliaDateTime(new Date("2026-07-01T03:30:00Z"))).toBe("2026-07-01T00:30:00");
  });

  it("TAC-agregado: sem destinatário, início, origem/destino nem carga; prazo de 10 a 30 dias (B30, B56, B62, B123)", () => {
    const ok = decl({ type: 3, recipientDoc: null, tripStart: null, tripEnd: "2026-12-30", routes: [], cargo: null, indicators: null });
    const j = declarationJson(ok);
    expect(j.DataInicioViagem).toBeUndefined();
    expect(j.CpfCnpjDestinatario).toBeUndefined();
    expect(j.OrigemDestino).toBeUndefined();
    expect(err(() => validateDeclaration({ ...ok, tripStart: "2026-12-15" }, NOW))).toContain("B56");
    expect(err(() => validateDeclaration({ ...ok, tripEnd: "2026-12-20" }, NOW))).toContain("B123");
    expect(err(() => validateDeclaration({ ...ok, tripEnd: "2027-01-20" }, NOW))).toContain("B30");
    expect(err(() => validateDeclaration({ ...ok, recipientDoc: DEST }, NOW))).toContain("B62");
    expect(err(() => validateDeclaration({ ...ok, carrier: { kind: "ETC", equiparado: false, active: true } }, NOW))).toContain("B27");
  });

  it("datas: tolerância da declaração (B11), início no passado (B6) ou longe (B22), 90 dias (B21), fim antes do início (B13)", () => {
    expect(err(() => validateDeclaration(decl({ declaredAt: new Date(NOW.getTime() - 20 * 60000) }), NOW))).toContain("B11");
    expect(err(() => validateDeclaration(decl({ tripStart: "2026-12-14" }), NOW))).toContain("B6");
    expect(err(() => validateDeclaration(decl({ tripStart: "2027-01-20", tripEnd: "2027-01-21" }), NOW))).toContain("B22");
    expect(err(() => validateDeclaration(decl({ tripEnd: "2027-04-01" }), NOW))).toContain("B21");
    expect(err(() => validateDeclaration(decl({ tripEnd: "2026-12-15" }), NOW))).toContain("B13");
  });

  it("contingência: justificativa obrigatória (B103) e só com contingência (B104); até 168 h atrás (B96)", () => {
    const back = new Date(NOW.getTime() - 48 * 3600000);
    expect(err(() => validateDeclaration(decl({ contingency: true, declaredAt: back, tripStart: "2026-12-13" }), NOW))).toContain("B103");
    validateDeclaration(decl({ contingency: true, contingencyReason: "Sistema da ANTT fora do ar", declaredAt: back, tripStart: "2026-12-13" }), NOW);
    expect(declarationJson(decl({ contingency: true, contingencyReason: "Sistema da ANTT fora do ar", declaredAt: back, tripStart: "2026-12-13" })).JustificativaContingencia).toBe("Sistema da ANTT fora do ar");
    expect(err(() => validateDeclaration(decl({ contingencyReason: "x" }), NOW))).toContain("B104");
    expect(err(() => validateDeclaration(decl({ contingency: true, contingencyReason: "queda", declaredAt: new Date(NOW.getTime() - 8 * 86400000), tripStart: "2026-12-07" }), NOW))).toContain("B96");
  });

  it("veículos: placa, duplicidade (XXXXXXX pode repetir), até 5, um automotor, eixos e cavalo sem implemento", () => {
    const v = (plate: string, kind: "automotor" | "implemento", axles = 2, tractor = false) => ({ plate, kind, axles, tractor });
    expect(err(() => validateDeclaration(decl({ vehicles: [v("ABC1234", "automotor"), v("ABC1234", "implemento")] }), NOW))).toContain("B5");
    validateDeclaration(decl({ vehicles: [v("ABC1234", "automotor", 3, true), v("XXXXXXX", "implemento"), v("XXXXXXX", "implemento")] }), NOW);
    expect(err(() => validateDeclaration(decl({ vehicles: [v("ABC1234", "automotor"), v("ABD1234", "implemento"), v("ABE1234", "implemento"), v("ABF1234", "implemento"), v("ABG1234", "implemento"), v("ABH1234", "implemento")] }), NOW))).toContain("B49");
    expect(err(() => validateDeclaration(decl({ vehicles: [v("ABC1234", "automotor"), v("ABD1234", "automotor")] }), NOW))).toContain("B84");
    expect(err(() => validateDeclaration(decl({ vehicles: [v("ABD1234", "implemento")] }), NOW))).toContain("B83");
    expect(err(() => validateDeclaration(decl({ vehicles: [v("ABC1234", "automotor", 5)] }), NOW))).toContain("B101");
    expect(err(() => validateDeclaration(decl({ vehicles: [v("ABC1234", "automotor", 3, true)] }), NOW))).toContain("B117");
    expect(err(() => validateDeclaration(decl({ vehicles: [v("AB12345", "automotor")] }), NOW))).toContain("B4");
    expect(err(() => validateDeclaration(decl({ vehicles: [v("XXXXXXX", "automotor")] }), NOW))).toContain("XXXXXXX");
  });

  it("origem e destino: mesma forma nos dois lados (B111), lat/long juntas (B110), mesmo município/CEP/ponto (B124–B126)", () => {
    const r = (o: any, d: any) => decl({ routes: [{ origin: o, destination: d, distanceKm: 10 }] });
    expect(err(() => validateDeclaration(r({ cityCode: "3550308" }, { zip: "20000000" }), NOW))).toContain("B111");
    expect(err(() => validateDeclaration(r({ lat: "-23.5" }, { lat: "-22.9", lng: "-43.2" }), NOW))).toContain("B110");
    expect(err(() => validateDeclaration(r({ cityCode: "3550308" }, { cityCode: "3550308" }), NOW))).toContain("B124");
    expect(err(() => validateDeclaration(r({ zip: "01001000" }, { zip: "01001-000" }), NOW))).toContain("B125");
    expect(err(() => validateDeclaration(r({ lat: "-23.5", lng: "-46.6" }, { lat: "-23.500", lng: "-46.6" }), NOW))).toContain("B126");
    expect(err(() => validateDeclaration(r({}, {}), NOW))).toContain("B109");
    // forma mais específica vale: CEP + município de um lado e CEP do outro → ambos "CEP"
    validateDeclaration(r({ cityCode: "3550308", zip: "01001000" }, { zip: "20000000" }), NOW);
  });

  it("pagamento: Pix exige chave (B92) e recusa dados bancários (B99); cartão de IP proibido (B118); “Outros” proibido para TAC (B100)", () => {
    expect(err(() => validateDeclaration(decl({ payments: [{ type: 6, creditedDoc: TAC }] }), NOW))).toContain("B92");
    expect(err(() => validateDeclaration(decl({ payments: [{ type: 6, pixKey: "a@b.co", bank: "001", creditedDoc: TAC }] }), NOW))).toContain("B99");
    expect(err(() => validateDeclaration(decl({ payments: [{ type: 2, bank: "001", creditedDoc: TAC }] }), NOW))).toContain("B92");
    expect(err(() => validateDeclaration(decl({ payments: [{ type: 1, bank: "001", account: "1", creditedDoc: TAC }] }), NOW))).toContain("B118");
    expect(err(() => validateDeclaration(decl({ payments: [{ type: 5, creditedDoc: TAC }], carrier: { kind: "TAC", equiparado: false, active: true } }), NOW))).toContain("B100");
    validateDeclaration(decl({ payments: [{ type: 5, creditedDoc: TAC }], carrier: { kind: "ETC", equiparado: false, active: true } }), NOW);
    // a prazo: uma entrada de pagamento por parcela, com número de 3 dígitos
    const j = declarationJson(decl({ payments: [{ type: 2, bank: "341", agency: "1234", account: "56789-0", creditedDoc: TAC, installments: [{ number: 1, dueDate: "2026-12-20", value: 150000 }, { number: 2, dueDate: "2027-01-20", value: 200000 }] }] }));
    expect(j.InfPagamento).toEqual([
      { TipoPagamento: 2, CpfCnpjCreditado: TAC, CodigoInstituicaoFinanceira: "341", NumeroAgencia: "1234", NumeroConta: "56789-0", IndPagamento: "1", NumeroParcela: "001", DataVencimento: "2026-12-20", ValorParcela: "1500.00" },
      { TipoPagamento: 2, CpfCnpjCreditado: TAC, CodigoInstituicaoFinanceira: "341", NumeroAgencia: "1234", NumeroConta: "56789-0", IndPagamento: "1", NumeroParcela: "002", DataVencimento: "2027-01-20", ValorParcela: "2000.00" },
    ]);
  });

  it("fracionada: contratantes da carga obrigatórios (B67) e diferentes do contratante (B119); destinatário obrigatório (B66); B115 e B14", () => {
    expect(err(() => validateDeclaration(decl({ type: 2, indicators: null }), NOW))).toContain("B67");
    expect(err(() => validateDeclaration(decl({ type: 2, indicators: null, cargo: { natureCode: "0001", weightGrams: 1000, typeCode: 5, fracContractors: [OWN] } }), NOW))).toContain("B119");
    const frac = declarationJson(decl({ type: 2, indicators: null, cargo: { natureCode: "0001", weightGrams: 1000, typeCode: 5, fracContractors: [DEST] } }));
    expect((frac.DadosCarga as any).ContratantesCargFrac).toEqual([DEST]);
    expect(frac.InfIndicadoresOperacionais).toBeUndefined();
    expect(err(() => validateDeclaration(decl({ cargo: { natureCode: "0001", weightGrams: 1000, typeCode: 5, fracContractors: [DEST] } }), NOW))).toContain("B64");
    expect(err(() => validateDeclaration(decl({ recipientDoc: null }), NOW))).toContain("B66");
    expect(err(() => validateDeclaration(decl({ contractedDoc: OWN, contractorDoc: DEST, declarantDoc: OWN, carrier: { kind: "CTC", equiparado: false, active: true } }), NOW))).toContain("B115");
    expect(err(() => validateDeclaration(decl({ carrier: { kind: "TAC", equiparado: false, active: false } }), NOW))).toContain("B14");
    expect(err(() => validateDeclaration(decl({ freight: 0 }), NOW))).toContain("B4");
    expect(err(() => validateDeclaration(decl({ cargo: { natureCode: "1", weightGrams: 1000, typeCode: 5 } }), NOW))).toContain("B69");
    expect(err(() => validateDeclaration(decl({ cargo: { natureCode: "0001", weightGrams: 0, typeCode: 5 } }), NOW))).toContain("B18");
  });

  it("cancelamento, retificação e encerramento: CIOT de 16 dígitos e regras por tipo", () => {
    const c16 = "1234567890121234";
    expect(cancelJson(c16, "Viagem desmarcada pelo cliente")).toEqual({ CodigoIdentificacaoOperacao: c16, MotivoCancelamento: "Viagem desmarcada pelo cliente" });
    expect(() => cancelJson(c16, "curto")).toThrow(CiotRuleError);
    expect(err(() => cancelJson("123456789012", "Viagem desmarcada pelo cliente"))).toContain("B34");
    expect(cancelWindowOpen("2026-12-15", new Date("2026-12-16T20:00:00Z"))).toBe(true);
    expect(cancelWindowOpen("2026-12-15", new Date("2026-12-17T04:00:00Z"))).toBe(false);
    const ctx = { tripStart: "2026-12-16", tripEnd: "2026-12-18", closed: false, now: NOW };
    expect(err(() => rectifyJson(c16, 1, { freight: 100 }, ctx))).toContain("B121");
    expect(rectifyJson(c16, 2, { freight: 400000, cargo: { weightGrams: 5000 } }, ctx)).toEqual({ CodigoIdentificacaoOperacao: c16, ValorFrete: "4000.00", DadosCarga: { PesoCarga: "5.00" } });
    expect(err(() => rectifyJson(c16, 2, { tripEnd: "2026-12-20" }, ctx))).toContain("B57");
    expect(err(() => rectifyJson(c16, 3, { tripEnd: "2026-12-30" }, { ...ctx, tripStart: "2026-12-15" }))).toContain("B109");
    expect(closeJson(c16, 1, { weightGrams: 12_000_000 }, { tripStart: "2026-12-15", now: NOW })).toEqual({ CodigoIdentificacaoOperacao: c16, DadosCarga: { PesoTotalCarga: "12000.00" } });
    expect(closeJson(c16, 2, {}, { tripStart: "2026-12-15", now: NOW })).toEqual({ CodigoIdentificacaoOperacao: c16 });
    expect(err(() => closeJson(c16, 3, { routes: [{ origin: { cityCode: "3550308" }, destination: { cityCode: "3304557" }, distanceKm: 430, trips: 2 }] }, { tripStart: "2026-12-10", now: NOW }))).toContain("B116");
    const tac = closeJson(c16, 3, { routes: [{ origin: { cityCode: "3550308" }, destination: { cityCode: "3304557" }, distanceKm: 430, trips: 2 }] }, { tripStart: "2026-12-01", now: NOW });
    expect(tac.OrigemDestino).toEqual([{ Origem: { CodigoMunicipioOrigem: "3550308" }, Destino: { CodigoMunicipioDestino: "3304557" }, DistanciaPercorrida: 430, QtdViagens: 2 }]);
    expect(err(() => closeJson(c16, 1, {}, { tripStart: "2026-12-16", now: NOW }))).toContain("B46");
  });

  it("endereços vêm do arquivo de dados com fonte e data; produção bloqueada; código simulado começa com 9999", () => {
    expect(ciotEndpoint("homologacao", "DeclaracaoOperacaoTransporte")).toBe("https://appservices-hml.antt.gov.br/pefServices/api/DeclaracaoOperacaoTransporte");
    expect(ciotEndpoint("producao", "ConsultarCIOTGerado")).toBe("https://appservices.antt.gov.br/pefServices/api/ConsultarCIOTGerado");
    expect(CIOT_ENDPOINTS_SOURCE.source).toContain("dcs_pef_v1-2.pdf");
    expect(CIOT_ENDPOINTS_SOURCE.date).toBe("2026-12-15");
    expect(CIOT_PRODUCTION_RELEASED).toBe(false);
    expect(() => new AnttCiotProvider("producao", async () => ({ keyPem: "", certPem: "" }))).toThrow(/produção/);
    expect(simulatedOperationId()).toMatch(/^9999\d{8}$/);
  });
});

// ───────────────────────────── no ERP

let store: MemoryStore;
let refs: DemoRefs;
let admin: Ctx;
let clock: Date;
let cred: SigningCredentials;

beforeAll(() => {
  const pki = makeCa();
  const p = emitterPfx(pki, OWN, "senha-teste");
  cred = loadPfx(p.pfx, "senha-teste");
});

const draft = (over: Partial<CiotDraftInput> = {}): CiotDraftInput => ({
  type: 1,
  contractedDoc: TAC,
  contractedRntrc: "12345678",
  contractedName: "José Motorista",
  recipientDoc: DEST,
  freight: 350000,
  tripStart: "2026-12-16",
  tripEnd: "2026-12-18",
  vehicles: [{ plate: "abc-1d23", axles: 3, kind: "automotor" }],
  routes: [{ origin: { cityCode: "3550308" }, destination: { cityCode: "3304557" }, distanceKm: 430 }],
  cargo: { natureCode: "0001", weightGrams: 12_000_000, typeCode: 5 },
  payments: [{ type: 6, pixKey: "chave-secreta@example.com", creditedDoc: TAC }],
  ...over,
});

beforeEach(async () => {
  store = freshStore();
  refs = await seedBase(store);
  admin = await refs.ctxFor("admin", "matriz");
  clock = new Date(NOW);
  setCiotDepsForTests({ now: () => clock });
});
afterEach(() => setCiotDepsForTests({}));

describe("CIOT no ERP — Simulação", () => {
  it("rascunho → declarado → encerrado; auditoria sem chave Pix nem CPF aberto", async () => {
    expect((await ciotSettings(admin)).provider).toBe("simulated");
    const d = await createCiotDraft(admin, draft());
    expect(d.status).toBe("draft");
    expect(d.operationId).toMatch(/^9999\d{8}$/);
    expect(d.contractorDoc).toBe(OWN);
    expect(d.vehicles[0].plate).toBe("ABC1D23");
    expect(d.indicators).toEqual({ highPerformance: false, emptyReturn: false, composition: false });
    const ok = await declareCiot(admin, d.id);
    expect(ok.status).toBe("declared");
    expect(ok.ciot).toBe(d.operationId);
    expect(ok.verifier).toMatch(/^\d{4}$/);
    expect(ok.carrier.kind).toBe("TAC");
    expect(await declareCiot(admin, d.id)).toMatchObject({ status: "declared" });
    await expect(rectifyCiot(admin, d.id, { freight: 1 })).rejects.toThrow(/B121/);
    clock = new Date("2026-12-18T20:00:00Z");
    const closed = await closeCiot(admin, d.id, { weightGrams: 11_950_000 });
    expect(closed.status).toBe("closed");
    await expect(cancelCiot(admin, d.id, "Cancelar depois de encerrar")).rejects.toThrow(/declarada/);
    const logs = await listAll(store, "audit_logs", { filters: [["eq", "companyId", admin.companyId]] });
    const mine = logs.filter((l) => l.entityId === d.id);
    expect(mine.map((l) => l.action)).toEqual(expect.arrayContaining(["ciot.create", "ciot.carrier_check", "ciot.issue", "ciot.close"]));
    const text = JSON.stringify(mine);
    expect(text).not.toContain("chave-secreta");
    expect(text).not.toContain(TAC);
    expect(text).toContain("***.982.***-**");
    expect((await listCiot(admin)).map((x) => x.id)).toContain(d.id);
  });

  it("cancela em até 24 h do início; depois disso, bloqueia (B35)", async () => {
    const a = await declareCiot(admin, (await createCiotDraft(admin, draft())).id);
    const c = await cancelCiot(admin, a.id, "Viagem desmarcada pelo cliente");
    expect(c.status).toBe("cancelled");
    expect(c.cancelProtocol).toMatch(/^SIM/);
    const b = await declareCiot(admin, (await createCiotDraft(admin, draft())).id);
    clock = new Date("2026-12-18T04:00:00Z");
    await expect(cancelCiot(admin, b.id, "Viagem desmarcada pelo cliente")).rejects.toThrow(/B35/);
  });

  it("recusa local antes de gravar; descarte; permissão própria; IPEF ainda não contratada", async () => {
    await expect(createCiotDraft(admin, draft({ tripStart: "2026-12-10" }))).rejects.toThrow(/B6/);
    const d = await createCiotDraft(admin, draft());
    expect((await discardCiotDraft(admin, d.id, "errado")).status).toBe("discarded");
    const fiscal = await refs.ctxFor("fiscal", "matriz");
    await expect(createCiotDraft(fiscal, draft())).rejects.toThrow();
    await expect(saveCiotSettings(admin, { provider: "ipef" })).rejects.toThrow(/IPEF/);
    await expect(saveCiotSettings(admin, { provider: "antt" })).rejects.toThrow(/certificado A1/);
    const other = await refs.ctxFor("admin", "shopping");
    await expect(getCiot(other, d.id)).rejects.toThrow(/outra filial/);
  });
});

describe("CIOT no ERP — ANTT direto (servidor falso)", () => {
  const calls: Array<{ url: string; body: any; contentType: string }> = [];
  let reply: (service: string, body: any) => { status?: number; json?: any; text?: string };
  const transport: SoapTransport = {
    async post(url, body, contentType) {
      const parsed = JSON.parse(body);
      calls.push({ url, body: parsed, contentType });
      const r = reply(url.split("/").pop()!, parsed);
      return { status: r.status ?? 200, text: r.text ?? JSON.stringify(r.json) };
    },
  };
  const carrierOk = { CpfCnpjTransportador: TAC, RNTRCTransportador: "012345678", NomeRazaoSocialTransportador: "JOSE MOTORISTA", RNTRCAtivo: true, TipoTransportador: "TAC", EquiparadoTAC: false, Protocolo: "P1", Codigo: "111", Mensagem: "Consulta realizada com sucesso!" };
  const services = () => calls.map((c) => c.url.split("/").pop());

  beforeEach(async () => {
    calls.length = 0;
    setCiotDepsForTests({ now: () => clock, transport, credentials: cred });
    await setSetting(store, admin.companyId, refs.branches.matriz.id, CIOT_SETTINGS_KEY, { provider: "antt" });
  });

  it("exige o código do programa oficial da ANTT (12 dígitos, nunca 9999…)", async () => {
    await expect(createCiotDraft(admin, draft())).rejects.toThrow(/programa oficial da ANTT/);
    await expect(createCiotDraft(admin, draft({ operationId: "999912345678" }))).rejects.toThrow(/Simulação/);
    await createCiotDraft(admin, draft({ operationId: "123456789012" }));
    await expect(createCiotDraft(admin, draft({ operationId: "123456789012" }))).rejects.toThrow(/código novo/);
  });

  it("consulta o transportador e declara: POST JSON na homologação; 110 → declarado com verificador e aviso", async () => {
    const d = await createCiotDraft(admin, draft({ operationId: "123456789012" }));
    reply = (service, body) => {
      if (service === "ConsultarSituacaoTransportador") {
        expect(body).toEqual({ CpfCnpjInteressado: OWN, CpfCnpjTransportador: TAC, RNTRCTransportador: "012345678" });
        return { json: carrierOk };
      }
      expect(body.IdOperacaoTransporte).toBe("123456789012");
      expect(body.DataDeclaracao).toBe("2026-12-15T10:00:00");
      expect(body.InfPagamento[0].ChavePix).toBe("chave-secreta@example.com");
      return { json: { IdOperacaoTransporte: "123456789012", CodigoVerificador: "4321", Protocolo: "PROT-1", Codigo: "110", Mensagem: "Dados inseridos com sucesso!", AvisoTransportador: "Frete abaixo do piso em revisão" } };
    };
    const ok = await declareCiot(admin, d.id);
    expect(services()).toEqual(["ConsultarSituacaoTransportador", "DeclaracaoOperacaoTransporte"]);
    expect(calls[1].url).toBe("https://appservices-hml.antt.gov.br/pefServices/api/DeclaracaoOperacaoTransporte");
    expect(calls[1].contentType).toBe("application/json; charset=utf-8");
    expect(ok).toMatchObject({ status: "declared", ciot: "123456789012", verifier: "4321", protocol: "PROT-1", notice: "Frete abaixo do piso em revisão" });
    expect(ok.contracted.name).toBe("José Motorista");
    expect(ok.carrier).toMatchObject({ kind: "TAC", active: true, equiparado: false });
  });

  it("recusa da ANTT (291 piso) → recusado; corrige e reenvia com o MESMO código", async () => {
    const d = await createCiotDraft(admin, draft({ operationId: "123456789012" }));
    reply = (service) => (service === "ConsultarSituacaoTransportador" ? { json: carrierOk } : { status: 400, json: { Codigo: "291", Mensagem: "Rejeição: O valor do frete informado é menor do que o valor mínimo de frete estabelecido.", Protocolo: "E1" } });
    const r = await declareCiot(admin, d.id);
    expect(r.status).toBe("rejected");
    expect(r.statusCode).toBe("291");
    reply = (service, body) => (service === "ConsultarSituacaoTransportador" ? { json: carrierOk } : { json: { CodigoIdentificacaoOperacao: body.IdOperacaoTransporte, CodigoVerificador: "0007", Protocolo: "P2", Codigo: "110", Mensagem: "ok" } });
    const ok = await declareCiot(admin, d.id);
    expect(ok.status).toBe("declared");
    expect(ok.attempts).toBe(2);
  });

  it("sem resposta (tempo esgotado depois de conectar) → consultar; 111 com CIOT+DV recupera; nunca reenvia antes", async () => {
    const d = await createCiotDraft(admin, draft({ operationId: "123456789012" }));
    reply = (service) => {
      if (service === "ConsultarSituacaoTransportador") return { json: carrierOk };
      throw new SoapTransportError("Tempo esgotado (30 s) aguardando a ANTT.", true, false);
    };
    const u = await declareCiot(admin, d.id);
    expect(u.status).toBe("unknown");
    expect(u.statusMessage).toContain("Tempo esgotado");
    await expect(declareCiot(admin, d.id)).rejects.toThrow(/Consultar na ANTT/);
    await expect(discardCiotDraft(admin, d.id)).rejects.toThrow(/consulte/);
    reply = (service, body) => {
      expect(service).toBe("ConsultarCIOTGerado");
      expect(body).toEqual({ CodigoIdentificacaoOperacao: "123456789012", AnoDeclaracao: 2026 });
      return { json: { CodigoIdentificacaoOperacao: "1234567890125555", Codigo: ["111"], Mensagem: ["Consulta realizada com sucesso!"] } };
    };
    const ok = await consultCiot(admin, d.id);
    expect(ok).toMatchObject({ status: "declared", ciot: "123456789012", verifier: "5555" });
  });

  it("219 (código já cadastrado) → consulta automática; 220 na consulta → pode reenviar", async () => {
    const d = await createCiotDraft(admin, draft({ operationId: "123456789012" }));
    reply = (service) =>
      service === "ConsultarSituacaoTransportador" ? { json: carrierOk } : service === "DeclaracaoOperacaoTransporte" ? { json: { Codigo: "219", Mensagem: "Rejeição: Código de identificação da operação já cadastrado." } } : { json: { CodigoIdentificacaoOperacao: "1234567890129999", Codigo: "111", Mensagem: "ok" } };
    const ok = await declareCiot(admin, d.id);
    expect(services()).toEqual(["ConsultarSituacaoTransportador", "DeclaracaoOperacaoTransporte", "ConsultarCIOTGerado"]);
    expect(ok).toMatchObject({ status: "declared", verifier: "9999" });

    const e = await createCiotDraft(admin, draft({ operationId: "223456789012" }));
    reply = (service) => (service === "ConsultarSituacaoTransportador" ? { json: carrierOk } : { text: "<html>502 Bad Gateway</html>", status: 502 });
    expect((await declareCiot(admin, e.id)).status).toBe("unknown");
    reply = () => ({ json: { Codigo: "220", Mensagem: "Rejeição: Não foi encontrada nenhuma Operação de Transporte com os dados informados." } });
    const back = await consultCiot(admin, e.id);
    expect(back.status).toBe("rejected");
    expect(back.statusMessage).toContain("pode enviar de novo");
  });

  it("HTTP 403 (certificado recusado) não chega a enviar: recusado com orientação; consulta do transportador bloqueia B27 e B14", async () => {
    const d = await createCiotDraft(admin, draft({ operationId: "123456789012" }));
    reply = () => ({ status: 403, text: "Forbidden" });
    await expect(declareCiot(admin, d.id)).rejects.toThrow(/certificado/);
    expect((await getCiot(admin, d.id)).status).toBe("draft");

    const t = await createCiotDraft(admin, draft({ operationId: "323456789012", type: 3, tripStart: null, tripEnd: "2026-12-30", routes: [], cargo: null, recipientDoc: null }));
    reply = () => ({ json: { ...carrierOk, TipoTransportador: "ETC" } });
    await expect(declareCiot(admin, t.id)).rejects.toThrow(/B27/);
    expect(services().filter((s) => s === "DeclaracaoOperacaoTransporte")).toHaveLength(0);
    reply = () => ({ json: { ...carrierOk, RNTRCAtivo: false } });
    await expect(declareCiot(admin, d.id)).rejects.toThrow(/B14/);
    reply = () => ({ json: { Codigo: "207", Mensagem: "Rejeição: Não foi encontrado transportador contratado." } });
    const r = await declareCiot(admin, d.id);
    expect(r.status).toBe("rejected");
    expect(r.statusMessage).toContain("Consulta do transportador recusada");
    const checked = await checkCiotCarrier(admin, d.id);
    expect(checked.carrier.ok).toBe(false);
  });

  it("cancelamento sem resposta fica pendente; repetir o MESMO pedido e receber 222 conta como cancelado", async () => {
    const d = await createCiotDraft(admin, draft({ operationId: "123456789012" }));
    reply = (service, body) => (service === "ConsultarSituacaoTransportador" ? { json: carrierOk } : { json: { CodigoIdentificacaoOperacao: body.IdOperacaoTransporte, CodigoVerificador: "4321", Protocolo: "P", Codigo: "110", Mensagem: "ok" } });
    await declareCiot(admin, d.id);
    reply = () => ({ text: "", status: 504 });
    await expect(cancelCiot(admin, d.id, "Viagem desmarcada pelo cliente")).rejects.toThrow(/Tente de novo/);
    expect((await getCiot(admin, d.id)).pendingEvent).toMatchObject({ kind: "cancel", tries: 1 });
    await expect(closeCiot(admin, d.id, { weightGrams: 1000 })).rejects.toThrow(/pedido anterior sem resposta/);
    reply = (service, body) => {
      expect(service).toBe("CancelamentoOperacaoTransporte");
      expect(body).toEqual({ CodigoIdentificacaoOperacao: "1234567890124321", MotivoCancelamento: "Viagem desmarcada pelo cliente" });
      return { status: 400, json: { Codigo: "222", Mensagem: "Rejeição: Operação de Transporte já está cancelada." } };
    };
    const c = await cancelCiot(admin, d.id, "Viagem desmarcada pelo cliente");
    expect(c.status).toBe("cancelled");
    expect(c.pendingEvent).toBeNull();
  });

  it("encerramento da lotação envia o peso total; recusa da ANTT mantém declarado", async () => {
    const d = await createCiotDraft(admin, draft({ operationId: "123456789012" }));
    reply = (service, body) => (service === "ConsultarSituacaoTransportador" ? { json: carrierOk } : { json: { CodigoIdentificacaoOperacao: body.IdOperacaoTransporte, CodigoVerificador: "4321", Protocolo: "P", Codigo: "110", Mensagem: "ok" } });
    await declareCiot(admin, d.id);
    clock = new Date("2026-12-18T20:00:00Z");
    reply = () => ({ status: 400, json: { Codigo: "263", Mensagem: "Rejeição: Não é possível encerrar uma operação de transporte antes da data de início cadastrada." } });
    await expect(closeCiot(admin, d.id, { weightGrams: 11_000_000 })).rejects.toThrow(/263/);
    expect((await getCiot(admin, d.id)).status).toBe("declared");
    reply = (_s, body) => {
      expect(body).toEqual({ CodigoIdentificacaoOperacao: "1234567890124321", DadosCarga: { PesoTotalCarga: "11000.00" } });
      return { json: { CodigoIdentificacaoOperacao: "1234567890124321", DataEncerramento: "2026-12-18T17:00:00.000Z", Protocolo: "PE", Codigo: "110", Mensagem: "ok" } };
    };
    const c = await closeCiot(admin, d.id, { weightGrams: 11_000_000 });
    expect(c.status).toBe("closed");
    expect(c.closedAt).toBe("2026-12-18T17:00:00.000Z");
  });

  it("revisão: 5xx com JSON e resposta sem código → sem resposta (nunca recusado); consulta recusada por outro motivo continua sem resposta", async () => {
    const d = await createCiotDraft(admin, draft({ operationId: "123456789012" }));
    reply = (service) => (service === "ConsultarSituacaoTransportador" ? { json: carrierOk } : { status: 504, json: { message: "Gateway Timeout" } });
    expect((await declareCiot(admin, d.id)).status).toBe("unknown");
    reply = () => ({ status: 400, json: { Codigo: "998", Mensagem: "Certificado sem permissão para consulta" } });
    const still = await consultCiot(admin, d.id);
    expect(still.status).toBe("unknown");
    expect(still.statusMessage).toContain("Consulta recusada pela ANTT (998)");
    await expect(discardCiotDraft(admin, d.id)).rejects.toThrow(/consulte/);
    const logs = await listAll(store, "audit_logs", { filters: [["eq", "entityId", d.id]] });
    expect(logs.some((l) => String(l.summary).includes("consulta na ANTT sem conclusão"))).toBe(true);
    reply = () => ({ json: { Mensagem: "ok" } });
    await expect(consultCiot(admin, d.id)).rejects.toThrow(/sem código de retorno/);
  });

  it("revisão: TAC-agregado declarado às 22h de Brasília começa no dia de Brasília (B116/B123 sem erro de um dia)", async () => {
    clock = new Date("2026-12-16T01:30:00Z"); // 15/12 22:30 em Brasília
    const d = await createCiotDraft(admin, draft({ operationId: "123456789012", type: 3, recipientDoc: null, tripStart: null, tripEnd: "2026-12-30", routes: [], cargo: null }));
    reply = (service, body) => (service === "ConsultarSituacaoTransportador" ? { json: carrierOk } : { json: { CodigoIdentificacaoOperacao: body.IdOperacaoTransporte, CodigoVerificador: "4321", Protocolo: "P", Codigo: "110", Mensagem: "ok" } });
    const ok = await declareCiot(admin, d.id);
    expect(ok.status).toBe("declared");
    reply = (_s, body) => {
      expect(body.DataFimViagem).toBe("2026-12-25");
      return { json: { Codigo: "110", Mensagem: "ok", Protocolo: "R1" } };
    };
    // início 15/12 (Brasília): fim em 25/12 = 10 dias, aceito
    const r = await rectifyCiot(admin, d.id, { tripEnd: "2026-12-25", routes: [{ origin: { cityCode: "3550308" }, destination: { cityCode: "3304557" } }] });
    expect(r.tripEnd).toBe("2026-12-25");
    expect(r.rectifications).toHaveLength(1);
  });
});
