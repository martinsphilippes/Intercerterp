import Link from "@/components/ui/link";
import { RefreshCw } from "lucide-react";
import { requireSession } from "@/lib/server/session";
import { requireFeaturePage } from "@/lib/server/features";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState, Notice } from "@/components/ui/empty";
import { ActionButton } from "@/components/ui/action-form";
import { formatMoney } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatDoc } from "@/lib/core/text";
import { canDo } from "@/lib/permissions";
import { dfeAccess, dfePath, listDfe, MANIFEST_LABEL, SITUATION_LABEL, type ManifestKind } from "@/domain/fiscal/dfe";
import { ackDeadline, DFE_ACK_DAYS, DFE_CONFIGURE_ACTION, DFE_FINAL_DAYS, dfeStatus, MANIFEST_EXTERNAL, pendingFinalManifest } from "@/domain/fiscal/dfe-sefaz";
import { ackAndDownloadAction, downloadDfeXmlAction, importDfeAction, syncDfeAction } from "./actions";
import { ManifestForm } from "./manifest-form";
import { DfeSettingsForm } from "./settings-form";

export const metadata = { title: "Notas recebidas (DF-e)" };

const ACK_CONFIRM =
  "Dar ciência da operação? A ciência é um EVENTO FISCAL registrado na SEFAZ em nome da loja e não pode ser desfeito. Ela não confirma a compra: só diz que a loja sabe que a nota existe, e libera o XML completo. Depois dela, a loja ainda precisa dar a manifestação final (confirmação, desconhecimento ou operação não realizada) dentro do prazo.";

