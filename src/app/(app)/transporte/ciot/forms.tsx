"use client";

import { useState } from "react";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form";
import { MoneyInput, QtyInput } from "@/components/ui/money-input";
import {
  cancelCiotAction, checkCiotCarrierAction, closeCiotAction, consultCiotAction, createCiotAction, declareCiotAction, discardCiotAction, rectifyCiotAction, saveCiotSettingsAction,
} from "./actions";

export function CiotSettingsForm({ provider, hasCertificate }: { provider: string; hasCertificate: boolean }) {
  return (
    <ActionForm action={saveCiotSettingsAction} className="flex flex-wrap items-end gap-3">
      <Field label="Modo do CIOT">
        <Select
          name="provider"
          defaultValue={provider}
          options={[
            { value: "simulated", label: "Simulação (sem valor legal)" },
            { value: "antt", label: hasCertificate ? "ANTT direto — homologação" : "ANTT direto — falta o certificado A1", disabled: !hasCertificate },
            { value: "ipef", label: "Instituição de pagamento (IPEF) — ainda não contratada", disabled: true },
          ]}
        />
      </Field>
      <Button type="submit" size="sm">Salvar</Button>
    </ActionForm>
  );
}

function RouteRows({ count, withKm = true, withTrips = false }: { count: number; withKm?: boolean; withTrips?: boolean }) {
  return (
    <div className="space-y-2">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex flex-wrap gap-2">
          <Input name="rOrigin" placeholder="Origem (IBGE, 7 dígitos)" inputMode="numeric" maxLength={7} className="w-44" />
          <Input name="rDest" placeholder="Destino (IBGE, 7 dígitos)" inputMode="numeric" maxLength={7} className="w-44" />
          {withKm && <Input name="rKm" placeholder="Distância (km)" inputMode="numeric" className="w-32" />}
          {withTrips && <Input name="rTrips" placeholder="Viagens" inputMode="numeric" className="w-24" />}
        </div>
      ))}
    </div>
  );
}

