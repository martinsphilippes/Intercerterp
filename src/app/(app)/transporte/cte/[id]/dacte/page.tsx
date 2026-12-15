import QRCode from "qrcode";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/server/session";
import { formatMoney } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { ICMS_CST_LABEL, getCte } from "@/domain/transport/cte";
import { PrintButton } from "../../../mdfe/[id]/damdfe/print-button";

export const metadata = { title: "DACTE" };
export const dynamic = "force-dynamic";

const fmtKey = (k: string) => k.replace(/(\d{4})/g, "$1 ").trim();
const fmtDoc = (d: string) => (d.length === 14 ? d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, "$1.$2.$3/$4-$5") : d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4"));

function PartyBox({ title, p }: { title: string; p: any }) {
  return (
    <div className="border p-2">
      <div className="text-xs font-semibold">{title}</div>
      <div>{p?.name}</div>
      <div className="text-xs">CNPJ/CPF {p?.doc ? fmtDoc(p.doc) : "-"} · IE {p?.ie ?? "-"}</div>
      <div className="text-xs">{p?.address?.street}, {p?.address?.number} — {p?.address?.district}</div>
      <div className="text-xs">{p?.address?.cityName}/{p?.address?.uf} · CEP {p?.address?.zip ?? "-"}</div>
    </div>
  );
}

/** DACTE (modal rodoviário) — documento auxiliar do CT-e, com QR Code da consulta do autorizador da UF. */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = await requireSession("fiscal");
  let data;
  try {
    data = await getCte(s.ctx, id);
  } catch {
    notFound();
  }
  const { doc } = data;
  if (!doc.accessKey || !["authorized", "cancelled"].includes(doc.status)) notFound();
  const branch = await s.ctx.store.get("branches", doc.branchId);
  const company = await s.ctx.store.get("companies", doc.companyId);
  const qr = doc.qrCode ? await QRCode.toString(doc.qrCode, { type: "svg", margin: 0, width: 140 }) : null;
  const weight = (doc.measures ?? []).find((m: any) => m.unit === "01");
  const volumes = (doc.measures ?? []).find((m: any) => m.unit === "03");
  return (
    <div className="mx-auto max-w-3xl bg-white p-6 text-sm text-black">
      <div className="no-print mb-4"><PrintButton /></div>
      {doc.isSimulated && <div className="mb-3 border-2 border-black p-2 text-center font-bold">SIMULAÇÃO — SEM VALOR FISCAL</div>}
      {doc.environment === "homologacao" && !doc.isSimulated && <div className="mb-3 border-2 border-black p-2 text-center font-bold">AMBIENTE DE HOMOLOGAÇÃO — SEM VALOR FISCAL</div>}
      {doc.status === "cancelled" && <div className="mb-3 border-2 border-black p-2 text-center font-bold">CT-e CANCELADO</div>}
      <div className="flex items-start justify-between gap-4 border-b pb-3">
        <div>
          <div className="text-lg font-bold">DACTE — Documento Auxiliar do Conhecimento de Transporte Eletrônico</div>
          <div>{company?.name}</div>
          <div>CNPJ {fmtDoc(branch?.cnpj ?? company?.cnpj ?? "")} · IE {branch?.ie ?? company?.ie} · RNTRC {doc.rntrc}</div>
          <div>{branch?.address?.street}, {branch?.address?.number} — {branch?.address?.cityName}/{branch?.address?.uf}</div>
        </div>
        {qr && <div className="shrink-0" dangerouslySetInnerHTML={{ __html: qr }} />}
      </div>
      <div className="grid grid-cols-4 gap-2 border-b py-3">
        <div><div className="text-xs">Modelo</div>57</div>
        <div><div className="text-xs">Série</div>{doc.series}</div>
        <div><div className="text-xs">Número</div>{doc.number}</div>
        <div><div className="text-xs">Emissão</div>{formatDateTime(doc.issuedAt)}</div>
        <div><div className="text-xs">Modal</div>Rodoviário</div>
        <div><div className="text-xs">Tipo</div>Normal</div>
        <div className="col-span-2"><div className="text-xs">Protocolo de autorização</div>{doc.protocol} · {formatDateTime(doc.authorizedAt)}</div>
        <div className="col-span-2"><div className="text-xs">CFOP — natureza da operação</div>{doc.cfop} — {doc.natOp}</div>
        <div><div className="text-xs">Início da prestação</div>{doc.start?.cityName}/{doc.start?.uf}</div>
        <div><div className="text-xs">Término da prestação</div>{doc.end?.cityName}/{doc.end?.uf}</div>
      </div>
      <div className="border-b py-3">
        <div className="text-xs">Chave de acesso</div>
        <div className="font-mono text-base">{fmtKey(doc.accessKey)}</div>
        <div className="text-xs">Consulte no portal do CT-e (cte.fazenda.gov.br) ou pelo QR Code.</div>
      </div>
      <div className="grid grid-cols-2 gap-2 border-b py-3">
        <PartyBox title="Remetente" p={doc.sender} />
        <PartyBox title="Destinatário" p={doc.recipient} />
        <div className="col-span-2 text-xs">Tomador do serviço: <strong>{doc.taker === "0" ? "Remetente" : "Destinatário"}</strong> — {doc.takerName}</div>
      </div>
      <div className="grid grid-cols-4 gap-2 border-b py-3">
        <div className="col-span-2"><div className="text-xs">Produto predominante</div>{doc.product}</div>
        <div><div className="text-xs">Valor da carga</div>{formatMoney(doc.cargoValue)}</div>
        <div><div className="text-xs">Peso bruto (kg)</div>{weight ? (weight.qty / 1000).toLocaleString("pt-BR") : "-"}{volumes ? ` · ${volumes.qty / 1000} vol.` : ""}</div>
      </div>
      <div className="grid grid-cols-2 gap-4 border-b py-3">
        <div>
          <div className="font-semibold">Componentes do frete</div>
          {(doc.components ?? []).map((c: any) => <div key={c.name} className="flex justify-between"><span>{c.name}</span><span>{formatMoney(c.value)}</span></div>)}
          <div className="mt-1 flex justify-between font-semibold"><span>Total da prestação</span><span>{formatMoney(doc.serviceTotal)}</span></div>
          <div className="flex justify-between"><span>Valor a receber</span><span>{formatMoney(doc.receivable)}</span></div>
        </div>
        <div>
          <div className="font-semibold">Impostos</div>
          <div>ICMS: {ICMS_CST_LABEL[doc.icms?.cst] ?? doc.icms?.cst}</div>
          {doc.icms?.base != null && <div>Base {formatMoney(doc.icms.base)} · {((doc.icms.rateBps ?? 0) / 100).toLocaleString("pt-BR")}% · ICMS {formatMoney(doc.icms.value)}</div>}
          {doc.ibsCbs && <div>IBS {formatMoney((doc.ibsCbs.ibsUf ?? 0) + (doc.ibsCbs.ibsMun ?? 0))} · CBS {formatMoney(doc.ibsCbs.cbs ?? 0)} (base {formatMoney(doc.ibsCbs.base)})</div>}
          {doc.dueDate && <div className="mt-1">Vencimento do frete: {formatDate(doc.dueDate)}</div>}
        </div>
      </div>
      <div className="border-b py-3">
        <div className="font-semibold">Documentos originários (NF-e)</div>
        {(doc.nfeKeys ?? []).map((k: string) => <div key={k} className="font-mono text-xs">{fmtKey(k)}</div>)}
      </div>
      {doc.observations && <div className="py-3"><div className="font-semibold">Observações</div>{doc.observations}</div>}
    </div>
  );
}