/** 03.03 + 03.04 dentro do recebimento (05.06): notas emitidas contra a filial e manifestação do destinatário. */
export default async function Page() {
  const s = await requireSession("purchases");
  await requireFeaturePage(s, "consultaDfe");
  const canQuery = canDo(s.user, "fiscal.dfe");
  const canManifest = canDo(s.user, "fiscal.dfe_manifest");
  const canConfigure = canDo(s.user, DFE_CONFIGURE_ACTION);
  if (!s.ctx.branchId)
    return (
      <>
        <PageHeader title="Notas recebidas (DF-e)" crumbs={[{ label: "Compras" }, { label: "Recebimentos", href: "/compras/recebimentos" }, { label: "Notas recebidas" }]} />
        <Notice tone="info" title="Selecione uma filial">As notas recebidas são consultadas pelo CNPJ de cada filial: escolha a filial no topo da tela.</Notice>
      </>
    );
  const [rows, path, status, focus] = await Promise.all([canQuery || canManifest ? listDfe(s.ctx) : Promise.resolve([]), dfePath(s.ctx), dfeStatus(s.ctx), dfeAccess(s.ctx)]);
  const direct = path.path === "sefaz";
  const ready = path.path !== null;
  const pendingManifest = rows.filter((r) => !r.manifest && r.situation !== "cancelada").length;
  const finals = pendingFinalManifest(rows);
  const envLabel = status.direct.ok ? (status.direct.environment === "producao" ? "produção" : "homologação (teste)") : null;
  return (
    <>
      <PageHeader
        title="Notas recebidas (DF-e)"
        crumbs={[{ label: "Compras" }, { label: "Recebimentos", href: "/compras/recebimentos" }, { label: "Notas recebidas" }]}
        description="Notas fiscais emitidas contra o CNPJ da filial, manifestação do destinatário e abertura do recebimento. A consulta acontece quando você clica em “Consultar agora” (a busca automática diária é opcional e começa desligada)."
        actions={canQuery && ready ? <ActionButton action={syncDfeAction} label="Consultar agora" variant="primary" icon={<RefreshCw className="size-4" />} disabled={direct && (status.waiting || Boolean(status.otherBranch))} title={direct && status.otherBranch ? "As notas deste CNPJ são consultadas por outra filial" : direct && status.waiting ? "Aguardando a liberação da SEFAZ" : undefined} /> : undefined}
      />
      {!canQuery && !canManifest && <Notice tone="warn" title="Sem permissão">Peça ao administrador a permissão “Notas recebidas: consultar”.</Notice>}
      {path.path === null && (
        <div className="mb-4">
          <Notice tone="info" title="Consulta ainda não configurada">{path.message}</Notice>
        </div>
      )}
      {direct && (
        <div className="mb-4 space-y-3">
          <Notice tone="info" title={`Consulta direto na SEFAZ — ${envLabel}`}>
            Usa o certificado A1 do cofre fiscal da loja, sem provedor. Pela regra da SEFAZ, quando não há nota nova a consulta seguinte só é liberada 1 hora depois.
            {status.state?.lastQueryAt && <> Última consulta: {formatDateTime(status.state.lastQueryAt)}.</>}
            {!status.waiting && status.state?.lastQueryAt && <> Próxima consulta: liberada.</>}
          </Notice>
          {status.otherBranch && (
            <Notice tone="warn" title="As notas deste CNPJ ficam em outra filial">
              A filial “{status.otherBranch.name}” usa o mesmo CNPJ e já consulta estas notas. Entre nessa filial para consultar, manifestar e abrir o recebimento.
            </Notice>
          )}
          {status.waiting && (
            <Notice tone={status.state?.waitReason === "consumo_indevido" ? "bad" : "warn"} title={status.state?.waitReason === "consumo_indevido" ? "Consulta bloqueada pela SEFAZ por 1 hora" : "Próxima consulta ainda não liberada"}>
              {status.waitMessage}
            </Notice>
          )}
          <Notice tone="warn" title="A ciência é um evento fiscal">
            O XML completo da nota só chega depois da manifestação. O caminho é: <strong>“Dar ciência e baixar o XML”</strong> e depois <strong>“Abrir recebimento”</strong>. A ciência fica registrada na SEFAZ em nome da loja e não pode ser desfeita; depois dela, a loja ainda precisa dar a manifestação final. Prazos da regra geral: ciência em até {DFE_ACK_DAYS} dias e manifestação final em até {DFE_FINAL_DAYS} dias, contados da autorização da nota (confirme os prazos da sua operação com o contador).
          </Notice>
        </div>
      )}
      {path.path === "focus" && (
        <div className="mb-4">
          <Notice tone="info" title="Consulta pela Focus NFe">Esta filial consulta as notas recebidas pela integração Focus NFe.{status.direct.ok ? " Há certificado A1 no cofre: o caminho direto na SEFAZ pode ser escolhido na configuração abaixo." : ""}</Notice>
        </div>
      )}
      <section aria-label="Resumo" className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Notas recebidas" value={rows.length} />
        <Stat label="Sem manifestação" value={pendingManifest} />
        <Stat label="Pedem manifestação final" value={finals.length} />
        <Stat label="Com recebimento" value={rows.filter((r) => r.receiptId).length} />
      </section>
      {finals.length > 0 && (
        <div className="mb-4">
          <Card title="Notas que ainda pedem a manifestação final" bodyClass="p-0">
            <div className="overflow-x-auto">
              <table className="table-base w-full text-sm">
                <thead><tr><th>Emitente</th><th>Chave</th><th className="text-right">Valor</th><th>Ciência em</th><th>Prazo da manifestação final</th></tr></thead>
                <tbody>
                  {finals.map(({ doc, deadline, daysLeft }) => (
                    <tr key={doc.id}>
                      <td>{doc.emitterName ?? "—"}</td>
                      <td className="font-mono text-xs">{doc.accessKey}</td>
                      <td className="text-right">{doc.total != null ? formatMoney(doc.total) : "—"}</td>
                      <td>{doc.manifestAt ? formatDate(doc.manifestAt) : "—"}</td>
                      <td>
                        {deadline ? (
                          <Badge tone={daysLeft != null && daysLeft < 0 ? "bad" : daysLeft != null && daysLeft <= 15 ? "warn" : "info"}>
                            {formatDate(deadline)} — {daysLeft != null && daysLeft < 0 ? "prazo vencido" : `faltam ${daysLeft} dia(s)`}
                          </Badge>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="p-3 text-xs text-ink-soft">Escolha na lista abaixo: “Confirmação da operação” (a mercadoria chegou), “Desconhecimento” (a loja não fez essa compra) ou “Operação não realizada” (a compra não aconteceu, com justificativa).</p>
          </Card>
        </div>
      )}
      <Card title="Notas" bodyClass="p-0">
        {rows.length === 0 ? (
          <EmptyState title="Nenhuma nota recebida consultada" description={canQuery && ready ? "Clique em “Consultar agora” para buscar." : undefined} />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base w-full text-sm">
              <thead><tr><th>Emissão</th><th>Emitente</th><th>Chave</th><th className="text-right">Valor</th><th>Situação</th><th>Manifestação</th><th className="no-print text-right">Ações</th></tr></thead>
              <tbody>
                {rows.map((r) => {
                  const live = r.situation !== "cancelada" && r.situation !== "denegada";
                  const hasXml = Boolean(r.xmlFileId);
                  const ack = !r.manifest && live ? ackDeadline(r) : null;
                  return (
                    <tr key={r.id}>
                      <td>{r.issuedAt ? formatDate(r.issuedAt) : "—"}</td>
                      <td><div className="font-medium text-ink">{r.emitterName ?? "—"}</div><div className="text-xs text-ink-soft">{r.emitterDoc ? formatDoc(r.emitterDoc) : ""}</div></td>
                      <td className="font-mono text-xs">{r.accessKey}{r.environment === "homologacao" && <div><Badge tone="sim">Homologação — sem valor fiscal</Badge></div>}</td>
                      <td className="text-right">{r.total != null ? formatMoney(r.total) : "—"}</td>
                      <td><Badge tone={r.situation === "autorizada" ? "good" : r.situation === "cancelada" ? "bad" : "info"}>{SITUATION_LABEL[r.situation] ?? r.situation ?? "—"}</Badge></td>
                      <td className="text-xs">
                        {r.manifest ? <Badge tone="good">{r.manifest === MANIFEST_EXTERNAL ? "Manifestada fora do sistema" : (MANIFEST_LABEL[r.manifest as ManifestKind] ?? r.manifest)}</Badge> : <span className="text-ink-soft">—</span>}
                        {ack && <div className="text-ink-soft">Ciência até {formatDate(ack)}</div>}
                        {hasXml && <div className="text-ink-soft">XML completo baixado</div>}
                        {r.manifestError && <div className="text-red-700">{r.manifestError}</div>}
                      </td>
                      <td className="no-print">
                        <div className="flex flex-col items-end gap-2">
                          {r.receiptId ? (
                            <Link href={`/compras/recebimentos/${r.receiptId}`} className="text-sm font-medium">Ver recebimento</Link>
                          ) : (
                            <>
                              {direct && live && !hasXml && !r.manifest && canQuery && canManifest && <ActionButton action={ackAndDownloadAction.bind(null, r.id)} label="Dar ciência e baixar o XML" size="sm" variant="primary" confirm={ACK_CONFIRM} />}
                              {direct && live && !hasXml && r.manifest && canQuery && <ActionButton action={downloadDfeXmlAction.bind(null, r.id)} label="Baixar o XML" size="sm" />}
                              {canQuery && ready && live && (hasXml || path.path === "focus") && <ActionButton action={importDfeAction.bind(null, r.id)} label="Abrir recebimento" size="sm" />}
                            </>
                          )}
                          {canManifest && ready && r.situation !== "cancelada" && <ManifestForm id={r.id} />}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {canConfigure && (
        <div className="mt-4">
          <Card title="Configuração desta filial">
            <DfeSettingsForm path={status.settings.path} environment={status.settings.environment} daily={status.settings.daily} focusAvailable={focus.ok} />
            <p className="mt-3 text-xs text-ink-soft">A busca automática diária começa desligada. Ligada, o ERP consulta a SEFAZ uma vez por dia, respeitando a espera de 1 hora. Se outro sistema também consulta as notas deste CNPJ (contador, outro ERP), os dois dividem o mesmo limite da SEFAZ.</p>
          </Card>
        </div>
      )}
    </>
  );
}
