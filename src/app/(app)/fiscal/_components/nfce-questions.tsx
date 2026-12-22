"use client";

import { useState } from "react";
import Link from "@/components/ui/link";
import { Notice } from "@/components/ui/empty";
import { GOODS_LEFT_DISCARD_TEXT, GOODS_LEFT_TEXT } from "@/domain/fiscal/nfce-rules";

const option = "flex cursor-pointer items-start gap-2 rounded-md border border-line p-3 text-sm hover:border-brand-400";

/** Pergunta obrigatória antes de cancelar NFC-e. O servidor recusa o cancelamento se a mercadoria já saiu ou sem resposta. */
export function GoodsLeftQuestion({ discard, returnHref }: { discard?: boolean; /** venda aberta: atalho para a devolução com tudo marcado */ returnHref?: string } = {}) {
  const [left, setLeft] = useState<string | null>(null);
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-sm font-medium">A mercadoria já saiu da loja?</legend>
      <label className={option}><input type="radio" name="goodsLeft" value="nao" required onChange={() => setLeft("nao")} /> Não, ainda está na loja</label>
      <label className={option}><input type="radio" name="goodsLeft" value="sim" required onChange={() => setLeft("sim")} /> Sim, o cliente ou o entregador já levou</label>
      {left === "sim" && <Notice tone="bad" title={discard ? "Não é possível descartar" : "Não é possível cancelar"}>{discard ? GOODS_LEFT_DISCARD_TEXT : returnHref ? <>A mercadoria já saiu: a nota não pode ser cancelada, nem dentro do prazo. <Link className="font-medium underline" href={returnHref}>Abrir a devolução desta venda</Link></> : GOODS_LEFT_TEXT}</Notice>}
    </fieldset>
  );
}

/** Escolha ao ativar a contingência no SEFAZ direto: nota com QR Code (padrão) ou só guardar na fila. */
export function ContingencyModeChoice() {
  const [mode, setMode] = useState("qr");
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-sm font-medium">A mercadoria vai sair enquanto durar o problema?</legend>
      <label className={option}><input type="radio" name="mode" value="qr" checked={mode === "qr"} onChange={() => setMode("qr")} /><span><b>Sim: emitir com QR Code.</b> A nota sai na hora, válida para o cliente, e o sistema a envia à SEFAZ quando ela voltar.</span></label>
      <label className={option}><input type="radio" name="mode" value="fila" checked={mode === "fila"} onChange={() => setMode("fila")} /><span><b>Não: só guardar na fila.</b> Nenhuma nota é emitida agora.</span></label>
      {mode === "fila" && <Notice tone="bad" title="O cliente fica SEM nota válida">Use só se a mercadoria não vai sair da loja.</Notice>}
    </fieldset>
  );
}
