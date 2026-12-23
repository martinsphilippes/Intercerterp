import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Notice } from "@/components/ui/empty";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { canDo } from "@/lib/permissions";
import { formatDateTime } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { MERCADOPAGO_CNPJ, POINT_PROOF_ACTION, POINT_PROOF_ENV, pointProofOn, pointProofState, PROOF_KINDS, proofIsOpen, proofStatusLabel, proofVerdict, type ProofAttempt } from "@/domain/payments/point-proof";
import { AttemptButtons, FindTerminalsButton, ModeButton, SendForm } from "./forms";

export const metadata = { title: "Prova da maquininha" };
export const dynamic = "force-dynamic";

/** Prova temporária do Mercado Pago Point (§90) — só o administrador da plataforma; não cria venda nem nota. */
export default async function Page() {
  const s = await requireSession("admin", "view");
  const header = <PageHeader title="Prova da maquininha" crumbs={[{ label: "Administração" }, { label: "Prova da maquininha" }]} description="Tela temporária. Envia uma cobrança pequena à maquininha do Mercado Pago e mostra o que volta para o sistema. Não cria venda, conta a receber nem nota." />;
  if (!s.user.isAdmin || !canDo(s.user, POINT_PROOF_ACTION))
    return (
      <>
        {header}
        <Notice tone="warn" title="Só o administrador da plataforma">Entre com a conta de administrador da plataforma.</Notice>
      </>
    );
  const on = pointProofOn();
  const { terminals, attempts } = await pointProofState(s.ctx);
  const ready = terminals.filter((t) => t.mode === "PDV");
  const busy = attempts.some(proofIsOpen);
  return (
    <div className="space-y-4">
      {header}
      {!on && <Notice tone="info" title="A prova está desligada">Para ligar, cadastre na Vercel a variável <code>{POINT_PROOF_ENV}</code> com a credencial de produção do Mercado Pago e publique de novo. Para desligar, apague a variável. Nunca cole a credencial nesta tela nem no chat.</Notice>}
      {on && (
        <>
          <Card title="1. Maquininha" description="Ela precisa estar no modo PDV para receber o valor do sistema. Depois de mudar o modo, reinicie a maquininha." actions={<FindTerminalsButton />}>
            {terminals.length ? (
              <ul className="divide-y divide-line text-sm">
                {terminals.map((t) => (
                  <li key={t.id} className="flex flex-wrap items-center gap-3 py-2">
                    <span className="font-mono">{t.id}</span>
                    <Badge tone={t.mode === "PDV" ? "good" : "neutral"}>{t.mode === "PDV" ? "modo PDV" : "modo normal"}</Badge>
                    <ModeButton id={t.id} mode={t.mode} />
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-slate-600">Clique em “Buscar maquininhas”.</p>}
          </Card>
          <Card title="2. Cobrança" description="Faça uma de cada forma: crédito, débito e Pix. No Pix, pague pelo aplicativo de outro banco, não pelo do Mercado Pago. O dinheiro é de verdade e pode ser devolvido aqui.">
            {busy ? <p className="text-sm">Há uma cobrança em aberto. Termine ou cancele antes de enviar outra.</p> : ready.length ? <SendForm terminals={ready.map((t) => t.id)} /> : <p className="text-sm text-slate-600">Falta uma maquininha no modo PDV.</p>}
          </Card>
        </>
      )}
      {(on || attempts.length > 0) && (
        <Card title="3. O que voltou" description="Compare cada código com o comprovante impresso.">
          {attempts.length ? <div className="space-y-4">{attempts.map((a) => <Attempt key={a.ref} a={a} on={on} />)}</div> : <p className="text-sm text-slate-600">Nenhuma cobrança enviada.</p>}
        </Card>
      )}
    </div>
  );
}

function Attempt({ a, on }: { a: ProofAttempt; on: boolean }) {
  const v = proofVerdict(a);
  const f = a.found;
  const none = <span className="text-red-700">não veio</span>;
  const rows: Array<[string, React.ReactNode]> = f ? [
    a.kind === "qr" ? ["Código único do Pix", f.endToEndId ? <>{f.endToEndId} <span className="text-xs text-slate-500">({f.endToEndPath})</span></> : none] : ["Código da autorização", f.authorizationCode ?? none],
    ["Terminal", f.terminalId ?? none],
    ["Operadora informada", f.acquirer ?? "não informada"],
    ["CNPJ da operadora", <>{MERCADOPAGO_CNPJ} <span className="text-xs text-slate-500">(do cadastro, não vem na resposta: confira no comprovante)</span></>],
    ...(a.kind === "qr" ? [["Pago por", [f.provider === "external" ? "outro banco" : f.provider === "mercadopago" ? "Mercado Pago" : f.provider, f.brand].filter(Boolean).join(", ") || "não informado"] as [string, React.ReactNode]] : [["Cartão", [f.brand, f.lastDigits && `final ${f.lastDigits}`].filter(Boolean).join(", ") || none] as [string, React.ReactNode]]),
    ["Número no Mercado Pago", f.paymentId ?? none],
    ["Valor pago", f.paid == null ? none : formatMoney(f.paid)],
    ["Valor líquido", f.net == null ? none : <>{formatMoney(f.net)}{f.paid != null && <span className="text-xs text-slate-500"> (taxa de {formatMoney(f.paid - f.net)})</span>}</>],
  ] : [];
  return (
    <section className="rounded-md border border-line p-3 text-sm" aria-label={`${PROOF_KINDS[a.kind]} ${formatMoney(a.amount)}`}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <strong>{PROOF_KINDS[a.kind]} — {formatMoney(a.amount)}</strong>
        <Badge tone={a.status === "processed" ? "good" : a.status === "failed" || a.status === "refused" ? "bad" : "neutral"}>{proofStatusLabel(a.status)}</Badge>
        {v && <Badge tone={v.ok ? "good" : v.inconclusive ? "neutral" : "bad"}>{v.ok ? "Códigos chegaram" : v.inconclusive ? "Não vale: pago pelo Mercado Pago. Repita com o aplicativo de outro banco" : `Faltou: ${v.missing.join(" e ")}`}</Badge>}
        <span className="text-xs text-slate-500">{formatDateTime(a.createdAt)} · {a.createdBy}</span>
      </div>
      {a.error && <p className="mb-2 text-red-700">{a.error}</p>}
      {f && (
        <dl className="mb-2 grid gap-x-4 gap-y-1 sm:grid-cols-[14rem_1fr]">
          {rows.map(([k, val]) => <div key={k} className="contents"><dt className="text-slate-500">{k}</dt><dd className="break-all">{val}</dd></div>)}
        </dl>
      )}
      {f && f.fieldNames.length > 0 && <details className="mb-2 text-xs text-slate-600"><summary>Nomes dos campos técnicos que vieram</summary><p className="break-all">{f.fieldNames.join(", ")}</p></details>}
      {on && <AttemptButtons reference={a.ref} sent={Boolean(a.orderId)} open={proofIsOpen(a)} paid={a.status === "processed"} />}
    </section>
  );
}
