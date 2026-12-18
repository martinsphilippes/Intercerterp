import { headers } from "next/headers";
import { PageHeader } from "@/components/ui/page-header";
import { Card, DefinitionList } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Notice } from "@/components/ui/empty";
import { ActionButton } from "@/components/ui/action-form";
import { formatDateTime } from "@/lib/dates";
import { PUSH_TEXT, listDevices, platformOf, publicDevice, pushTypesOf } from "@/domain/mobile/devices";
import { disablePushAction, revokeDeviceAction } from "../actions";
import { mobileSession } from "../session";
import { EnablePushButton, PinForm, PushTypesForm, RegisterForm } from "./device-forms";

export const metadata = { title: "Este celular — app do gestor" };

/**
 * Este celular (37.05): cadastro do aparelho, PIN para aprovar, avisos e desconexão. A chave do aparelho fica num
 * cookie protegido (o banco guarda só o hash); o PIN só vale neste aparelho; desconectar encerra a sessão dele.
 */
export default async function Page() {
  const { s, device, push } = await mobileSession();
  const current = device ? publicDevice(device) : null;
  const mine = (await listDevices(s.ctx)).filter((d) => d.id !== current?.id);
  const types = await pushTypesOf(s.ctx.store, s.user.id);
  const suggested = platformOf((await headers()).get("user-agent"));
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <PageHeader title="Este celular" crumbs={[{ label: "App do gestor", href: "/celular" }, { label: "Este celular" }]} description="Cadastro do aparelho, PIN para aprovar e avisos." />

      {!current ? (
        <Card title="Cadastrar este celular" description="Depois do cadastro você pode aprovar pelo celular (com a senha ou um PIN) e, se a empresa ligar, receber avisos.">
          <RegisterForm suggested={suggested} />
        </Card>
      ) : (
        <>
          <Card title={current.label} actions={<Badge tone="good">Conectado</Badge>}>
            <DefinitionList
              cols={1}
              items={[
                { label: "Aparelho", value: current.platform },
                { label: "Cadastrado em", value: formatDateTime(current.createdAt) },
                { label: "PIN", value: current.hasPin ? (current.pinLocked ? "Bloqueado por tentativas erradas — use a senha" : "Criado") : "Não criado (as aprovações pedem a senha)" },
              ]}
            />
          </Card>

          <Card title={current.hasPin ? "Trocar o PIN" : "Criar um PIN"} description="Com o PIN você confirma as aprovações sem digitar a senha. Ele só vale neste celular; depois de 5 erros fica bloqueado e volta a valer a senha.">
            <PinForm hasPin={current.hasPin} />
          </Card>

          {push ? (
            <Card title="Avisos no celular" description="O aviso mostra só o tipo da pendência (por exemplo, “Compra aguardando análise”) — nunca nome ou CPF de cliente. O detalhe abre dentro do app, com login.">
              {current.pushActive ? (
                <div className="space-y-3">
                  <Notice tone="good" title="Avisos ativos neste celular">{current.lastPushAt ? `Último aviso enviado em ${formatDateTime(current.lastPushAt)}.` : "Nenhum aviso enviado ainda."}</Notice>
                  <ActionButton action={disablePushAction} label="Desativar avisos neste celular" variant="secondary" className="w-full" />
                </div>
              ) : (
                <div className="space-y-3">
                  {current.pushError && <Notice tone="warn" title="Os avisos pararam">{current.pushError} Ative de novo.</Notice>}
                  <EnablePushButton />
                </div>
              )}
              <div className="mt-5 border-t pt-4">
                <h3 className="mb-2 text-sm font-semibold">Quais avisos vêm para o celular</h3>
                <PushTypesForm options={Object.entries(PUSH_TEXT).filter(([k]) => k !== "info").map(([key, label]) => ({ key, label }))} selected={types} />
              </div>
            </Card>
          ) : (
            <Notice tone="info" title="Avisos no celular desligados">A empresa ainda não ligou os avisos no celular (Administração → Parâmetros).</Notice>
          )}

          <Card title="Desconectar este celular" description="Use se for trocar de aparelho. Você sai do sistema neste celular e ele deixa de aprovar e de receber avisos.">
            <ActionButton action={revokeDeviceAction.bind(null, current.id)} label="Desconectar este celular" variant="danger" className="w-full" confirm="Desconectar este celular? Você vai sair do sistema nele." redirectTo="/login" />
          </Card>
        </>
      )}

      {mine.length > 0 && (
        <Card title="Seus outros celulares">
          <ul className="divide-y">
            {mine.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{d.label}</div>
                  <div className="text-xs text-slate-500">{d.status === "active" ? `Visto em ${formatDateTime(d.lastSeenAt)}` : `Desconectado em ${formatDateTime(d.revokedAt)}`}</div>
                </div>
                {d.status === "active" ? (
                  <ActionButton action={revokeDeviceAction.bind(null, d.id)} label="Desconectar" size="sm" variant="danger" confirm={`Desconectar “${d.label}”? A sessão dele é encerrada.`} />
                ) : (
                  <Badge>Desconectado</Badge>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
