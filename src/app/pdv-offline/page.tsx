import type { Metadata, Viewport } from "next";
import { OfflineApp } from "./offline-app";

/**
 * PDV sem internet (07.18). Página estática, sem dados no HTML: tudo vem do pacote guardado no aparelho (IndexedDB),
 * baixado pela API com o login do ERP. O service worker guarda esta página para abrir mesmo sem internet.
 */
export const dynamic = "force-static";
export const metadata: Metadata = { title: { absolute: "PDV sem internet" }, robots: { index: false, follow: false } };
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0f2147" };

export default function Page() {
  return <OfflineApp />;
}
