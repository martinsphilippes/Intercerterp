import { listAll } from "@/lib/db";
import { detId } from "@/lib/db/ids";
import type { Doc } from "@/lib/db/types";
import { BusinessError, assert } from "@/lib/core/errors";
import { requireAction, requireBranch, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { onlyDigits } from "@/lib/core/text";
import { nowIso } from "@/lib/dates";
import { toCents } from "@/lib/money";
import { nfeKeyIsValid } from "../nfe-xml";

/**
 * Notas emitidas contra a empresa (03.03 — consulta DF-e) e manifestação do destinatário (03.04), dentro do
 * recebimento (05.06). Aditivo, atrás do recurso `consultaDfe` (desligado por padrão).
 *
 * - Consulta SÓ quando o usuário pede (botão); a busca automática diária é opcional e começa desligada.
 * - Caminho padrão (etapa 8, item 3): DIRETO na SEFAZ, com o certificado A1 do cofre fiscal da loja e sem provedor
 *   (`dfe-sefaz.ts`). O caminho pela Focus NFe continua existindo: vale quando a filial não tem certificado no cofre,
 *   ou quando a loja escolhe a Focus na tela. A credencial da Focus é a da configuração fiscal da filial — o token
 *   nunca é lido de outro lugar, nunca vai para log nem para a tela.
 * - Aqui fica o resumo (chave, emitente, valor, data, situação, manifestação). O XML completo (dados pessoais) nunca
 *   vai para log nem para a auditoria: no caminho direto fica só no armazenamento de arquivos da empresa, como o XML
 *   importado no recebimento.
 * - Depende de certificado/credencial real: fica EXT até o teste final.
 */

export const MANIFEST_KINDS = ["ciencia", "confirmacao", "desconhecimento", "nao_realizada"] as const;
export type ManifestKind = (typeof MANIFEST_KINDS)[number];
export const MANIFEST_LABEL: Record<ManifestKind, string> = {
  ciencia: "Ciência da operação",
  confirmacao: "Confirmação da operação",
  desconhecimento: "Desconhecimento da operação",
  nao_realizada: "Operação não realizada",
};
export const SITUATION_LABEL: Record<string, string> = { autorizada: "Autorizada", cancelada: "Cancelada", denegada: "Denegada" };

type Access = { ok: true; base: string; auth: string; cnpj: string } | { ok: false; message: string };

/** Credencial da Focus NFe da filial ativa (mesma regra da busca de XML pela chave). */
export async function dfeAccess(ctx: Ctx): Promise<Access> {
  const branchId = requireBranch(ctx);
  const cfg = await ctx.store.get("fiscal_configs", detId("fiscalcfg", `${ctx.companyId}|${branchId}`));
  if (!cfg || cfg.provider !== "focusnfe") return { ok: false, message: "A consulta de notas recebidas usa a integração Focus NFe da filial, que não está configurada. Até lá, importe o XML recebido do fornecedor." };
  const { fiscalTokenRefProblem } = await import("../integrations");
  const { focusTokenRefFor } = await import("./providers");
  const ref = focusTokenRefFor(cfg, cfg.environment === "producao" ? "producao" : "homologacao") ?? "";
  if (cfg.tokenRef === "" || !ref || fiscalTokenRefProblem(ref)) return { ok: false, message: "Integração Focus NFe sem vínculo de credencial válido. Revise em Fiscal › Configurações." };
  const token = process.env[ref];
  if (!token) return { ok: false, message: "Integração Focus NFe sem credencial no servidor. Revise em Fiscal › Configurações." };
  const branch = await ctx.store.get("branches", branchId);
  const company = await ctx.store.getOrThrow("companies", ctx.companyId);
  const cnpj = onlyDigits(branch?.cnpj ?? company.cnpj ?? "");
  if (cnpj.length !== 14) return { ok: false, message: "CNPJ da filial não cadastrado." };
  const base = (process.env.FOCUSNFE_BASE_URL || (cfg.environment === "producao" ? "https://api.focusnfe.com.br" : "https://homologacao.focusnfe.com.br")).replace(/\/$/, "");
  return { ok: true, base, auth: "Basic " + Buffer.from(`${token}:`).toString("base64"), cnpj };
}

export type DfePath = { path: "sefaz" } | { path: "focus" } | { path: null; message: string };

/**
 * Caminho em uso na filial ativa. Padrão: direto na SEFAZ sempre que há certificado A1 no cofre. Focus NFe: quando a
 * loja escolheu a Focus na tela, ou quando não há certificado e a Focus está configurada.
 */
export async function dfePath(ctx: Ctx): Promise<DfePath> {
  const branchId = requireBranch(ctx);
  const { dfeDirect, dfeSettings } = await import("./dfe-sefaz");
  const [settings, direct, focus] = await Promise.all([dfeSettings(ctx.store, ctx.companyId, branchId), dfeDirect(ctx.store, ctx.companyId, branchId), dfeAccess(ctx)]);
  if (settings.path === "focus" && focus.ok) return { path: "focus" };
  if (direct.ok) return { path: "sefaz" };
  if (focus.ok) return { path: "focus" };
  // com certificado no cofre, o que falta é do caminho direto (CNPJ ou UF); sem certificado, orienta os dois caminhos
  if (direct.hasCertificate) return { path: null, message: direct.message };
  return { path: null, message: "A consulta de notas recebidas é feita direto na SEFAZ com o certificado A1 da loja, que ainda não está no cofre fiscal (Fiscal › Configurações › Certificado digital). Também funciona pela integração Focus NFe da filial, que não está configurada. Até lá, importe o XML recebido do fornecedor." };
}

const dfeId = (companyId: string, key: string) => detId("dfe", companyId, key);

export async function listDfe(ctx: Ctx): Promise<Doc[]> {
  const branchId = requireBranch(ctx);
  const rows = await listAll(ctx.store, "dfe_documents", { filters: [["eq", "companyId", ctx.companyId], ["eq", "branchId", branchId]] });
  return rows.sort((a, b) => String(b.issuedAt ?? "").localeCompare(String(a.issuedAt ?? "")));
}

/** Busca no provedor as notas novas desde a última versão guardada (paginado, no máximo 10 páginas por clique). */
export async function syncDfe(ctx: Ctx): Promise<{ novas: number; atualizadas: number; message?: string }> {
  requireAction(ctx, "fiscal.dfe");
  const branchId = requireBranch(ctx);
  const p = await dfePath(ctx);
  if (p.path === "sefaz") {
    const r = await (await import("./dfe-sefaz")).syncDfeSefaz(ctx);
    return { novas: r.novas, atualizadas: r.atualizadas, ...(r.message ? { message: r.message } : {}) };
  }
  if (p.path === null) throw new BusinessError(p.message, "not_configured");
  const acc = await dfeAccess(ctx);
  if (!acc.ok) throw new BusinessError(acc.message, "not_configured");
  const known = await listDfe(ctx);
  let version = known.reduce((m, d) => Math.max(m, Number(d.version ?? 0)), 0);
  let novas = 0;
  let atualizadas = 0;
  for (let page = 0; page < 10; page++) {
    let res: Response;
    try {
      res = await fetch(`${acc.base}/v2/nfes_recebidas?cnpj=${acc.cnpj}&versao=${version}`, { headers: { Authorization: acc.auth }, signal: AbortSignal.timeout(30000) });
    } catch (e: any) {
      throw new BusinessError(`Falha ao consultar o provedor (${e?.name === "TimeoutError" ? "tempo esgotado" : "sem conexão"}). Tente de novo.`, "provider_error");
    }
    if (res.status === 401 || res.status === 403) throw new BusinessError(`Credencial recusada pelo provedor (HTTP ${res.status}).`, "provider_error");
    if (!res.ok) throw new BusinessError(`O provedor respondeu HTTP ${res.status}. Tente de novo mais tarde.`, "provider_error");
    const list = (await res.json().catch(() => [])) as any[];
    if (!Array.isArray(list) || list.length === 0) break;
    let maxV = version;
    for (const it of list) {
      // a versão avança mesmo com item inválido (senão a próxima página repetiria o mesmo item para sempre)
      const v = Number(it?.versao ?? 0) || 0;
      if (v > maxV) maxV = v;
      const key = onlyDigits(String(it?.chave_nfe ?? ""));
      if (!nfeKeyIsValid(key)) continue;
      const data = {
        companyId: ctx.companyId,
        branchId,
        accessKey: key,
        emitterDoc: onlyDigits(String(it?.documento_emitente ?? "")).slice(0, 14) || null,
        emitterName: String(it?.nome_emitente ?? "").slice(0, 150) || null,
        issuedAt: it?.data_emissao ? new Date(it.data_emissao).toISOString() : null,
        total: it?.valor_total != null && it.valor_total !== "" ? toCents(it.valor_total) : null,
        situation: String(it?.situacao ?? "").slice(0, 20) || null,
        providerManifest: String(it?.manifestacao_destinatario ?? "").slice(0, 20) || null,
        version: v,
        fetchedAt: nowIso(),
        source: "focus",
      };
      const id = dfeId(ctx.companyId, key);
      const cur = await ctx.store.get("dfe_documents", id);
      if (cur) {
        await ctx.store.update("dfe_documents", id, data);
        atualizadas++;
      } else {
        await ctx.store.create("dfe_documents", { ...data, manifest: null }, id);
        novas++;
      }
    }
    if (maxV <= version) break;
    version = maxV;
  }
  await audit(ctx, { module: "purchases", action: "dfe.query", entityType: "dfe_documents", entityId: branchId, summary: `Consulta de notas recebidas no provedor: ${novas} nova(s), ${atualizadas} atualizada(s)`, branchId });
  return { novas, atualizadas };
}

/** Manifestação do destinatário (03.04). Nunca presumida: só grava quando o provedor confirma o registro do evento. */
export async function manifestDfe(ctx: Ctx, id: string, kind: ManifestKind, justification?: string | null) {
  requireAction(ctx, "fiscal.dfe_manifest");
  const branchId = requireBranch(ctx);
  assert(MANIFEST_KINDS.includes(kind), "Tipo de manifestação inválido.");
  const d = await ctx.store.get("dfe_documents", id);
  assert(d && d.companyId === ctx.companyId && d.branchId === branchId, "Nota recebida não encontrada nesta filial.");
  const just = (justification ?? "").trim();
  if (kind === "nao_realizada") assert(just.length >= 15 && just.length <= 255, "Para 'operação não realizada', escreva a justificativa (15 a 255 caracteres).");
  if (d!.manifest === "confirmacao" || d!.manifest === "desconhecimento" || d!.manifest === "nao_realizada") {
    if (kind === "ciencia") throw new BusinessError("A nota já tem manifestação conclusiva; a ciência não pode ser registrada depois dela.");
  }
  const p = await dfePath(ctx);
  // nota que veio da SEFAZ é manifestada na SEFAZ; nota que veio da Focus, pela Focus (enquanto ela estiver configurada)
  const direct = p.path === "sefaz" && (d!.source !== "focus" || !(await dfeAccess(ctx)).ok);
  if (direct) return (await import("./dfe-sefaz")).manifestDfeSefaz(ctx, id, kind, justification);
  if (p.path === null) throw new BusinessError(p.message, "not_configured");
  const acc = await dfeAccess(ctx);
  if (!acc.ok) throw new BusinessError(acc.message, "not_configured");
  let res: Response;
  try {
    res = await fetch(`${acc.base}/v2/nfes_recebidas/${d!.accessKey}/manifesto`, {
      method: "POST",
      headers: { Authorization: acc.auth, "Content-Type": "application/json" },
      body: JSON.stringify(kind === "nao_realizada" ? { tipo: kind, justificativa: just } : { tipo: kind }),
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    throw new BusinessError("Falha ao falar com o provedor. Nada foi registrado; tente de novo.", "provider_error");
  }
  const json = (await res.json().catch(() => null)) as any;
  const registered = res.ok && (json?.status === "evento_registrado" || ["135", "136"].includes(String(json?.status_sefaz ?? "")));
  const before = { manifest: d!.manifest ?? null };
  if (!registered) {
    const msg = String(json?.mensagem_sefaz ?? json?.mensagem ?? `HTTP ${res.status}`).slice(0, 300);
    await ctx.store.update("dfe_documents", d!.id, { manifestError: msg });
    await audit(ctx, { module: "purchases", action: "dfe.manifest_rejected", entityType: "dfe_document", entityId: d!.id, summary: `Manifestação "${MANIFEST_LABEL[kind]}" recusada: ${msg}`, branchId });
    throw new BusinessError(`O provedor não registrou a manifestação: ${msg}`, "provider_rejected");
  }
  const after = { manifest: kind, manifestAt: nowIso(), manifestBy: ctx.user.id, manifestProtocol: String(json?.protocolo ?? "").slice(0, 60) || null, manifestError: null, manifestJustification: kind === "nao_realizada" ? just : null };
  await ctx.store.update("dfe_documents", d!.id, after);
  await audit(ctx, { module: "purchases", action: "dfe.manifest", entityType: "dfe_document", entityId: d!.id, summary: `Manifestação registrada: ${MANIFEST_LABEL[kind]} (emitente ${d!.emitterName ?? "—"})`, before, after: { manifest: kind }, branchId });
  return ctx.store.getOrThrow("dfe_documents", d!.id);
}
