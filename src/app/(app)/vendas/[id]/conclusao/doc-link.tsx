"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { docLinkWhatsappAction } from "./doc-link-actions";

/** Envio da nota ao cliente por link (13.09): abre o WhatsApp com o link do DANFE e do XML. */
export function DocLinkShare({ saleId, phone, companyName }: { saleId: string; phone: string | null; companyName: string }) {
  const [tel, setTel] = useState(phone ?? "");
  const [link, setLink] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const toast = useToast();
  const router = useRouter();
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Input value={tel} onChange={(e) => setTel(e.target.value)} inputMode="tel" placeholder="(11) 90000-0000" aria-label="Telefone do cliente" className="min-w-0 flex-1" />
        <Button
          variant="secondary"
          loading={pending}
          onClick={() => {
            const win = window.open("", "_blank");
            start(async () => {
              const r = await docLinkWhatsappAction(saleId, tel || null, companyName);
              if (!r.ok) {
                win?.close();
                return toast("error", r.error);
              }
              const d = r.data as { url: string; link: string };
              setLink(d.link);
              if (win) win.location.href = d.url;
              toast("success", r.message ?? "Link criado.");
              router.refresh();
            });
          }}
        >
          <FileText className="size-4" aria-hidden /> Enviar nota (link)
        </Button>
      </div>
      {link && (
        <p className="break-all text-xs text-slate-600">
          Link criado (copie se precisar): <span className="font-mono">{link}</span>
        </p>
      )}
    </div>
  );
}
