import { notFound } from "next/navigation";
import { getStore, listAll } from "@/lib/db";
import { ensureBootstrap } from "@/lib/server/bootstrap";
import { openDocLink } from "@/domain/fiscal-doc-links";
import { Danfce, Danfe, printStamp } from "@/app/(app)/fiscal/_components/print-docs";

export const metadata = { title: "Nota fiscal", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/**
 * Link enviado ao cliente (13.09): DANFE/DANFCE da nota autorizada, somente leitura, com download do XML.
 * Token aleatório de 128 bits; vale 30 dias e pode ser revogado pela loja.
 */
export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  await ensureBootstrap();
  const { token } = await params;
  const store = getStore();
  const found = await openDocLink(store, token, { count: true, what: "view" });
  if (!found || !found.company) notFound();
  const { doc, company, branch } = found;
  let body: React.ReactNode;
  if (doc.model === "nfce") {
    const sale = doc.originType === "sale" && doc.originId ? await store.get("sales", doc.originId) : null;
    const payments = sale ? await listAll(store, "sale_payments", { filters: [["eq", "saleId", sale.id]] }) : [];
    const operator = doc.operatorId ? await store.get("users", doc.operatorId) : null;
    const terminal = doc.terminalId ? await store.get("terminals", doc.terminalId) : null;
    body = await Danfce({ doc, company, branch, sale, payments, operator, terminal });
  } else body = <Danfe doc={doc} company={company} branch={branch} />;
  const stamp = printStamp(doc);
  return (
    <main className="flex min-h-screen flex-col items-center gap-4 bg-slate-100 p-3 sm:p-6">
      <style>{doc.model === "nfce" ? "@page { size: 80mm auto; margin: 2mm; }" : "@page { size: A4; margin: 6mm; }"}</style>
      <div className="no-print flex w-full max-w-3xl flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm print:hidden">
        <span className="text-slate-700">
          {company.tradeName || company.name} · {doc.model === "nfce" ? "NFC-e" : "NF-e"} nº {doc.number ?? "—"}
          {stamp ? ` · ${stamp}` : ""}
        </span>
        <span className="flex gap-2">
          {doc.xmlFileId && (
            <a className="rounded-md border border-slate-300 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50" href={`/nota/${token}/xml`}>
              Baixar XML
            </a>
          )}
        </span>
      </div>
      <div className="overflow-x-auto rounded-lg bg-white p-2 print:p-0">{body}</div>
      <p className="no-print max-w-3xl text-center text-xs text-slate-500 print:hidden">Use “Imprimir” do navegador para imprimir ou salvar em PDF. Link enviado pela loja; vale por tempo limitado.</p>
    </main>
  );
}
