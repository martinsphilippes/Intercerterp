import type { Doc, Store } from "@/lib/db/types";
import type { Ctx } from "@/lib/core/ctx";
import { assert } from "@/lib/core/errors";
import { onlyDigits } from "@/lib/core/text";
import { toLocalDate, today } from "@/lib/dates";
import type { NfseCalcInput } from "./calc";
import { checkReformCodes, computeItemReform, ibsCbsKind, isReformActive, withDatedRate, type ItemReform } from "./reform";
import { TEST_RATES_2026 } from "./reform-codes";
import { RATES_START, reformRateFor } from "./reform-rates";

/**
 * Reforma tributária na nota de serviço (regras-assumidas §88). Só com o recurso ligado e a adesão vigente — a mesma
 * chave da NF-e. A data que vale é a COMPETÊNCIA (regras E0850/E0855 do sistema nacional).
 *
 *  - Padrão nacional: a nota leva só a classificação (CST, cClassTrib, NBS e indicador da operação); a alíquota e o valor
 *    são calculados pelo próprio sistema nacional.
 *  - Padrão municipal: base, alíquotas e valores vão calculados pelo ERP, pela tabela por data.
 *  - Base = serviço − desconto incondicionado − ISS − PIS − COFINS (estes dois só até a competência 12/2026).
 */
export interface NfseReformCodes {
  nbs?: string | null;
  indOp?: string | null;
  ibsCbsCst?: string | null;
  cClassTrib?: string | null;
}

export function normalizeNfseReform(i: NfseReformCodes) {
  const out = { nbs: onlyDigits(i.nbs) || null, indOp: onlyDigits(i.indOp) || null, ibsCbsCst: onlyDigits(i.ibsCbsCst) || null, cClassTrib: onlyDigits(i.cClassTrib) || null };
  assert(!out.nbs || /^\d{9}$/.test(out.nbs), "NBS deve ter 9 dígitos (ex.: 1.1301.10.00).");
  assert(!out.indOp || /^\d{6}$/.test(out.indOp), "Indicador da operação deve ter 6 dígitos (tabela do Anexo VII da NFS-e nacional).");
  checkReformCodes(out.ibsCbsCst, out.cClassTrib);
  return out;
}

/** Códigos gravados na nota: os enviados, ou os que já estavam (bloco oculto porque o recurso está desligado). */
export function nfseReformCodes(sent: NfseReformCodes | null | undefined, before: Record<string, any> | null): Record<string, any> {
  const codes = sent ? normalizeNfseReform(sent) : before ? { nbs: before.nbs ?? null, indOp: before.indOp ?? null, ibsCbsCst: before.ibsCbsCst ?? null, cClassTrib: before.cClassTrib ?? null } : null;
  return codes && Object.values(codes).some(Boolean) ? codes : {};
}

const competenceOf = (doc: Doc) => String(doc.service?.competence ?? doc.competenceDate ?? "").slice(0, 10) || today();

export function nfseReformActive(store: Store, doc: Doc, cfg: Doc | null | undefined): Promise<boolean> {
  return isReformActive(store, doc.companyId, doc.branchId, cfg, competenceOf(doc));
}

/** Competência de 2027 em diante em empresa que aderiu: sem PIS/COFINS, nem retidos. */
export async function pisCofinsEnded(store: Store, companyId: string, branchId: string | null, cfg: Doc | null | undefined, competence: string): Promise<boolean> {
  return competence >= RATES_START && (await isReformActive(store, companyId, branchId, cfg, competence));
}

export const withoutPisCofins = (c: NfseCalcInput): NfseCalcInput => ({ ...c, pisBps: 0, cofinsBps: 0, withhold: { ...(c.withhold ?? {}), pis: false, cofins: false } });

const complete = (s: Record<string, any>) => Boolean(s.nbs && s.ibsCbsCst && s.cClassTrib && (s.indOp || ibsCbsKind(s.ibsCbsCst) === "no_values"));

