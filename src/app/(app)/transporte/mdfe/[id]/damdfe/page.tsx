import QRCode from "qrcode";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/server/session";
import { formatMoney } from "@/lib/money";
import { formatDateTime } from "@/lib/dates";
import { getMdfe } from "@/domain/transport/mdfe";
import { PrintButton } from "./print-button";

export const metadata = { title: "DAMDFE" };
export const dynamic = "force-dynamic";

const fmtKey = (k: string) => k.replace(/(\d{4})/g, "$1 ").trim();

/** DAMDFE — documento auxiliar que acompanha a carga (QR Code da consulta pública da SVRS). */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = await requireSession("fiscal");
  let data;
  try {
    data = await getMdfe(s.ctx, id);
  } catch {
    notFound();
  }
  const { doc } = data;
  if (!doc.accessKey || !["authorized", "closed", "cancelled"].includes(doc.status)) notFound();
  const branch = await s.ctx.store.get("branches", doc.branchId);
  const company = await s.ctx.store.get("companies", doc.companyId);
  const qr = doc.qrCode ? await QRCode.toString(doc.qrCode, { type: "svg", margin: 0, width: 140 }) : null;
  return (
    <div className="mx-auto max-w-3xl bg-white p-6 text-sm text-black">
      <div className="no-print mb-4"><PrintButton /></div>
      {doc.isSimulated && <div className="mb-3 border-2 border-black p-2 text-center font-bold">SIMULAÇÃO — SEM VALOR FISCAL</div>}
      {doc.environment === "homologacao" && !doc.isSimulated && <div className="mb-3 border-2 border-black p-2 text-center font-bold">AMBIENTE DE HOMOLOGAÇÃO — SEM VALOR FISCAL</div>}
      {doc.status === "cancelled" && <div className="mb-3 border-2 border-black p-2 text-center font-bold">MDF-e CANCELADO</div>}
      <div className="flex items-start justify-between gap-4 border-b pb-3">
        <div>
          <div className="text-lg font-bold">DAMDFE — Documento Auxiliar do Manifesto Eletrônico de Documentos Fiscais</div>
          <div>{company?.name}</div>
          <div>CNPJ {branch?.cnpj ?? company?.cnpj} · IE {branch?.ie ?? company?.ie}</div>
          <div>{branch?.address?.street}, {branch?.address?.number} — {branch?.address?.cityName}/{branch?.address?.uf}</div>
        </div>
        {qr && <div className="shrink-0" dangerouslySetInnerHTML={{ __html: qr }} />}
      </div>
      <div className="grid grid-cols-4 gap-2 border-b py-3">
        <div><div className="text-xs">Modelo</div>58</div>
        <div><div className="text-xs">Série</div>{doc.series}</div>
        <div><div className="text-xs">Número</div>{doc.number}</div>
        <div><div className="text-xs">Emissão</div>{formatDateTime(doc.issuedAt)}</div>
        <div><div className="text-xs">UF carregamento</div>{doc.ufStart}</div>
        <div><div className="text-xs">UF descarregamento</div>{doc.ufEnd}</div>
        <div className="col-span-2"><div className="text-xs">Protocolo de autorização</div>{doc.protocol} · {formatDateTime(doc.authorizedAt)}</div>
      </div>
      <div className="border-b py-3">
        <div className="text-xs">Chave de acesso</div>
        <div className="font-mono text-base">{fmtKey(doc.accessKey)}</div>
        <div className="text-xs">Consulte em https://dfe-portal.svrs.rs.gov.br/mdfe/consulta ou pelo QR Code.</div>
      </div>
      <div className="grid grid-cols-4 gap-2 border-b py-3">
        <div><div className="text-xs">Qtd. NF-e</div>{doc.nfeCount}</div>
        <div><div className="text-xs">Peso total (kg)</div>{(doc.weight / 1000).toLocaleString("pt-BR")}</div>
        <div className="col-span-2"><div className="text-xs">Valor total da carga</div>{formatMoney(doc.cargoValue)}</div>
      </div>
      <div className="grid grid-cols-2 gap-4 border-b py-3">
        <div>
          <div className="font-semibold">Veículos</div>
          {[doc.vehicle, ...(doc.trailers ?? [])].map((v: any) => <div key={v.plate}>Placa {v.plate} · UF {v.uf ?? "-"}{v.renavam ? ` · RENAVAM ${v.renavam}` : ""}</div>)}
        </div>
        <div>
          <div className="font-semibold">Condutores</div>
          {doc.drivers.map((d: any) => <div key={d.cpf}>{d.name} · CPF {d.cpf.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4")}</div>)}
        </div>
      </div>
      <div className="border-b py-3">
        <div className="font-semibold">Documentos (municípios de descarregamento)</div>
        {doc.unloading.map((u: any) => (
          <div key={u.cityCode} className="mt-1"><strong>{u.cityName}</strong>{u.nfeKeys.map((k: string) => <div key={k} className="font-mono text-xs">NF-e {fmtKey(k)}</div>)}</div>
        ))}
      </div>
      {doc.additionalInfo && <div className="py-3"><div className="font-semibold">Observações</div>{doc.additionalInfo}</div>}
    </div>
  );
}
