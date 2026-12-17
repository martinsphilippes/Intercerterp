"use client";

import { useEffect, useState } from "react";
import { Check, Copy, MessageCircle, Share2 } from "lucide-react";
import { absoluteUrl, whatsappShareUrl } from "@/domain/ecommerce/catalog-mode";

/**
 * Compartilhar um endereço (11.07): pelo WhatsApp, pelo compartilhamento do aparelho (quando existe) ou copiando o link.
 * `href` pode ser o caminho (resolvido no endereço aberto no navegador) ou o endereço completo.
 */
export function ShareLinks({ href, text, buttonClass, label = "Compartilhar" }: { href: string; text: string; buttonClass: string; label?: string }) {
  const [url, setUrl] = useState(href);
  const [canShare, setCanShare] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    setUrl(absoluteUrl(window.location.origin, href));
    setCanShare(typeof navigator !== "undefined" && typeof navigator.share === "function");
  }, [href]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      window.prompt("Copie o link:", url);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={label}>
      <a className={buttonClass} href={whatsappShareUrl(text, url)} target="_blank" rel="noopener noreferrer">
        <MessageCircle className="size-4" aria-hidden /> Enviar pelo WhatsApp
      </a>
      {canShare && (
        <button type="button" className={buttonClass} onClick={() => navigator.share({ title: text, text, url }).catch(() => undefined)}>
          <Share2 className="size-4" aria-hidden /> {label}
        </button>
      )}
      <button type="button" className={buttonClass} onClick={copy} aria-live="polite">
        {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />} {copied ? "Link copiado" : "Copiar link"}
      </button>
    </div>
  );
}
