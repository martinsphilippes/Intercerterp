"use client";

import { useState } from "react";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form";
import {
  addMdfeDriverAction, cancelMdfeAction, closeMdfeAction, consultMdfeAction, createMdfeAction, discardMdfeAction, issueMdfeAction, saveDriverAction, saveMdfeSettingsAction, saveVehicleAction,
  setDriverActiveAction, setVehicleActiveAction,
} from "./actions";

const UFS = ["AC", "AL", "AM", "AP", "BA", "CE", "DF", "ES", "GO", "MA", "MG", "MS", "MT", "PA", "PB", "PE", "PI", "PR", "RJ", "RN", "RO", "RR", "RS", "SC", "SE", "SP", "TO"];
const opts = (m: Record<string, string>) => Object.entries(m).map(([value, label]) => ({ value, label: `${value} — ${label}` }));

export function VehicleForm({ rodLabels, carLabels, defaultUf }: { rodLabels: Record<string, string>; carLabels: Record<string, string>; defaultUf: string }) {
  const [kind, setKind] = useState("traction");
  return (
    <ActionForm action={saveVehicleAction.bind(null, null)} resetOnSuccess className="grid gap-3 md:grid-cols-4">
      <Field label="Tipo" required>
        <Select name="kind" value={kind} onChange={(e) => setKind(e.target.value)} options={[{ value: "traction", label: "Veículo de tração (caminhão, van…)" }, { value: "trailer", label: "Reboque / semirreboque" }]} />
      </Field>
      <Field label="Placa" required hint="Ex.: ABC1D23">
        <Input name="plate" required maxLength={8} className="uppercase" />
      </Field>
      <Field label="UF de licenciamento" required>
        <Select name="uf" defaultValue={defaultUf} options={UFS.map((u) => ({ value: u, label: u }))} />
      </Field>
      <Field label="RENAVAM">
        <Input name="renavam" inputMode="numeric" maxLength={11} />
      </Field>
      <Field label="Tara (kg)" required>
        <Input name="tareKg" type="number" min={0} max={999999} required />
      </Field>
      <Field label={kind === "trailer" ? "Capacidade (kg)" : "Capacidade (kg) — opcional"} required={kind === "trailer"}>
        <Input name="capacityKg" type="number" min={0} max={999999} required={kind === "trailer"} />
      </Field>
      <Field label="Capacidade (m³) — opcional">
        <Input name="capacityM3" type="number" min={0} max={999} />
      </Field>
      <Field label="Código interno — opcional">
        <Input name="internalCode" maxLength={10} />
      </Field>
      {kind === "traction" && (
        <Field label="Tipo de rodado" required>
          <Select name="bodyType" options={opts(rodLabels)} />
        </Field>
      )}
      <Field label="Tipo de carroceria" required>
        <Select name="cargoBody" defaultValue="02" options={opts(carLabels)} />
      </Field>
      <Field label="Observação" className="md:col-span-2">
        <Input name="notes" maxLength={300} />
      </Field>
      <div className="flex items-end">
        <Button type="submit" variant="primary">Cadastrar veículo</Button>
      </div>
    </ActionForm>
  );
}

export function ActiveToggle({ kind, id, active, label }: { kind: "vehicle" | "driver"; id: string; active: boolean; label: string }) {
  const fn = kind === "vehicle" ? setVehicleActiveAction : setDriverActiveAction;
  return (
    <ActionForm action={fn.bind(null, id, !active)} confirm={active ? `Desativar ${label}? Ele deixa de aparecer para novos manifestos.` : undefined}>
      <Button type="submit" size="sm" variant={active ? "danger" : "secondary"}>{active ? "Desativar" : "Reativar"}</Button>
    </ActionForm>
  );
}

export function DriverForm() {
  return (
    <ActionForm action={saveDriverAction.bind(null, null)} resetOnSuccess className="grid gap-3 md:grid-cols-5">
      <Field label="Nome completo" required className="md:col-span-2">
        <Input name="name" required maxLength={60} />
      </Field>
      <Field label="CPF" required>
        <Input name="cpf" required inputMode="numeric" maxLength={14} />
      </Field>
      <Field label="CNH — opcional">
        <Input name="license" inputMode="numeric" maxLength={11} />
      </Field>
      <div className="flex items-end">
        <Button type="submit" variant="primary">Cadastrar motorista</Button>
      </div>
    </ActionForm>
  );
}

