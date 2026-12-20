import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Notice } from "@/components/ui/empty";
import { Badge } from "@/components/ui/badge";
import { canDo } from "@/lib/permissions";
import { formatDate, formatDateTime } from "@/lib/dates";
import { releaseOverview, RELEASE_ACTION } from "@/domain/fiscal/production-release";
import { ReleaseForm, RevokeForm } from "./forms";

const PROVIDER_LABEL: Record<string, string> = { simulated: "Simulação", focusnfe: "Focus NFe", nfse_nacional: "NFS-e nacional" };

export const metadata = { title: "Liberação da produção fiscal" };
export const dynamic = "force-dynamic";

/**
 * Etapa 9, item 2.3 — o administrador da plataforma libera a produção do SEFAZ direto por filial e por modelo
 * (NF-e e NFC-e separadas). Etapa 10, item c: a mesma liberação vale para a Focus NFe. O sistema confere as condições sozinho; sem liberação, a produção continua recusada.
 */
export default async function Page() {
  const s = await requireSession("admin", "view");
  const crumbs = [{ label: "Administração" }, { label: "Liberação da produção fiscal" }];
  const header = <PageHeader title="Liberação da produção fiscal" crumbs={crumbs} description="Libera a emissão de produção no SEFAZ direto e na Focus NFe, por filial e por modelo (NF-e e NFC-e separadas). Sem liberação, a produção continua recusada." />;
  if (!s.user.isAdmin || !canDo(s.user, RELEASE_ACTION)) {
    return (
      <>
        {header}
        <Notice tone="warn" title="Só o administrador da plataforma">Entre com a conta de administrador da plataforma e escolha a empresa no topo da tela.</Notice>
      </>
    );
  }
  if (s.company.isPlatform) {
    return (
      <>
        {header}
        <Notice tone="info" title="Escolha a empresa">Troque, no topo da tela, para a empresa cliente que vai emitir em produção.</Notice>
      </>
    );
  }
  const rows = await releaseOverview(s.ctx);
  return (
    <>
      {header}
      <div className="mb-4 text-sm">Empresa: <strong>{s.company.tradeName || s.company.name}</strong></div>
      <Notice tone="info" title="Como funciona">
        O sistema confere sozinho: o teste de conexão precisa responder 107 (na Focus NFe, a Focus precisa aceitar a credencial da filial) e, na primeira filial de cada estado, precisa existir uma nota daquele modelo autorizada em homologação por aquela filial. A nota de prova pode ter saído pelo SEFAZ direto ou pela Focus NFe: vale por filial e modelo. Da segunda filial do estado em diante, basta o teste de conexão. Na NFC-e, informe o contador que deu o OK e a data. Fica registrado quem liberou, quando, o estado e as notas que serviram de prova. A primeira nota de produção de cada estado avisa você com o resultado.
      </Notice>
      {rows.length === 0 && <Notice tone="warn" title="Nenhuma filial ativa nesta empresa" />}
      {rows.map((r) => (
        <section key={r.branchId} className="my-4 rounded-xl border bg-white p-4">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <h2 className="font-semibold">{r.branchName}</h2>
            <Badge tone="neutral">UF {r.uf || "não preenchida"}</Badge>
            <Badge tone={r.provider === "sefaz" || r.provider === "focusnfe" ? "good" : "neutral"}>{r.provider === "sefaz" ? "SEFAZ direto" : r.provider ? `Caminho: ${PROVIDER_LABEL[r.provider] ?? r.provider}` : "Sem configuração fiscal"}</Badge>
            {r.environment && <Badge tone={r.environment === "producao" ? "warn" : "neutral"}>Ambiente: {r.environment === "producao" ? "produção" : "homologação"}</Badge>}
          </div>
          {r.lastTestAt && <p className="mb-3 text-xs text-slate-500">Último teste de conexão: {formatDateTime(r.lastTestAt)} — {r.lastTestResult}</p>}
          <div className="grid gap-4 lg:grid-cols-2">
            {r.models.map((m) => {
              const released = m.release?.status === "released";
              const blocked = m.check.conditions.some((c) => !c.ok && !c.pending);
              return (
                <div key={m.model} className="min-w-0 rounded-lg border p-3">
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <h3 className="font-medium">{m.label}</h3>
                    <Badge tone={released ? "good" : "neutral"}>{released ? "Produção liberada" : m.release?.status === "revoked" ? "Liberação revogada" : "Produção não liberada"}</Badge>
                  </div>
                  {released ? (
                    <div className="space-y-2 text-sm">
                      <p>Liberada por <strong>{m.release!.releasedByName}</strong> em {formatDateTime(m.release!.releasedAt)}, para a UF {m.release!.uf}.</p>
                      <p className="text-slate-600">
                        {m.release!.firstOfUf
                          ? `Primeira filial do estado. Prova: ${((m.release!.proofs as any[]) ?? []).map((p) => `nota nº ${p.number ?? "?"} (protocolo ${p.protocol})`).join("; ")} em homologação.`
                          : "O estado já tinha liberação em outra filial. Prova: teste de conexão."}{" "}
                        Teste de conexão: {m.release!.testCStat ?? "credencial aceita pela Focus NFe"} ({m.release!.testEnvironment === "producao" ? "produção" : "homologação"}).
                      </p>
                      {Array.isArray(m.release!.focusKeyTests) && m.release!.focusKeyTests.length > 0 && (
                        <p className="text-slate-600">
                          Chaves da Focus NFe testadas na liberação:{" "}
                          {(m.release!.focusKeyTests as Array<{ environment: string; ok: boolean; at: string }>).map((t) => `${t.environment === "producao" ? "produção" : "homologação"} ${t.ok ? "aceita" : "recusada"}`).join("; ")}
                          {" "}({formatDateTime((m.release!.focusKeyTests as Array<{ at: string }>)[0].at)}).
                        </p>
                      )}
                      {m.release!.accountantName && <p className="text-slate-600">Contador: {m.release!.accountantName} — OK em {formatDate(m.release!.accountantOkDate)}.</p>}
                      {m.release!.note && <p className="text-slate-600">Observação: {m.release!.note}</p>}
                      <p className="text-slate-600">
                        Primeira nota de produção desta filial:{" "}
                        {m.release!.firstProdAt
                          ? `${m.release!.firstProdStatus === "authorized" ? "autorizada" : `rejeitada${m.release!.firstProdCode ? ` (código ${m.release!.firstProdCode})` : ""}`} em ${formatDateTime(m.release!.firstProdAt)}`
                          : "ainda não emitida"}
                        .
                      </p>
                      <details className="pt-1">
                        <summary className="cursor-pointer text-sm text-red-700">Revogar</summary>
                        <div className="pt-2"><RevokeForm branchId={r.branchId} model={m.model} label={m.label} /></div>
                      </details>
                    </div>
                  ) : (
                    <div className="space-y-3 text-sm">
                      {m.release?.status === "revoked" && <p className="text-slate-600">Revogada por {m.release.revokedByName} em {formatDateTime(m.release.revokedAt)}: {m.release.revokeReason}</p>}
                      <ul className="space-y-1" aria-label={`Condições da ${m.label}`}>
                        {m.check.conditions.map((c) => (
                          <li key={c.key} className="flex gap-2">
                            <span aria-hidden className={c.pending ? "text-slate-400" : c.ok ? "text-emerald-600" : "text-red-600"}>{c.pending ? "•" : c.ok ? "✓" : "✗"}</span>
                            <span><span className="sr-only">{c.pending ? "A conferir: " : c.ok ? "Cumprida: " : "Falta: "}</span>{c.text}</span>
                          </li>
                        ))}
                      </ul>
                      {blocked ? <p className="text-slate-600">Resolva o que falta acima para poder liberar.</p> : <ReleaseForm branchId={r.branchId} model={m.model} label={m.label} />}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </>
  );
}
