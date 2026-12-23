"use client";

import { AlertTriangle } from "lucide-react";
import { Field, Input } from "@/components/ui/form";
import { NO_NOTE_MIN_REASON } from "@/domain/no-note-rules";

export interface NoNoteValue { reason: string; login: string; password: string }

export const noNoteReady = (v: NoNoteValue, canAuthorize: boolean) => v.reason.trim().length >= NO_NOTE_MIN_REASON && (canAuthorize || Boolean(v.login.trim() && v.password));

/** "Emitir NFC-e" desmarcada: motivo obrigatório e, sem a permissão, login e senha de um responsável (conferidos no servidor). */
export function NoNoteApproval({ value, canAuthorize, onChange }: { value: NoNoteValue; canAuthorize: boolean; onChange: (v: NoNoteValue) => void }) {
  return (
    <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
      <p className="font-medium text-amber-900"><AlertTriangle className="mr-1 inline size-4" />Venda sem NFC-e</p>
      <Field label="Motivo" required>
        <Input value={value.reason} maxLength={300} onChange={(e) => onChange({ ...value, reason: e.target.value })} aria-label="Motivo da venda sem NFC-e" />
      </Field>
      {!canAuthorize && (
        <>
          <p className="text-xs text-amber-900">Você não tem esta permissão. Chame um responsável para autorizar.</p>
          <div className="grid grid-cols-2 gap-2">
            <Input placeholder="Login do responsável" value={value.login} onChange={(e) => onChange({ ...value, login: e.target.value })} autoComplete="off" aria-label="Login do responsável" />
            <Input placeholder="Senha" type="password" value={value.password} onChange={(e) => onChange({ ...value, password: e.target.value })} autoComplete="new-password" aria-label="Senha do responsável" />
          </div>
        </>
      )}
      <p className="text-xs text-amber-800">Quem vendeu, quem autorizou, a hora e o motivo ficam registrados na venda.</p>
    </div>
  );
}
