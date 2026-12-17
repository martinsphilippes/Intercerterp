"use client";

import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { setSkuLocationAction } from "./actions";

export function LocationForm({ warehouseId, skuId, location }: { warehouseId: string; skuId: string; location: string | null }) {
  return (
    <ActionForm action={setSkuLocationAction.bind(null, warehouseId, skuId)} className="flex items-center gap-2">
      <Input name="location" defaultValue={location ?? ""} placeholder="A-03-02-1" maxLength={24} className="w-36 font-mono uppercase" aria-label="Endereço" />
      <Button type="submit" size="sm">Salvar</Button>
    </ActionForm>
  );
}