/**
 * Pendências que seguram a nota de serviço. Em 2026 a falta dos códigos NÃO segura (o sistema nacional ainda aceita): a
 * nota sai como antes. A partir de 2027 (competência ou emissão), segura com a explicação, em vez de levar a rejeição.
 */
export async function nfseReformIssues(store: Store, doc: Doc, cfg: Doc | null | undefined): Promise<string[]> {
  if (doc.model !== "nfse" || !(await nfseReformActive(store, doc, cfg))) return [];
  const s = doc.service ?? {};
  const competence = competenceOf(doc);
  // no envio direto a nota é montada na hora, com a data de hoje; nos demais, vale a data gravada
  const direct = ["nfse_nacional", "sefaz"].includes(doc.provider ?? cfg?.provider);
  const issued = doc.issuedAt && !direct ? toLocalDate(doc.issuedAt) : today();
  const out: string[] = [];
  if (competence >= RATES_START && ((s.pis ?? 0) > 0 || (s.cofins ?? 0) > 0)) out.push("PIS e COFINS deixam de existir para serviços de 2027 em diante: abra a nota e salve de novo para recalcular o valor líquido.");
  if (!complete(s)) {
    if (competence >= RATES_START || issued >= RATES_START) {
      const missing = [!s.nbs && "NBS", !s.ibsCbsCst && "CST do IBS/CBS", !s.cClassTrib && "cClassTrib", !s.indOp && (!s.ibsCbsCst || ibsCbsKind(s.ibsCbsCst) !== "no_values") && "indicador da operação"].filter(Boolean).join(", ");
      out.push(`Reforma tributária: falta ${missing}. Preencha no cadastro do serviço, com o contador, e transmita de novo (ou preencha nesta nota).`);
    }
    return out;
  }
  const kind = ibsCbsKind(s.ibsCbsCst);
  const national = (s.standard ?? cfg?.nfseStandard) === "nacional";
  if (kind === "unsupported") out.push(`O CST ${s.ibsCbsCst} do IBS/CBS exige dados que o ERP ainda não envia na nota de serviço.`);
  else if (kind === "no_values" && ["nfse_nacional", "sefaz"].includes(doc.provider ?? cfg?.provider)) out.push(`O CST ${s.ibsCbsCst} (sem tributação) ainda não é aceito pelo ERP no envio direto da nota de serviço nacional.`);
  else if (!national && /^(011|200|210)$/.test(s.ibsCbsCst)) out.push(`O CST ${s.ibsCbsCst} (alíquota reduzida) ainda não é calculado pelo ERP na nota de serviço do padrão municipal.`);
  return out;
}

/** Códigos que faltam na nota, buscados no cadastro do serviço (CST e cClassTrib sempre juntos). */
export async function fillNfseCodes(ctx: Ctx, doc: Doc, cfg: Doc | null | undefined): Promise<Doc> {
  const s = doc.service ?? {};
  if (doc.model !== "nfse" || !s.productId || complete(s) || !(await nfseReformActive(ctx.store, doc, cfg))) return doc;
  const p = await ctx.store.get("products", s.productId);
  if (!p || p.companyId !== doc.companyId) return doc;
  const pair = !s.ibsCbsCst && !s.cClassTrib ? { ibsCbsCst: p.ibsCbsCst ?? null, cClassTrib: p.cClassTrib ?? null } : {};
  const next = { ...s, nbs: s.nbs || p.nbsCode || null, indOp: s.indOp || p.serviceIndOp || null, ...pair };
  if (!complete(next)) return doc;
  return ctx.store.update("fiscal_documents", doc.id, { service: next });
}

