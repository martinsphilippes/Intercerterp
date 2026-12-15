import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Notice } from "@/components/ui/empty";
import { canDo } from "@/lib/permissions";
import { ciotSettings } from "@/domain/transport/ciot";
import { CIOT_CARGO_TYPE_LABEL, CIOT_PAYMENT_LABEL } from "@/domain/transport/ciot-rules";
import { NewCiotForm } from "../forms";

export const metadata = { title: "Novo CIOT" };
export const dynamic = "force-dynamic";

export default async function Page() {
  const s = await requireSession("fiscal", "create");
  const crumbs = [{ label: "Fiscal" }, { label: "CIOT", href: "/transporte/ciot" }, { label: "Novo" }];
  if (!s.branch || !canDo(s.user, "ciot.issue")) {
    return (
      <>
        <PageHeader title="Novo CIOT" crumbs={crumbs} />
        <Notice tone="warn" title={s.branch ? "Sem permissão" : "Selecione uma filial"}>{s.branch ? "Peça ao administrador a permissão “CIOT: montar, declarar, retificar, encerrar e consultar”." : "O CIOT é declarado pela filial que contrata o transporte."}</Notice>
      </>
    );
  }
  const settings = await ciotSettings(s.ctx);
  return (
    <>
      <PageHeader title="Novo CIOT" crumbs={crumbs} description="Informe quem vai transportar, o frete, o veículo e a forma de pagamento. O sistema confere as regras da ANTT antes de enviar." />
      <div className="rounded-xl border bg-white p-4">
        <NewCiotForm provider={settings.provider} cargoTypes={CIOT_CARGO_TYPE_LABEL} paymentTypes={CIOT_PAYMENT_LABEL} />
      </div>
    </>
  );
}
