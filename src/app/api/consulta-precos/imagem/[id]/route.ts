import { NextResponse, type NextRequest } from "next/server";
import { getFileStorage } from "@/lib/core/files";
import { requireDevice } from "../../_lib";

/** Foto do produto no terminal: só imagens que são foto de um produto da empresa do aparelho. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-zA-Z_-]{8,64}$/.test(id)) return new NextResponse("Não encontrado", { status: 404 });
  const d = await requireDevice(req);
  if (d instanceof Response) return d;
  const meta = await d.store.get("files", id);
  if (!meta || meta.companyId !== d.device.companyId || !/^image\/(png|jpeg|webp)$/.test(String(meta.mime))) return new NextResponse("Não encontrado", { status: 404 });
  const owner = await d.store.list("products", { filters: [["eq", "companyId", d.device.companyId], ["eq", "imageFileId", id]], limit: 1 });
  if (!owner.items.length) return new NextResponse("Não encontrado", { status: 404 });
  const data = await getFileStorage().get(meta.bucket, meta.storageId);
  return new NextResponse(new Uint8Array(data), {
    headers: { "Content-Type": meta.mime, "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" },
  });
}