/** Grava na nota o IBS/CBS da competência (ou tira, quando a adesão não vale). Sem os códigos, a nota sai como antes. */
export async function applyNfseReform(ctx: Ctx, doc: Doc, active: boolean): Promise<Doc> {
  const s = doc.service ?? {};
  let next: ItemReform | null = null;
  if (active && complete(s)) {
    const rate = await reformRateFor(ctx.store, competenceOf(doc));
    const total = Math.max(0, (s.amount ?? 0) - (s.unconditionalDiscount ?? 0) - (s.iss ?? 0));
    next = computeItemReform({ total, ...(rate ? {} : { pis: s.pis ?? 0, cofins: s.cofins ?? 0 }) }, withDatedRate({ cst: s.ibsCbsCst, cClassTrib: s.cClassTrib, ibsRateBps: TEST_RATES_2026.ibsRateBps, cbsRateBps: TEST_RATES_2026.cbsRateBps, isRateBps: 0, redBps: 0 }, rate));
  }
  if (!next && !s.ibsCbs) return doc;
  if (next && JSON.stringify(next) === JSON.stringify(s.ibsCbs)) return doc;
  const { ibsCbs: _old, ...rest } = s;
  return ctx.store.update("fiscal_documents", doc.id, { service: next ? { ...rest, ibsCbs: next } : rest });
}

const money = (c: number) => Number((c / 100).toFixed(2));

/** Campos da Focus NFe no padrão nacional (/v2/nfsen): só a classificação. */
export function nfseReformNacional(s: Record<string, any>, takerDoc: string): Record<string, any> {
  return {
    codigo_nbs: s.nbs,
    finalidade_emissao: 0,
    consumidor_final: takerDoc.length === 11 ? 1 : 0,
    ...(s.indOp && s.ibsCbs.kind !== "no_values" ? { codigo_indicador_operacao: s.indOp } : {}),
    indicador_destinatario: 0,
    ibs_cbs_situacao_tributaria: s.ibsCbs.cst,
    ibs_cbs_classificacao_tributaria: s.ibsCbs.cClassTrib,
  };
}

/** Campos da Focus NFe no padrão municipal (/v2/nfse, dentro de `servico`): com base, alíquotas e valores. */
export function nfseReformMunicipal(s: Record<string, any>): Record<string, any> {
  const r = s.ibsCbs as ItemReform;
  return {
    codigo_nbs: s.nbs,
    ...(s.indOp && r.kind !== "no_values" ? { codigo_indicador_operacao: s.indOp } : {}),
    ibs_cbs_situacao_tributaria: r.cst,
    ibs_cbs_classificacao_tributaria: r.cClassTrib,
    ...(r.kind === "values"
      ? { ibs_cbs_base_calculo: money(r.base), ibs_uf_aliquota: r.ibsUfRateBps / 100, ibs_mun_aliquota: r.ibsMunRateBps / 100, cbs_aliquota: r.cbsRateBps / 100, ibs_uf_valor: money(r.ibsUf), ibs_mun_valor: money(r.ibsMun), cbs_valor: money(r.cbs) }
      : {}),
  };
}

// ───────────────────────────── aviso à empresa

export interface NfseReadiness {
  ready: boolean;
  missing: string[];
  servicesTotal: number;
  servicesMissing: number;
}

/** O que falta para a filial emitir nota de serviço com IBS/CBS a partir de 01/01/2027. Só leitura. */
export async function nfseReadiness(store: Store, companyId: string, cfg: Doc | null, featureOn: boolean, services: Doc[]): Promise<NfseReadiness> {
  const missing: string[] = [];
  if (!featureOn) missing.push("ligar o recurso “Reforma tributária” (Administração › Parâmetros › Recursos)");
  if (!cfg?.reformAdherence || !cfg.reformAdherenceFrom || String(cfg.reformAdherenceFrom) > RATES_START) missing.push("marcar a adesão com início até 01/01/2027 (Fiscal › Configurações › Tributação padrão)");
  const active = services.filter((p) => p.companyId === companyId && p.active !== false);
  const bad = active.filter((p) => !complete({ nbs: p.nbsCode, indOp: p.serviceIndOp, ibsCbsCst: p.ibsCbsCst, cClassTrib: p.cClassTrib })).length;
  if (bad) missing.push(`classificar ${bad} de ${active.length} serviço(s) cadastrados, com o contador`);
  return { ready: !missing.length, missing, servicesTotal: active.length, servicesMissing: bad };
}
