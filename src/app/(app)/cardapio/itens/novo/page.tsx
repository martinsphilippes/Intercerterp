import { redirect } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { ItemForm } from "../../_components/item-form";
import { foodPage } from "../../_lib";
import { itemFormData } from "../_data";

export const metadata = { title: "Novo item do cardápio" };
export const dynamic = "force-dynamic";

export default async function Page() {
  const s = await foodPage("food.menu");
  const d = await itemFormData(s);
  if (!d.categories.length) redirect("/cardapio/estrutura");
  return (
    <>
      <PageHeader title="Novo item" crumbs={[{ label: "Cardápio (Food)" }, { label: "Itens", href: "/cardapio" }, { label: "Novo" }]} />
      <ItemForm value={d.value} categories={d.categories} sizes={d.sizes} groups={d.groups} />
    </>
  );
}
