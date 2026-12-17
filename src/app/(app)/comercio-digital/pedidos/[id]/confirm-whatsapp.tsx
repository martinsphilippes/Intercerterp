"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { MessageCircle } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { confirmOrderWhatsappAction } from "./confirm-actions";

/** Botão "Confirmar pelo WhatsApp" do pedido on-line (13.07). */
export function ConfirmWhatsapp({ id, phone, paymentLabel }: { id: string; phone: string | null; paymentLabel: string | null }) {
  const [open, setOpen] = useState(false);
  const [tel, setTel] = useState(phone ?? "");
  const [pending, start] = useTransition();
  const toast = useToast();
  const router = useRouter();
  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        <MessageCircle className="size-4" aria-hidden /> Confirmar pelo WhatsApp
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Confirmar o pedido pelo WhatsApp">
        <div className="space-y-4">
          <Field label="Telefone do cliente" hint="Com DDD.">
            <Input value={tel} onChange={(e) => setTel(e.target.value)} inputMode="tel" placeholder="(11) 90000-0000" />
          </Field>
          <p className="text-xs text-slate-500">A mensagem leva os itens, o total, o pagamento, a entrega e o link para o cliente acompanhar o pedido. O envio é concluído no seu WhatsApp; o sistema registra na linha do tempo do pedido.</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setOpen(false)}>Cancelar</Button>
            <Button
              variant="primary"
              loading={pending}
              onClick={() => {
                const win = window.open("", "_blank");
                start(async () => {
                  const r = await confirmOrderWhatsappAction(id, tel || null, paymentLabel);
                  if (!r.ok) {
                    win?.close();
                    return toast("error", r.error);
                  }
                  const url = (r.data as { url: string }).url;
                  if (win) win.location.href = url;
                  else window.location.href = url;
                  toast("success", r.message ?? "Conversa aberta.");
                  setOpen(false);
                  router.refresh();
                });
              }}
            >
              <MessageCircle className="size-4" aria-hidden /> Abrir WhatsApp
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