export function MdfeSettingsForm({ provider, series, hasCertificate }: { provider: string; series: number; hasCertificate: boolean }) {
  return (
    <ActionForm action={saveMdfeSettingsAction} className="flex flex-wrap items-end gap-3">
      <Field label="Modo de emissão">
        <Select name="provider" defaultValue={provider} options={[{ value: "simulated", label: "Simulação (sem valor fiscal)" }, { value: "sefaz", label: hasCertificate ? "SEFAZ direto — homologação" : "SEFAZ direto — falta o certificado A1", disabled: !hasCertificate }]} />
      </Field>
      <Field label="Série">
        <Input name="series" type="number" min={0} max={999} defaultValue={series} className="w-24" />
      </Field>
      <Button type="submit" size="sm">Salvar</Button>
    </ActionForm>
  );
}

interface Option {
  id: string;
  label: string;
  hint?: string;
}

export function NewMdfeForm({ nfes, vehicles, trailers, drivers, ctes = [], ciots = [], cargoTypes = {} }: { nfes: Array<Option & { uf: string | null }>; vehicles: Option[]; trailers: Option[]; drivers: Option[]; ctes?: Array<Option & { uf: string | null }>; ciots?: Array<Option & { type?: number }>; cargoTypes?: Record<number, string> }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [pickedCte, setPickedCte] = useState<string[]>([]);
  const [ciotId, setCiotId] = useState("");
  const ufs = [...new Set([...nfes.filter((n) => picked.includes(n.id)), ...ctes.filter((c) => pickedCte.includes(c.id))].map((n) => n.uf))];
  const mixed = picked.length > 0 && pickedCte.length > 0;
  return (
    <ActionForm action={createMdfeAction} className="space-y-5">
      <section>
        <h2 className="mb-2 font-semibold">1. Notas que vão no caminhão</h2>
        {nfes.length === 0 ? (
          <p className="text-sm text-slate-600">Nenhuma NF-e autorizada livre nos últimos 30 dias nesta filial.</p>
        ) : (
          <div className="max-h-80 overflow-auto rounded-lg border">
            {nfes.map((n) => (
              <label key={n.id} className="flex cursor-pointer items-start gap-2 border-b px-3 py-2 text-sm last:border-0 hover:bg-slate-50">
                <input type="checkbox" name="nfe" value={n.id} className="mt-1" onChange={(e) => setPicked((p) => (e.target.checked ? [...p, n.id] : p.filter((x) => x !== n.id)))} />
                <span>
                  {n.label}
                  {n.hint && <span className="block text-xs text-slate-500">{n.hint}</span>}
                </span>
              </label>
            ))}
          </div>
        )}
        {ctes.length > 0 && (
          <details className="mt-3 rounded-lg border p-3" open={pickedCte.length > 0}>
            <summary className="cursor-pointer text-sm font-semibold">Transportadora: usar CT-e no lugar das notas</summary>
            <div className="mt-2 max-h-60 overflow-auto rounded-lg border">
              {ctes.map((c) => (
                <label key={c.id} className="flex cursor-pointer items-start gap-2 border-b px-3 py-2 text-sm last:border-0 hover:bg-slate-50">
                  <input type="checkbox" name="cte" value={c.id} className="mt-1" onChange={(e) => setPickedCte((p) => (e.target.checked ? [...p, c.id] : p.filter((x) => x !== c.id)))} />
                  <span>
                    {c.label}
                    {c.hint && <span className="block text-xs text-slate-500">{c.hint}</span>}
                  </span>
                </label>
              ))}
            </div>
            <p className="mt-1 text-xs text-slate-500">Com CT-e o manifesto é de prestador de serviço de transporte: exige CIOT, RNTRC da empresa e seguro completo (seguradora, apólice e averbação).</p>
          </details>
        )}
        {mixed && <p className="mt-2 text-sm text-amber-700">Escolha NF-e (carga própria) ou CT-e (transportadora), não os dois.</p>}
        {ufs.length > 1 && <p className="mt-2 text-sm text-amber-700">As notas escolhidas vão para UFs diferentes ({ufs.join(", ")}): o MDF-e aceita uma UF de destino. Faça um manifesto por UF.</p>}
        <p className="mt-1 text-xs text-slate-500">Destino, valor da carga e peso vêm das notas. Se alguma nota não tiver peso bruto, informe o peso total abaixo.</p>
      </section>

      <section className="grid gap-3 md:grid-cols-3">
        <h2 className="font-semibold md:col-span-3">2. Veículo e motorista</h2>
        <Field label="Veículo de tração" required>
          <Select name="vehicleId" required placeholder="Escolha" options={vehicles.map((v) => ({ value: v.id, label: v.label }))} />
        </Field>
        <Field label="Reboques (até 3)">
          <div className="space-y-1">
            {trailers.length === 0 && <span className="text-sm text-slate-500">Nenhum reboque cadastrado.</span>}
            {trailers.map((t) => (
              <Checkbox key={t.id} name="trailerIds" value={t.id} label={t.label} />
            ))}
          </div>
        </Field>
        <Field label="Motoristas (1 a 10)" required>
          <div className="space-y-1">
            {drivers.map((d) => (
              <Checkbox key={d.id} name="driverIds" value={d.id} label={d.label} />
            ))}
          </div>
        </Field>
      </section>

      {ciots.length > 0 && (
        <section className="grid gap-3 md:grid-cols-3">
          <h2 className="font-semibold md:col-span-3">Veículo de terceiro ou transportadora: CIOT</h2>
          <Field label="CIOT da viagem" hint="Só quando o caminhão é de terceiro (TAC ou transportadora) ou o manifesto é de CT-e">
            <Select name="ciotId" value={ciotId} onChange={(e) => setCiotId(e.target.value)} placeholder="Sem CIOT — veículo próprio" options={ciots.map((c) => ({ value: c.id, label: c.label }))} />
          </Field>
          {(ciotId || pickedCte.length > 0) && (
            <>
              <Field label="Produto predominante" required={!pickedCte.length} hint={pickedCte.length ? "Em branco: o produto do primeiro CT-e" : undefined}>
                <Input name="productName" maxLength={120} required={!pickedCte.length} />
              </Field>
              <Field label="NCM do produto (opcional)">
                <Input name="productNcm" inputMode="numeric" maxLength={8} />
              </Field>
              <Field label="Tipo de carga" required={ciots.find((c) => c.id === ciotId)?.type === 3} hint="Em branco: o tipo de carga do CIOT">
                <Select name="productCargoType" placeholder="Do CIOT" options={Object.entries(cargoTypes).map(([value, label]) => ({ value, label }))} required={ciots.find((c) => c.id === ciotId)?.type === 3} />
              </Field>
              <Field label="CEP de carregamento" hint="Só se a carga não sai da filial (um único documento)">
                <Input name="productLoadZip" inputMode="numeric" maxLength={9} />
              </Field>
            </>
          )}
          <p className="text-xs text-slate-500 md:col-span-3">O proprietário do veículo, o pagamento do frete e o aviso da ANTT vêm do CIOT. A placa do veículo escolhido precisa ser a do CIOT.</p>
        </section>
      )}

      <details className="rounded-lg border p-3">
        <summary className="cursor-pointer font-semibold">3. Opcional: percurso, peso, seguro e lacres</summary>
        <div className="mt-3 grid gap-3 md:grid-cols-3">
          <Field label="UFs de percurso" hint="Só as do meio do caminho, na ordem. Ex.: MG, ES">
            <Input name="route" maxLength={80} />
          </Field>
          <Field label="Peso bruto total (kg)" hint="Só se as notas não trazem o peso">
            <Input name="weightKg" inputMode="decimal" />
          </Field>
          <Field label="Lacres" hint="Separe por vírgula">
            <Input name="seals" maxLength={300} />
          </Field>
          <Field label="Município de carregamento (IBGE)" hint="Padrão: o da filial">
            <Input name="loadingCityCode" inputMode="numeric" maxLength={7} />
          </Field>
          <Field label="Nome do município de carregamento">
            <Input name="loadingCityName" maxLength={60} />
          </Field>
          <div />
          <Field label="Seguradora">
            <Input name="insurerName" maxLength={30} />
          </Field>
          <Field label="CNPJ da seguradora">
            <Input name="insurerCnpj" inputMode="numeric" maxLength={18} />
          </Field>
          <Field label="Apólice / averbação">
            <div className="flex gap-2">
              <Input name="policy" placeholder="Apólice" maxLength={20} />
              <Input name="endorsement" placeholder="Averbação" maxLength={40} />
            </div>
          </Field>
          <Field label="Informações complementares" className="md:col-span-3">
            <Textarea name="additionalInfo" rows={2} maxLength={2000} />
          </Field>
        </div>
      </details>

      <Button type="submit" variant="primary" disabled={(picked.length === 0 && pickedCte.length === 0) || mixed || ufs.length > 1}>Criar rascunho</Button>
    </ActionForm>
  );
}

