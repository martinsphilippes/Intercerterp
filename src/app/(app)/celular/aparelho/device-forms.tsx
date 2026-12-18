"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { pushKeyAction, registerDeviceAction, savePushAction, savePushTypesAction, setPinAction } from "../actions";

/** Cadastro deste celular (o nome ajuda a reconhecer o aparelho na lista do administrador). */
export function RegisterForm({ suggested }: { suggested: string }) {
  return (
    <ActionForm action={registerDeviceAction} className="space-y-3">
      {({ pending }) => (
        <>
          <Field label="Nome deste celular" hint="Por exemplo: “Celular da Ana”. Aparece só para você e para o administrador.">
            <Input name="label" maxLength={60} defaultValue={suggested} autoComplete="off" />
          </Field>
          <SubmitButton pending={pending} variant="accent" size="lg" className="w-full">Cadastrar este celular</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}

/** PIN de 6 números, só deste celular; criar ou trocar pede a senha. */
export function PinForm({ hasPin }: { hasPin: boolean }) {
  return (
    <ActionForm action={setPinAction} className="space-y-3" resetOnSuccess>
      {({ pending }) => (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Field label={hasPin ? "Novo PIN" : "PIN (6 números)"} required>
              <Input name="pin" type="password" inputMode="numeric" pattern="\d{6}" maxLength={6} autoComplete="off" required />
            </Field>
            <Field label="Repita o PIN" required>
              <Input name="pinConfirm" type="password" inputMode="numeric" pattern="\d{6}" maxLength={6} autoComplete="off" required />
            </Field>
          </div>
          <Field label="Sua senha (confirmação)" required>
            <Input name="password" type="password" autoComplete="current-password" required />
          </Field>
          <SubmitButton pending={pending} className="w-full">{hasPin ? "Trocar o PIN" : "Criar o PIN"}</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}

const b64urlToBytes = (s: string) => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const sameBytes = (a: ArrayBuffer | null | undefined, b: Uint8Array) => {
  if (!a) return false;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
};

/**
 * Liga os avisos neste celular: pede a permissão do navegador, busca a chave pública dos avisos (a parte secreta fica
 * no cofre do servidor) e envia a inscrição. O aviso que chega não traz dado de cliente.
 */
export function EnablePushButton() {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const router = useRouter();
  async function enable() {
    setBusy(true);
    try {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        throw new Error("Este navegador não recebe avisos. No iPhone, primeiro adicione o app à Tela de Início (Compartilhar → Adicionar à Tela de Início) e abra o app por lá.");
      }
      const perm = await Notification.requestPermission();
      if (perm !== "granted") throw new Error("O celular não autorizou os avisos. Libere as notificações deste site nas configurações do navegador e tente de novo.");
      const k = await pushKeyAction();
      if (!k.ok) throw new Error(k.error);
      const key = b64urlToBytes(k.data!.publicKey);
      await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (sub && !sameBytes(sub.options.applicationServerKey, key)) {
        await sub.unsubscribe();
        sub = null;
      }
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      const r = await savePushAction(JSON.stringify(sub.toJSON()));
      if (!r.ok) throw new Error(r.error);
      toast("success", r.message ?? "Avisos ativados neste celular.");
      router.refresh();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : "Não foi possível ativar os avisos.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button type="button" variant="accent" size="lg" className="w-full" loading={busy} disabled={busy} onClick={enable}>
      Ativar avisos neste celular
    </Button>
  );
}

/** Quais avisos vão para o celular (os demais continuam aparecendo dentro do app e na Central de notificações). */
export function PushTypesForm({ options, selected }: { options: Array<{ key: string; label: string }>; selected: string[] }) {
  const chosen = new Set(selected);
  return (
    <ActionForm action={savePushTypesAction} className="space-y-3">
      {({ pending }) => (
        <>
          <div className="grid grid-cols-1 gap-2">
            {options.map((o) => (
              <Checkbox key={o.key} name="types" value={o.key} defaultChecked={chosen.has(o.key)} label={o.label} />
            ))}
          </div>
          <SubmitButton pending={pending} variant="secondary" className="w-full">Salvar a escolha</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}
