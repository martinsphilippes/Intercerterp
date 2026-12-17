import { getStore } from "@/lib/db";
import { ensureBootstrap } from "@/lib/server/bootstrap";
import { systemCtx } from "@/lib/core/ctx";
import { readFile } from "@/lib/core/files";
import { openDocLink } from "@/domain/fiscal-doc-links";

export const dynamic = "force-dynamic";

/** Download do XML da nota autorizada pelo link do cliente (13.09). Nunca registra o conteúdo nem o token. */
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  await ensureBootstrap();
  const { token } = await params;
  const store = getStore();
  const found = await openDocLink(store, token, { count: true, what: "xml" });
  if (!found?.doc.xmlFileId) return new Response("Não encontrado", { status: 404 });
  try {
    const f = await readFile(systemCtx(store, found.doc.companyId, found.doc.branchId ?? null), found.doc.xmlFileId);
    const name = String(found.doc.accessKey ?? found.doc.ref ?? "nota").replace(/[^0-9A-Za-z_-]/g, "");
    return new Response(new Uint8Array(f.data), { headers: { "content-type": "application/xml; charset=utf-8", "content-disposition": `attachment; filename="${name}.xml"`, "cache-control": "private, no-store", "x-robots-tag": "noindex" } });
  } catch {
    return new Response("Arquivo indisponível", { status: 404 });
  }
}
