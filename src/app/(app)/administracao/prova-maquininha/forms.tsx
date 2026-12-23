"use client";

import { ActionButton, ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Field, FormGrid, Select } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { cancelProofAction, checkProofAction, closeProofAction, findTerminalsAction, refundProofAction, resendProofAction, sendProofAction, setTerminalModeAction } from "./actions";

export const FindTerminalsButton = () => <ActionButton action={findTerminalsAction} label="Buscar maquininhas" variant="primary" />;

export function ModeButton({ id, mode }: { id: string; mode: string }) {
  const pdv = mode === "PDV";
  return <ActionButton action={setTerminalModeAction.bind(null, id, pdv ? "STANDALONE" : "PDV")} label={pdv ? "Voltar ao modo normal" : "Ligar modo PDV"} size="sm" confirm={pdv ? "Voltar esta maquininha ao modo normal, digitando o valor nela?" : "Ligar o modo PDV? Enquanto ligado, esta maquininha recebe o valor pelo sistema."} />;
}

export function SendForm({ terminals }: { terminals: string[] }) {
  return (
    <ActionForm action={sendProofAction} className="space-y-3" confirm="Enviar esta cobrança? O pagamento na maquininha é de verdade.">
      <FormGrid cols={3}>
        <Field label="Maquininha" required><Select name="terminalId" aria-label="Maquininha" required options={terminals.map((t) => ({ value: t, label: t }))} /></Field>
        <Field label="Forma" required>
          <Select name="kind" aria-label="Forma" required options={[{ value: "credit_card", label: "Crédito à vista" }, { value: "debit_card", label: "Débito" }, { value: "qr", label: "Pix" }]} />
        </Field>
        <Field label="Valor" required hint="De R$ 1,00 a R$ 10,00."><MoneyInput name="amount" defaultValue={500} ariaLabel="Valor" required /></Field>
      </FormGrid>
      <Button type="submit" variant="primary">Enviar para a maquininha</Button>
    </ActionForm>
  );
}

export function AttemptButtons({ reference, sent, open, paid }: { reference: string; sent: boolean; open: boolean; paid: boolean }) {
  return (
    <div className="flex flex-wrap gap-2">
      {sent && <ActionButton action={checkProofAction.bind(null, reference)} label="Consultar" size="sm" variant="primary" />}
      {open && !sent && <ActionButton action={resendProofAction.bind(null, reference)} label="Repetir o envio" size="sm" />}
      {open && sent && <ActionButton action={cancelProofAction.bind(null, reference)} label="Cancelar" size="sm" variant="ghost" confirm="Cancelar esta cobrança?" />}
      {open && <ActionButton action={closeProofAction.bind(null, reference)} label="Encerrar à mão" size="sm" variant="ghost" confirm="Encerrar aqui não cancela nada na maquininha. Antes, confira no aplicativo do Mercado Pago se houve pagamento. Já conferiu?" />}
      {paid && <ActionButton action={refundProofAction.bind(null, reference)} label="Devolver o valor" size="sm" variant="ghost" confirm="Devolver o valor inteiro a quem pagou?" />}
    </div>
  );
}
