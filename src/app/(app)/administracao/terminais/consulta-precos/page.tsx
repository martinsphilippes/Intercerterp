import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Notice } from "@/components/ui/empty";
import { Badge } from "@/components/ui/badge";
import { canDo } from "@/lib/permissions";
import { formatDateTime } from "@/lib/dates";
import { lookups } from "@/lib/server/lookups";
import { PAIRING_TTL_MINUTES, QUERIES_PER_MINUTE, deviceStatus, listPriceCheckDevices, priceCheckSettings } from "@/domain/price-check";
import { DeviceActions, NewDeviceForm, SettingsForm } from "./forms";

export const metadata = { title: "Consulta de preços — terminais" };
export const dynamic = "force-dynamic";

const STATUS: Record<string, { label: string; tone: "good" | "warn" | "bad" | "neutral" }> = {
  active: { label: "Ativo", tone: "good" },
  pending: { label: "Aguardando pareamento", tone: "warn" },
  expired: { label: "Código vencido", tone: "neutral" },
  revoked: { label: "Revogado", tone: "bad" },
};

/**
 * Terminais de consulta de preços (46.11): tela própria, separada dos caixas, para não confundir. O aparelho não usa
 * login de funcionário: é pareado por um código de uso único e só consulta preços da sua filial.
 */
export default async function Page() {
  const s = await requireSession("admin");
  if (!canDo(s.user, "pricecheck.manage")) {
    return (
      <>
        <PageHeader title="Consulta de preços" crumbs={[{ label: "Administração" }, { label: "Terminais", href: "/administracao/terminais" }, { label: "Consulta de preços" }]} />
        <Notice tone="warn" title="Sem permissão">Seu perfil não tem a operação “Terminais de consulta de preços”.</Notice>
      </>
    );
  }
  const [devices, branches] = await Promise.all([listPriceCheckDevices(s.ctx), lookups.branches(s.ctx)]);
  const names = new Map(branches.map((b) => [b.value, b.label]));
  const shown = s.ctx.branchId ? devices.filter((d) => d.branchId === s.ctx.branchId) : devices;
  const settingsBranch = s.ctx.branchId;
  const settings = settingsBranch ? await priceCheckSettings(s.ctx.store, s.ctx.companyId, settingsBranch) : null;
  const status = (d: any) => deviceStatus(d);
  return (
    <>
      <PageHeader
        title="Terminais de consulta de preços"
        crumbs={[{ label: "Administração" }, { label: "Terminais", href: "/administracao/terminais" }, { label: "Consulta de preços" }]}
        description="Tablet, celular ou computador na área de vendas, com leitor de código de barras ou câmera. Obrigatório quando o preço não está na etiqueta (Decreto 5.903/2006, art. 7º): um leitor a no máximo 15 metros de qualquer produto."
      />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Aparelhos ativos" value={shown.filter((d) => status(d) === "active").length} />
        <Stat label="Aguardando pareamento" value={shown.filter((d) => status(d) === "pending").length} />
        <Stat label="Consultas registradas" value={shown.reduce((a, d) => a + (d.queries ?? 0), 0)} />
        <Stat label="Limite por aparelho" value={`${QUERIES_PER_MINUTE}/min`} hint="Proteção contra uso indevido" />
      </div>
      <Card title="Cadastrar aparelho" className="mb-4" description={`Gera um código de uso único que vale ${PAIRING_TTL_MINUTES} minutos. No aparelho, abra o endereço do ERP com /consulta-precos e digite o código.`}>
        <NewDeviceForm branches={branches} defaultBranch={s.ctx.branchId} minutes={PAIRING_TTL_MINUTES} />
      </Card>
      <Card title="Aparelhos" className="mb-4">
        {shown.length === 0 ? (
          <p className="text-sm text-slate-500">Nenhum aparelho cadastrado{s.ctx.branchId ? " nesta filial" : ""}.</p>
        ) : (
          <ul className="divide-y divide-slate-200">
            {shown.map((d) => {
              const st = STATUS[status(d)];
              return (
                <li key={d.id} className="py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <strong>{d.name}</strong>
                    <Badge tone={st.tone}>{st.label}</Badge>
                    <span className="text-sm text-slate-500">{names.get(d.branchId) ?? "—"}</span>
                    <span className="text-sm text-slate-500">· visto por último: {d.lastSeenAt ? formatDateTime(d.lastSeenAt) : "nunca"}</span>
                    <span className="text-sm text-slate-500">· {d.queries ?? 0} consultas</span>
                    {d.status === "revoked" && d.revokedAt && <span className="text-sm text-slate-500">· revogado em {formatDateTime(d.revokedAt)}</span>}
                  </div>
                  <div className="mt-2"><DeviceActions id={d.id} name={d.name} status={status(d)} minutes={PAIRING_TTL_MINUTES} /></div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      <Card title="Tela do terminal" description={settings ? `Filial ${s.branch?.name}` : undefined}>
        {settings && settingsBranch ? <SettingsForm branchId={settingsBranch} settings={settings} /> : <Notice tone="info">Escolha uma filial no topo da tela para configurar a tela de espera e a disponibilidade dela.</Notice>}
      </Card>
    </>
  );
}
