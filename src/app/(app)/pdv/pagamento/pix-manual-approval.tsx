"use client";

import { AlertTriangle } from "lucide-react";
import { Input } from "@/components/ui/form";

/**
 * Pix integrado ligado (07.13): Pix sem confirmação do provedor só com a autorização de um gerente. A credencial é
 * conferida no servidor na conclusão e o autorizador fica na auditoria.
 */
export function PixManualApproval({ value, onChange }: { value: { need: boolean; login: string; password: string }; onChange: (v: { need: boolean; login: string; password: string }) => void }) {
  return (
    <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
      <p className="font-medium text-amber-900"><AlertTriangle className="mr-1 inline size-4" />Pix sem confirmação do provedor</p>
      <p className="text-xs text-amber-900">Use a cobrança Pix do caixa. Para registrar o Pix pelo comprovante, um gerente autoriza com login e senha.</p>
      <div className="grid grid-cols-2 gap-2">
        <Input placeholder="Login do gerente" value={value.login} onChange={(e) => onChange({ ...value, login: e.target.value })} autoComplete="off" aria-label="Login do gerente" />
        <Input placeholder="Senha" type="password" value={value.password} onChange={(e) => onChange({ ...value, password: e.target.value })} autoComplete="new-password" aria-label="Senha do gerente" />
      </div>
      <p className="text-xs text-amber-800">A autorização fica registrada na venda e na auditoria.</p>
    </div>
  );
}
