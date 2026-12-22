"use client";

import { useTransition } from "react";
import { FileText } from "lucide-react";
import Link from "@/components/ui/link";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/empty";
import { useToast } from "@/components/ui/toast";
import { NFCE_BUYER_TEXT, NFCE_LIMIT_TEXT } from "@/domain/fiscal/nfce-rules";
import { saveCartAction } from "../actions";

/** Exigência de nota pelo valor da venda (regras-assumidas §89), calculada no servidor. */
export type NoteGate =
  | { kind: "buyer"; ok: boolean }
  | { kind: "nfe"; chosen: boolean; missing: string[]; blocked: string | null; warning: string | null; otherState: boolean; editHref: string | null };

/** O pagamento só abre depois de resolver a exigência (o servidor confere de novo na conclusão). */
export function noteGateBlocks(gate: NoteGate | null | undefined, chosen: boolean): boolean {
  if (!gate) return false;
  return gate.kind === "buyer" ? !gate.ok : Boolean(gate.blocked) || gate.missing.length > 0 || !chosen;
}

export function NoteGatePanel({ gate, cartId, chosen, onChosen }: { gate: NoteGate; cartId: string; chosen: boolean; onChosen: (v: boolean) => void }) {
  const [pending, start] = useTransition();
  const toast = useToast();
  const back = <Link className="font-medium underline" href="/pdv">Voltar ao PDV e identificar o cliente (F4)</Link>;
  if (gate.kind === "buyer") return gate.ok ? null : <Notice tone="warn" title={NFCE_BUYER_TEXT}>{back}</Notice>;
  if (gate.blocked) return <Notice tone="bad" title={NFCE_LIMIT_TEXT}>{gate.blocked}</Notice>;
  if (gate.missing.length)
    return (
      <Notice tone="warn" title={NFCE_LIMIT_TEXT}>
        <p>Para emitir a NF-e falta: {gate.missing.join(", ")}.</p>
        <p className="mt-1">{gate.editHref ? <><Link className="font-medium underline" href={gate.editHref}>Completar o cadastro do cliente</Link> e depois voltar ao pagamento. </> : null}{back}</p>
      </Notice>
    );
  const extra = (
    <>
      {gate.otherState && <p className="mt-1">Cliente de outro estado: a NF-e fica em rascunho. Alguém do Fiscal confere com o contador e transmite.</p>}
      {gate.warning && <p className="mt-1">{gate.warning}</p>}
    </>
  );
  if (chosen) return <Notice tone={gate.warning || gate.otherState ? "warn" : "good"} title="Esta venda sai com NF-e">Valor acima de R$ 10.000,00 no Ceará.{extra}</Notice>;
  return (
    <Notice tone="warn" title={NFCE_LIMIT_TEXT}>
      <p>Emita a NF-e para o cliente desta venda. O pagamento abre em seguida.</p>
      {extra}
      <Button
        variant="accent"
        className="mt-3"
        loading={pending}
        onClick={() =>
          start(async () => {
            const r = await saveCartAction(cartId, { noteModel: "nfe" });
            if (!r.ok) return toast("error", r.error);
            onChosen(true);
          })
        }
      >
        <FileText className="size-4" /> Emitir NF-e nesta venda
      </Button>
    </Notice>
  );
}
