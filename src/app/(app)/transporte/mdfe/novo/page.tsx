import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Notice } from "@/components/ui/empty";
import { LinkButton } from "@/components/ui/button";
import { canDo } from "@/lib/permissions";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { listDrivers, listVehicles } from "@/domain/transport/fleet";
import { listCandidateNfes, mdfeSettings } from "@/domain/transport/mdfe";
import { listCte } from "@/domain/transport/cte";
import { ciotForMdfe } from "@/domain/transport/ciot";
import { CIOT_CARGO_TYPE_LABEL } from "@/domain/transport/ciot-rules";
import { moduleDecision } from "@/lib/server/modules";
import { listAll } from "@/lib/db";
import { NewMdfeForm } from "../../forms";

export const metadata = { title: "Novo MDF-e" };
export const dynamic = "force-dynamic";

export default async function Page() {
  const s = await requireSession("fiscal", "create");
  const crumbs = [{ label: "Fiscal" }, { label: "MDF-e", href: "/transporte/mdfe" }, { label: "Novo" }];
  if (!s.branch || !canDo(s.user, "mdfe.issue")) {
    return (
      <>
        <PageHeader title="Novo MDF-e" crumbs={crumbs} />
        <Notice tone="warn" title={s.branch ? "Sem permissão" : "Selecione uma filial"}>{s.branch ? "Peça ao administrador a permissão “MDF-e: montar, emitir, encerrar e incluir motorista”." : "O MDF-e é emitido pela filial de onde a carga sai."}</Notice>
      </>
    );
  }
  const settings = await mdfeSettings(s.ctx);
  const nfes = (await listCandidateNfes(s.ctx)).filter((n) => settings.provider === "simulated" || !n.simulated);
  const vehicles = await listVehicles(s.ctx, { activeOnly: true });
  const drivers = await listDrivers(s.ctx, { activeOnly: true });
  const traction = vehicles.filter((v) => v.kind === "traction");
  // transporte contratado: só com os módulos de CIOT (04.27) e CT-e (04.04) habilitados
  const ciotOn = (await moduleDecision(s.ctx, s.company, "fiscal.ciot")).level === "full";
  const cteOn = ciotOn && (await moduleDecision(s.ctx, s.company, "fiscal.cte_emissao")).level === "full";
  const ciots = ciotOn ? (await ciotForMdfe(s.ctx)).filter((c) => settings.provider === "simulated" || !c.isSimulated) : [];
  let ctes: Array<{ id: string; uf: string | null; label: string; hint: string }> = [];
  if (cteOn) {
    const live = await listAll(s.ctx.store, "mdfe_documents", { filters: [["eq", "companyId", s.ctx.companyId]] });
    const used = new Set(live.filter((m) => ["draft", "rejected", "unknown", "authorized"].includes(m.status)).flatMap((m) => (m.unloading ?? []).flatMap((u: any) => u.cteKeys ?? [])));
    ctes = (await listCte(s.ctx))
      .filter((c) => c.status === "authorized" && !used.has(c.accessKey) && (settings.provider === "simulated" || !c.isSimulated))
      .map((c) => ({ id: c.id, uf: c.end?.uf ?? null, label: `CT-e ${c.series}/${c.number} — ${c.takerName ?? ""} — ${formatMoney(c.cargoValue ?? 0)}`, hint: `${c.start?.cityName ?? ""}/${c.start?.uf ?? ""} → ${c.end?.cityName ?? ""}/${c.end?.uf ?? ""}${c.isSimulated ? " · simulação" : ""}` }));
  }
  const missing = [traction.length === 0 && "um veículo de tração", drivers.length === 0 && "um motorista"].filter(Boolean);
  return (
    <>
      <PageHeader title="Novo MDF-e" crumbs={crumbs} description="Escolha as notas que vão na viagem, o veículo e o motorista. O resto o sistema preenche." />
      {missing.length > 0 ? (
        <Notice tone="warn" title="Falta cadastro">
          Cadastre {missing.join(" e ")} antes. <LinkButton href={traction.length === 0 ? "/transporte/veiculos" : "/transporte/motoristas"} size="sm">Cadastrar</LinkButton>
        </Notice>
      ) : (
        <div className="rounded-xl border bg-white p-4">
          <NewMdfeForm
            nfes={nfes.map((n) => ({ id: n.id, uf: n.uf, label: `NF-e ${n.number ?? "-"} — ${n.recipientName ?? "sem destinatário"} — ${formatMoney(n.total)}`, hint: `${n.cityName ?? "município não informado"}/${n.uf ?? "--"} · ${formatDate(n.issuedAt)}${n.grossWeightKg != null ? ` · ${n.grossWeightKg} kg` : " · sem peso"}${n.simulated ? " · simulação" : ""}` }))}
            vehicles={traction.map((v) => ({ id: v.id, label: `${v.plate}${v.internalCode ? ` (${v.internalCode})` : ""}` }))}
            trailers={vehicles.filter((v) => v.kind === "trailer").map((v) => ({ id: v.id, label: v.plate }))}
            drivers={drivers.map((d) => ({ id: d.id, label: d.name }))}
            ctes={ctes}
            cargoTypes={CIOT_CARGO_TYPE_LABEL}
            ciots={ciots.map((c) => ({ id: c.id, type: c.type, label: `CIOT ${c.ciot} — ${c.contracted?.name ?? "contratado"} — ${(c.vehicles ?? []).map((v: any) => v.plate).join(", ")}${c.isSimulated ? " (simulação)" : ""}` }))}
          />
        </div>
      )}
    </>
  );
}
