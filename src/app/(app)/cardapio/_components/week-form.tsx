"use client";

import { useState } from "react";
import { Plus, X } from "lucide-react";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { inputClass } from "@/components/ui/form";
import { cn } from "@/components/ui/cn";
import { saveFoodScheduleAction } from "../actions";

interface Shift { day: number; from: string; to: string }
const DAYS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];

/** Horário da semana: vários turnos por dia; fim menor que o início passa da meia-noite. */
export function WeekForm({ ownerType, ownerId, branchId, week, emptyText }: { ownerType: "store" | "category" | "item"; ownerId?: string; branchId?: string; week: Shift[]; emptyText: string }) {
  const [shifts, setShifts] = useState<Array<Shift & { k: number }>>(week.map((s, k) => ({ ...s, k })));
  const add = (day: number) => setShifts((l) => [...l, { day, from: "18:00", to: "23:00", k: Math.max(0, ...l.map((x) => x.k)) + 1 }]);
  const set = (k: number, patch: Partial<Shift>) => setShifts((l) => l.map((s) => (s.k === k ? { ...s, ...patch } : s)));
  const copy = (day: number) => setShifts((l) => {
    const src = l.filter((s) => s.day === day);
    let k = Math.max(0, ...l.map((x) => x.k));
    return DAYS.flatMap((_, d) => (d === day ? src : src.map((s) => ({ ...s, day: d, k: ++k }))));
  });
  return (
    <ActionForm action={saveFoodScheduleAction}>
      <input type="hidden" name="ownerType" value={ownerType} />
      {ownerId && <input type="hidden" name="ownerId" value={ownerId} />}
      {branchId && <input type="hidden" name="branchId" value={branchId} />}
      <input type="hidden" name="week" value={JSON.stringify(shifts.map(({ day, from, to }) => ({ day, from, to })))} />
      <ul className="divide-y divide-line">
        {DAYS.map((name, day) => {
          const mine = shifts.filter((s) => s.day === day);
          return (
            <li key={day} className="flex flex-wrap items-center gap-2 py-2">
              <span className="w-20 text-sm font-medium text-ink">{name}</span>
              {!mine.length && <span className="text-sm text-slate-500">{shifts.length ? "Fechado" : emptyText}</span>}
              {mine.map((s) => (
                <span key={s.k} className="flex flex-wrap items-center gap-1 rounded-md border border-line px-2 py-1">
                  <input type="time" aria-label={`${name}: início`} value={s.from} onChange={(e) => set(s.k, { from: e.target.value })} className={cn(inputClass, "h-8 w-26 px-1.5")} />
                  <span className="text-sm text-slate-500">às</span>
                  <input type="time" aria-label={`${name}: fim`} value={s.to} onChange={(e) => set(s.k, { to: e.target.value })} className={cn(inputClass, "h-8 w-26 px-1.5")} />
                  {s.from && s.to && s.to <= s.from && <span className="whitespace-nowrap text-xs text-amber-700">{s.to === s.from ? "24 h" : "do dia seguinte"}</span>}
                  <button type="button" aria-label={`Tirar horário de ${name}`} onClick={() => setShifts((l) => l.filter((x) => x.k !== s.k))} className="focus-ring rounded p-1 text-slate-500 hover:bg-slate-100"><X className="size-4" /></button>
                </span>
              ))}
              <Button type="button" size="sm" variant="ghost" onClick={() => add(day)}><Plus className="size-4" /> Horário</Button>
              {mine.length > 0 && <Button type="button" size="sm" variant="ghost" onClick={() => copy(day)}>Copiar para todos os dias</Button>}
            </li>
          );
        })}
      </ul>
      <div className="mt-3"><Button type="submit" variant="primary">Salvar horário</Button></div>
    </ActionForm>
  );
}