export function IssueButtons({ id, status }: { id: string; status: string }) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      {(status === "draft" || status === "rejected") && (
        <ActionForm action={issueMdfeAction.bind(null, id)} confirm="Emitir este MDF-e agora?">
          <Button type="submit" variant="primary">Emitir MDF-e</Button>
        </ActionForm>
      )}
      {(status === "unknown" || status === "rejected") && (
        <ActionForm action={consultMdfeAction.bind(null, id)}>
          <Button type="submit">Consultar na SEFAZ</Button>
        </ActionForm>
      )}
      {(status === "draft" || status === "rejected") && (
        <ActionForm action={discardMdfeAction.bind(null, id)} confirm="Descartar este rascunho? As notas voltam para a lista." className="flex items-end gap-2">
          <Input name="reason" placeholder="Motivo (opcional)" maxLength={300} className="w-48" />
          <Button type="submit" variant="danger">Descartar</Button>
        </ActionForm>
      )}
    </div>
  );
}

export function CloseForm({ id, date, uf, cityCode }: { id: string; date: string; uf: string; cityCode: string }) {
  return (
    <ActionForm action={closeMdfeAction.bind(null, id)} confirm="Encerrar o MDF-e? Faça isso quando a carga chegar ao destino." className="flex flex-wrap items-end gap-2">
      <Field label="Data">
        <Input name="date" type="date" defaultValue={date} />
      </Field>
      <Field label="UF">
        <Select name="uf" defaultValue={uf} options={UFS.map((u) => ({ value: u, label: u }))} />
      </Field>
      <Field label="Município (IBGE)">
        <Input name="cityCode" defaultValue={cityCode} inputMode="numeric" maxLength={7} className="w-28" />
      </Field>
      <Button type="submit" variant="primary">Encerrar viagem</Button>
    </ActionForm>
  );
}

export function CancelForm({ id }: { id: string }) {
  return (
    <ActionForm action={cancelMdfeAction.bind(null, id)} confirm="Cancelar o MDF-e? Só é possível em até 24 horas e se a viagem não começou." className="flex flex-wrap items-end gap-2">
      <Field label="Motivo do cancelamento (15 a 255 letras)">
        <Input name="reason" required minLength={15} maxLength={255} className="w-80" />
      </Field>
      <Button type="submit" variant="danger">Cancelar MDF-e</Button>
    </ActionForm>
  );
}

export function AddDriverForm({ id, drivers }: { id: string; drivers: Option[] }) {
  if (!drivers.length) return null;
  return (
    <ActionForm action={addMdfeDriverAction.bind(null, id)} className="flex flex-wrap items-end gap-2">
      <Field label="Incluir motorista durante a viagem">
        <Select name="driverId" options={drivers.map((d) => ({ value: d.id, label: d.label }))} />
      </Field>
      <Button type="submit">Incluir</Button>
    </ActionForm>
  );
}