export function NewCiotForm({ provider, cargoTypes, paymentTypes }: { provider: string; cargoTypes: Record<number, string>; paymentTypes: Record<number, string> }) {
  const [type, setType] = useState("1");
  const [payType, setPayType] = useState("6");
  const [vehicles, setVehicles] = useState(1);
  const [contingency, setContingency] = useState(false);
  const agreg = type === "3";
  return (
    <ActionForm action={createCiotAction} className="space-y-5">
      <section className="grid gap-3 md:grid-cols-3">
        <h2 className="font-semibold md:col-span-3">1. Tipo da operação</h2>
        <Field label="Tipo" required>
          <Select name="type" value={type} onChange={(e) => setType(e.target.value)} options={[{ value: "1", label: "Carga lotação (uma carga, um destino)" }, { value: "2", label: "Carga fracionada (vários contratantes)" }, { value: "3", label: "TAC-agregado (período de 10 a 30 dias)" }]} />
        </Field>
        {provider === "antt" && (
          <Field label="Código da operação (12 dígitos)" required hint="Gerado pelo programa oficial da ANTT">
            <Input name="operationId" inputMode="numeric" maxLength={12} required />
          </Field>
        )}
      </section>

      <section className="grid gap-3 md:grid-cols-3">
        <h2 className="font-semibold md:col-span-3">2. Quem faz o transporte (contratado)</h2>
        <Field label="CPF/CNPJ do contratado" required>
          <Input name="contractedDoc" inputMode="numeric" maxLength={18} required />
        </Field>
        <Field label="RNTRC do contratado" required hint="8 ou 9 dígitos">
          <Input name="contractedRntrc" inputMode="numeric" maxLength={9} required />
        </Field>
        <Field label="Nome do contratado">
          <Input name="contractedName" maxLength={120} />
        </Field>
        <Field label="Contratante (CPF/CNPJ)" hint="Em branco: a própria empresa">
          <Input name="contractorDoc" inputMode="numeric" maxLength={18} />
        </Field>
        {!agreg && (
          <Field label="Destinatário da carga (CPF/CNPJ)">
            <Input name="recipientDoc" inputMode="numeric" maxLength={18} />
          </Field>
        )}
      </section>

      <section className="grid gap-3 md:grid-cols-3">
        <h2 className="font-semibold md:col-span-3">3. Frete e datas</h2>
        <Field label="Valor do frete" required>
          <MoneyInput name="freight" required />
        </Field>
        {!agreg && (
          <Field label="Início da viagem" required>
            <Input name="tripStart" type="date" required />
          </Field>
        )}
        <Field label={agreg ? "Fim do período" : "Fim da viagem"} required>
          <Input name="tripEnd" type="date" required />
        </Field>
      </section>

      <section className="space-y-2">
        <h2 className="font-semibold">4. Veículos (até 5)</h2>
        {Array.from({ length: vehicles }, (_, i) => (
          <div key={i} className="flex flex-wrap gap-2">
            <Input name="vPlate" placeholder="Placa" maxLength={8} className="w-32 uppercase" required={i === 0} />
            <Input name="vAxles" placeholder="Eixos" inputMode="numeric" className="w-24" />
            <Select name="vKind" defaultValue={i === 0 ? "automotor" : "implemento"} options={[{ value: "automotor", label: "Caminhão / cavalo" }, { value: "implemento", label: "Reboque / semirreboque" }]} className="w-56" />
          </div>
        ))}
        {vehicles < 5 && <Button type="button" size="sm" onClick={() => setVehicles((v) => v + 1)}>Mais um veículo</Button>}
      </section>

      {!agreg && (
        <section className="space-y-3">
          <h2 className="font-semibold">5. Origem, destino e carga</h2>
          <RouteRows count={1} />
          <div className="grid gap-3 md:grid-cols-3">
            <Field label="Natureza da carga (4 dígitos)">
              <Input name="natureCode" inputMode="numeric" maxLength={4} />
            </Field>
            <Field label="Tipo de carga" required>
              <Select name="cargoType" defaultValue="5" options={Object.entries(cargoTypes).map(([value, label]) => ({ value, label }))} />
            </Field>
            <Field label="Peso da carga (kg)">
              <QtyInput name="weightMilli" defaultValue={0} decimals={3} ariaLabel="Peso da carga em kg" />
            </Field>
            {type === "2" && (
              <Field label="CPF/CNPJ dos contratantes da carga" hint="Separe por vírgula" className="md:col-span-3">
                <Input name="fracContractors" maxLength={2000} />
              </Field>
            )}
          </div>
          {type === "1" && (
            <div className="flex flex-wrap gap-4">
              <Checkbox name="highPerformance" label="Alto desempenho" />
              <Checkbox name="emptyReturn" label="Retorno vazio" />
              <Checkbox name="composition" label="Composição veicular" />
            </div>
          )}
        </section>
      )}

      <section className="grid gap-3 md:grid-cols-3">
        <h2 className="font-semibold md:col-span-3">{agreg ? "5" : "6"}. Pagamento do frete (à vista)</h2>
        <Field label="Forma" required>
          <Select name="payType" value={payType} onChange={(e) => setPayType(e.target.value)} options={Object.entries(paymentTypes).filter(([k]) => k !== "1").map(([value, label]) => ({ value, label }))} />
        </Field>
        <Field label="CPF/CNPJ de quem recebe" hint="Em branco: o contratado">
          <Input name="payDoc" inputMode="numeric" maxLength={18} />
        </Field>
        {payType === "6" && (
          <Field label="Chave Pix" required>
            <Input name="payPix" maxLength={77} required />
          </Field>
        )}
        {["2", "3", "4"].includes(payType) && (
          <Field label="Banco / agência / conta" required>
            <div className="flex gap-2">
              <Input name="payBank" placeholder="Banco" inputMode="numeric" maxLength={3} className="w-20" required />
              <Input name="payAgency" placeholder="Agência" maxLength={10} className="w-24" required />
              <Input name="payAccount" placeholder="Conta" maxLength={20} required />
            </div>
          </Field>
        )}
        <p className="text-xs text-slate-500 md:col-span-3">Os dados de pagamento não aparecem na auditoria.</p>
      </section>

      <details className="rounded-lg border p-3">
        <summary className="cursor-pointer font-semibold">Opcional: contingência e observações</summary>
        <div className="mt-3 grid gap-3 md:grid-cols-3">
          <Checkbox name="contingency" checked={contingency} onChange={(e) => setContingency(e.target.checked)} label="A viagem começou sem a ANTT (contingência)" className="md:col-span-3" />
          {contingency && (
            <>
              <Field label="Quando a operação começou" required>
                <Input name="declaredAt" type="datetime-local" required />
              </Field>
              <Field label="Justificativa" required className="md:col-span-2">
                <Input name="contingencyReason" maxLength={255} required />
              </Field>
            </>
          )}
          <Field label="Observações internas" className="md:col-span-3">
            <Textarea name="notes" rows={2} maxLength={1000} />
          </Field>
        </div>
      </details>

      <Button type="submit" variant="primary">Criar rascunho</Button>
    </ActionForm>
  );
}

