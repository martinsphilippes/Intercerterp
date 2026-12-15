import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { getStore } from "@/lib/db";
import { ensureBootstrap } from "@/lib/server/bootstrap";
import { PRICE_CHECK_COOKIE, deviceFromToken, moduleOpen, priceCheckSettings } from "@/domain/price-check";
import { PairingForm } from "./pairing-form";
import { Kiosk } from "./kiosk";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: { absolute: "Consulta de preços" }, robots: { index: false, follow: false }, manifest: null };
export const viewport: Viewport = { width: "device-width", initialScale: 1, maximumScale: 1, userScalable: false, themeColor: "#0f2147" };

/**
 * Terminal de consulta de preços (46.11): tela em modo quiosque para tablet, celular ou computador com leitor de código
 * de barras (modo teclado) ou câmera. Sem login de funcionário: o aparelho é pareado por um código de uso único e
 * recebe um token próprio que só consulta preços da sua filial. Nenhuma outra parte do ERP abre por aqui.
 */
export default async function Page() {
  await ensureBootstrap();
  const store = getStore();
  const jar = await cookies();
  const device = await deviceFromToken(store, jar.get(PRICE_CHECK_COOKIE)?.value);
  if (!device) return <PairingForm />;
  if (!(await moduleOpen(store, device.companyId))) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#0f2147] p-8 text-center text-white">
        <div>
          <h1 className="text-3xl font-semibold">Consulta de preços indisponível</h1>
          <p className="mt-3 text-lg text-white/80">Procure um vendedor. O responsável pela loja precisa conferir a contratação deste recurso.</p>
        </div>
      </main>
    );
  }
  const [company, branch, settings] = await Promise.all([
    store.get("companies", device.companyId),
    store.get("branches", device.branchId),
    priceCheckSettings(store, device.companyId, device.branchId),
  ]);
  const title = settings.title || company?.tradeName || company?.name || branch?.name || "Consulta de preços";
  return <Kiosk title={title} messages={settings.messages} idleSeconds={settings.idleSeconds} deviceName={device.name} demo={Boolean(company?.isDemo)} />;
}
