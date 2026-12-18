"use server";

import { runAction, fstr, fopt } from "@/lib/server/action";
import { requireFeature } from "@/lib/server/features";
import { requireAction } from "@/lib/core/ctx";
import { BusinessError } from "@/lib/core/errors";
import { manifestDfe, syncDfe, type ManifestKind } from "@/domain/fiscal/dfe";
import { fetchXmlByKey, importNfeXml } from "@/domain/receipts";

const PATHS = ["/compras/recebimentos/dfe", "/compras/recebimentos"];

/** 03.03 — consulta sob demanda (botão): busca no provedor as notas emitidas contra a filial. */
export async function syncDfeAction(_fd: FormData) {
  return runAction({ entitlement: "compras.recebimento", action: "syncDfeAction", module: "purchases", requireBranch: true, revalidate: PATHS }, async (s) => {
    await requireFeature(s, "consultaDfe");
    const r = await syncDfe(s.ctx);
    return { ok: true as const, message: r.novas + r.atualizadas === 0 ? "Nenhuma nota nova no provedor." : `${r.novas} nota(s) nova(s) e ${r.atualizadas} atualizada(s).` };
  });
}

/** 03.04 — manifestação do destinatário. */
export async function manifestDfeAction(fd: FormData) {
  return runAction({ entitlement: "compras.recebimento", action: "manifestDfeAction", module: "purchases", requireBranch: true, revalidate: PATHS }, async (s) => {
    await requireFeature(s, "consultaDfe");
    await manifestDfe(s.ctx, fstr(fd, "id"), fstr(fd, "kind") as ManifestKind, fopt(fd, "justification"));
    return { ok: true as const, message: "Manifestação registrada no provedor." };
  });
}

/** Abre o recebimento pelo caminho de hoje (XML pela chave na Focus) e liga a nota recebida a ele. */
export async function importDfeAction(id: string, _fd?: FormData) {
  return runAction({ entitlement: "compras.recebimento", action: "importDfeAction", module: "purchases", requireBranch: true, revalidate: PATHS }, async (s) => {
    await requireFeature(s, "consultaDfe");
    requireAction(s.ctx, "fiscal.dfe");
    const d = await s.ctx.store.get("dfe_documents", id);
    if (!d || d.companyId !== s.ctx.companyId || d.branchId !== s.ctx.branchId) return { ok: false as const, error: "Nota recebida não encontrada nesta filial." };
    const x = await fetchXmlByKey(s.ctx, d.accessKey);
    if (!x.ok) return { ok: false as const, error: `${x.message} Dica: registre a “Ciência da operação” antes — o XML completo só fica disponível depois dela.` };
    try {
      const r = await importNfeXml(s.ctx, { xml: x.xml, fileName: `NFe${d.accessKey}.xml` });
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
