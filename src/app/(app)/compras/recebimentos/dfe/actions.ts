"use server";

import { runAction, fstr, fopt, fbool } from "@/lib/server/action";
import { requireFeature } from "@/lib/server/features";
import { requireAction } from "@/lib/core/ctx";
import { BusinessError } from "@/lib/core/errors";
import { dfePath, manifestDfe, syncDfe, MANIFEST_LABEL, type ManifestKind } from "@/domain/fiscal/dfe";
import { acknowledgeAndDownload, downloadDfeXml, MANIFEST_EXTERNAL, readDfeXml, saveDfeSettings } from "@/domain/fiscal/dfe-sefaz";
import { fetchXmlByKey, importNfeXml } from "@/domain/receipts";

const PATHS = ["/compras/recebimentos/dfe", "/compras/recebimentos"];

/** 03.03 — consulta sob demanda (botão): direto na SEFAZ (padrão) ou no provedor. */
export async function syncDfeAction(_fd: FormData) {
  return runAction({ entitlement: "compras.recebimento", action: "syncDfeAction", module: "purchases", requireBranch: true, revalidate: PATHS }, async (s) => {
    await requireFeature(s, "consultaDfe");
    const r = await syncDfe(s.ctx);
    const base = r.novas + r.atualizadas === 0 ? "Nenhuma nota nova." : `${r.novas} nota(s) nova(s) e ${r.atualizadas} atualizada(s).`;
    return { ok: true as const, message: r.message ? `${base} ${r.message}` : base };
  });
}

/** 03.04 — manifestação do destinatário. */
export async function manifestDfeAction(fd: FormData) {
  return runAction({ entitlement: "compras.recebimento", action: "manifestDfeAction", module: "purchases", requireBranch: true, revalidate: PATHS }, async (s) => {
    await requireFeature(s, "consultaDfe");
    const kind = fstr(fd, "kind") as ManifestKind;
    const d = (await manifestDfe(s.ctx, fstr(fd, "id"), kind, fopt(fd, "justification"))) as { already?: boolean; manifest?: string };
    if (d.already && d.manifest === MANIFEST_EXTERNAL) return { ok: true as const, message: "A SEFAZ informou que esta nota já tem manifestação conclusiva feita fora do sistema. A ciência não foi registrada; o XML já pode ser baixado." };
    if (d.already && d.manifest && d.manifest !== kind) return { ok: true as const, message: `A SEFAZ já tinha esse evento. A manifestação atual da nota continua “${MANIFEST_LABEL[d.manifest as ManifestKind] ?? d.manifest}”.` };
    return { ok: true as const, message: d.already ? `“${MANIFEST_LABEL[kind] ?? kind}” já estava registrada: nada foi enviado de novo.` : "Manifestação registrada na SEFAZ." };
  });
}

/** “Dar ciência e baixar o XML” (direto na SEFAZ): a ciência é um evento fiscal; o XML completo só vem depois dela. */
export async function ackAndDownloadAction(id: string, _fd?: FormData) {
  return runAction({ entitlement: "compras.recebimento", action: "ackAndDownloadAction", module: "purchases", requireBranch: true, revalidate: PATHS }, async (s) => {
    await requireFeature(s, "consultaDfe");
    const r = await acknowledgeAndDownload(s.ctx, id);
    return { ok: true as const, message: r.message };
  });
}

/** “Baixar o XML” de uma nota já manifestada (quando a SEFAZ ainda não tinha liberado na hora da ciência). */
export async function downloadDfeXmlAction(id: string, _fd?: FormData) {
  return runAction({ entitlement: "compras.recebimento", action: "downloadDfeXmlAction", module: "purchases", requireBranch: true, revalidate: PATHS }, async (s) => {
    await requireFeature(s, "consultaDfe");
    const r = await downloadDfeXml(s.ctx, id);
    if (!r.ok) return { ok: false as const, error: r.message };
    return { ok: true as const, message: "XML completo baixado: já pode “Abrir recebimento”." };
  });
}

/** Caminho (direto ou Focus), ambiente da consulta e busca automática diária (começa desligada). */
export async function saveDfeSettingsAction(fd: FormData) {
  return runAction({ entitlement: "compras.recebimento", action: "saveDfeSettingsAction", module: "purchases", requireBranch: true, revalidate: PATHS }, async (s) => {
    await requireFeature(s, "consultaDfe");
    const env = fopt(fd, "environment");
    await saveDfeSettings(s.ctx, { path: fstr(fd, "path") === "focus" ? "focus" : "auto", environment: env === "producao" || env === "homologacao" ? env : null, daily: fbool(fd, "daily") });
    return { ok: true as const, message: "Configuração das notas recebidas salva." };
  });
}

/** Abre o recebimento com o XML completo: o já baixado da SEFAZ ou, no caminho Focus, o buscado pela chave. */
export async function importDfeAction(id: string, _fd?: FormData) {
  return runAction({ entitlement: "compras.recebimento", action: "importDfeAction", module: "purchases", requireBranch: true, revalidate: PATHS }, async (s) => {
    await requireFeature(s, "consultaDfe");
    requireAction(s.ctx, "fiscal.dfe");
    const d = await s.ctx.store.get("dfe_documents", id);
    if (!d || d.companyId !== s.ctx.companyId || d.branchId !== s.ctx.branchId) return { ok: false as const, error: "Nota recebida não encontrada nesta filial." };
    let xml = await readDfeXml(s.ctx, d);
    if (!xml) {
      const p = await dfePath(s.ctx);
      if (p.path !== "focus") return { ok: false as const, error: "O XML completo desta nota ainda não foi baixado. Use antes “Dar ciência e baixar o XML” — a SEFAZ só libera o XML completo depois da manifestação." };
      const x = await fetchXmlByKey(s.ctx, d.accessKey);
      if (!x.ok) return { ok: false as const, error: `${x.message} Dica: registre a “Ciência da operação” antes — o XML completo só fica disponível depois dela.` };
      xml = x.xml;
    }
    try {
      const r = await importNfeXml(s.ctx, { xml, fileName: `NFe${d.accessKey}.xml` });
      await s.ctx.store.update("dfe_documents", d.id, { receiptId: r.id });
      return { ok: true as const, message: `Recebimento nº ${r.number} aberto para conferência.`, redirect: `/compras/recebimentos/${r.id}` };
    } catch (e) {
      if (e instanceof BusinessError && e.code === "duplicate" && (e.details as any)?.id) {
        await s.ctx.store.update("dfe_documents", d.id, { receiptId: (e.details as any).id });
        return { ok: true as const, message: `${e.message} Abrindo o recebimento existente (nada foi duplicado).`, redirect: `/compras/recebimentos/${(e.details as any).id}` };
      }
      throw e;
    }
  });
}
