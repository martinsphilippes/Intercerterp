import { PrintPage } from "../../../_components/print-page";

export const metadata = { title: "Impressão" };

/** DANFE da NFC-e em 80 mm. Com ?print=1 a impressão do navegador abre sozinha (usado pelo caixa com a opção do terminal ligada). */
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ print?: string }> }) {
  const { id } = await params;
  const { print } = await searchParams;
  return <PrintPage model="nfce" id={id} autoPrint={print === "1"} />;
}
