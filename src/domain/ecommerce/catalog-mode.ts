/**
 * Catálogo público (unidade 11.01): a vitrine da empresa SEM carrinho nem checkout. O cliente vê produtos, preços e
 * disponibilidade, compartilha o produto (11.07) e faz o pedido pelo WhatsApp da loja (11.12).
 *
 * Regra de modo (decisão do titular, etapa 5): quem tem a Loja virtual (12.01) continua exatamente como antes — a Loja
 * já inclui o catálogo. Só a empresa que tem o Catálogo público SEM a Loja virtual vê a vitrine em modo catálogo.
 *
 * Funções puras (sem banco e sem dependência de servidor): usadas na vitrine, nos componentes do navegador e nos testes.
 */

export type StorefrontMode = "store" | "catalog";
type Level = "none" | "read" | "drain" | "full";

/**
 * Modo da vitrine pelos níveis de acesso da Loja virtual e do Catálogo público.
 * - Loja ligada: modo loja, como sempre foi (nada muda para quem tem a 12.01).
 * - Loja desligada ou ausente e Catálogo ligado: modo catálogo (os pedidos antigos da Loja continuam acompanháveis).
 * - Loja em conclusão ou consulta sem o Catálogo: modo loja no MESMO nível de antes (vitrine em pausa).
 * - Nenhum dos dois: a vitrine sai do ar (catálogo desligado não tem pedido a acompanhar).
 */
export function storefrontMode(storeLevel: Level, catalogLevel: Level): { mode: StorefrontMode; level: Level } | null {
  if (storeLevel === "full") return { mode: "store", level: "full" };
  if (catalogLevel === "full") return { mode: "catalog", level: "full" };
  if (storeLevel !== "none") return { mode: "store", level: storeLevel };
  return null;
}

/** Só os dígitos do WhatsApp, com o código do Brasil (o cadastro guarda DDD + número, como no "Fale conosco"). */
export function whatsappDigits(phone: string | null | undefined): string | null {
  const d = String(phone ?? "").replace(/\D/g, "");
  if (d.length < 10) return null;
  return d.length >= 12 && d.startsWith("55") ? d : `55${d}`;
}

const brl = (cents: number) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export interface WhatsappOrderInput {
  storeName: string;
  title: string;
  variant?: string | null;
  sku?: string | null;
  price?: number | null;
  qty?: number | null;
  url?: string | null;
}

/** Mensagem do pedido pelo WhatsApp: produto, variação, código, quantidade, preço de vitrine e link do produto. */
export function whatsappOrderText(i: WhatsappOrderInput): string {
  const qty = Math.max(1, Math.floor(Number(i.qty ?? 1)) || 1);
  const lines = [
    `Olá, ${i.storeName}! Quero fazer um pedido:`,
    `• ${qty} × ${i.title}${i.variant ? ` (${i.variant})` : ""}`,
    i.sku ? `Código: ${i.sku}` : null,
    i.price != null ? `Preço na vitrine: ${brl(i.price)}${qty > 1 ? ` cada (${brl(i.price * qty)} no total)` : ""}` : null,
    i.url ? i.url : null,
  ];
  return lines.filter(Boolean).join("\n");
}

/** Link do pedido pelo WhatsApp da loja (null sem WhatsApp válido no cadastro). */
export function whatsappOrderUrl(phone: string | null | undefined, i: WhatsappOrderInput): string | null {
  const to = whatsappDigits(phone);
  return to ? `https://wa.me/${to}?text=${encodeURIComponent(whatsappOrderText(i))}` : null;
}

export interface WhatsappCartInput {
  storeName: string;
  lines: Array<{ title: string; variant?: string | null; sku?: string | null; units: number; total: number }>;
  discount?: number;
  couponCode?: string | null;
  delivery?: string | null;
  shipping?: number | null;
  total: number;
}

/** Carrinho inteiro numa mensagem: usado quando a loja ainda não recebe pagamento pela internet. */
export function whatsappCartUrl(phone: string | null | undefined, i: WhatsappCartInput): string | null {
  const to = whatsappDigits(phone);
  if (!to || !i.lines.length) return null;
  const text = [
    `Olá, ${i.storeName}! Quero fazer um pedido:`,
    ...i.lines.map((l) => `• ${l.units} × ${l.title}${l.variant ? ` (${l.variant})` : ""}${l.sku ? ` — cód. ${l.sku}` : ""}: ${brl(l.total)}`),
    i.discount ? `Desconto${i.couponCode ? ` (cupom ${i.couponCode})` : ""}: ${brl(i.discount)}` : null,
    i.delivery ? `Entrega: ${i.delivery}${i.shipping ? ` — ${brl(i.shipping)}` : ""}` : null,
    `Total: ${brl(i.total)}`,
    i.shipping ? "(preço e frete a confirmar com a loja)" : "(preço a confirmar com a loja)",
  ];
  return `https://wa.me/${to}?text=${encodeURIComponent(text.filter(Boolean).join("\n"))}`;
}

/** Link para compartilhar pelo WhatsApp (o cliente escolhe o contato). */
export function whatsappShareUrl(text: string, url: string): string {
  return `https://wa.me/?text=${encodeURIComponent(`${text}\n${url}`)}`;
}

/** Endereço absoluto a partir do caminho da vitrine (com domínio próprio o caminho já é relativo à raiz do domínio). */
export function absoluteUrl(origin: string, pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  return `${origin.replace(/\/$/, "")}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
}