export function CiotButtons({ id, status, canIssue }: { id: string; status: string; canIssue: boolean }) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      {canIssue && (status === "draft" || status === "rejected") && (
        <ActionForm action={declareCiotAction.bind(null, id)} confirm="Declarar este CIOT na ANTT agora?">
          <Button type="submit" variant="primary">Declarar na ANTT</Button>
        </ActionForm>
      )}
      {canIssue && (status === "draft" || status === "rejected") && (
        <ActionForm action={checkCiotCarrierAction.bind(null, id)}>
          <Button type="submit">Consultar transportador</Button>
        </ActionForm>
      )}
      {canIssue && ["unknown", "rejected"].includes(status) && (
        <ActionForm action={consultCiotAction.bind(null, id)}>
          <Button type="submit">Consultar na ANTT</Button>
        </ActionForm>
      )}
      {canIssue && (status === "draft" || status === "rejected") && (
        <ActionForm action={discardCiotAction.bind(null, id)} confirm="Descartar este rascunho?" className="flex items-end gap-2">
          <Input name="reason" placeholder="Motivo (opcional)" maxLength={300} className="w-48" />
          <Button type="submit" variant="danger">Descartar</Button>
        </ActionForm>
      )}
    </div>
  );
}

export function CiotCancelForm({ id }: { id: string }) {
  return (
    <ActionForm action={cancelCiotAction.bind(null, id)} confirm="Cancelar o CIOT na ANTT? Não dá para desfazer." className="flex flex-wrap items-end gap-2">
      <Field label="Motivo do cancelamento (15 a 500 letras)">
        <Input name="reason" required minLength={15} maxLength={500} className="w-80" />
      </Field>
      <Button type="submit" variant="danger">Cancelar CIOT</Button>
    </ActionForm>
  );
}

export function CiotRectifyForm({ id, type }: { id: string; type: number }) {
  return (
    <ActionForm action={rectifyCiotAction.bind(null, id)} confirm="Enviar a retificação para a ANTT?" className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Novo valor do frete (opcional)">
          <MoneyInput name="freight" defaultValue={null} />
        </Field>
        {type === 3 && (
          <Field label="Novo fim do período" required>
            <Input name="tripEnd" type="date" required />
          </Field>
        )}
      </div>
      {type === 3 && (
        <Field label="Origem e destino do período">
          <RouteRows count={2} withKm={false} />
        </Field>
      )}
      <Button type="submit">Retificar</Button>
    </ActionForm>
  );
}

export function CiotCloseForm({ id, type }: { id: string; type: number }) {
  return (
    <ActionForm action={closeCiotAction.bind(null, id)} confirm="Encerrar o CIOT na ANTT?" className="space-y-3">
      {type === 1 && (
        <Field label="Peso total transportado (kg)" required>
          <QtyInput name="weightMilli" defaultValue={0} decimals={3} ariaLabel="Peso total em kg" />
        </Field>
      )}
      {type === 3 && (
        <Field label="Viagens feitas no período" required>
          <RouteRows count={3} withTrips />
        </Field>
      )}
      <Button type="submit">Encerrar CIOT</Button>
    </ActionForm>
  );
}
