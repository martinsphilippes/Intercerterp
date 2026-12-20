import { TEST_BLOCKS, TEST_PREREQUISITES, type TestStep } from "@/domain/release/test-list";

/**
 * Lista do teste final (etapa 10). Só texto e leitura: não marca nenhum teste como aprovado e não muda o catálogo.
 * Cada bloco abre e fecha (sem script), para caber no celular.
 */
function Step({ step }: { step: TestStep }) {
  return (
    <li className="rounded-lg border border-line p-3">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-semibold">{step.code}.</span>
        <span className="font-medium">{step.title}</span>
        <span className="text-xs text-slate-500">Libera: {step.releases.join(", ")}</span>
      </div>
      <p className="mt-2 text-xs font-semibold uppercase text-slate-500">O que fazer</p>
      <ol className="list-decimal space-y-0.5 pl-5 text-sm">
        {step.todo.map((t) => <li key={t}>{t}</li>)}
      </ol>
      <p className="mt-2 text-xs font-semibold uppercase text-slate-500">O que deve aparecer</p>
      <ul className="list-disc space-y-0.5 pl-5 text-sm">
        {step.expect.map((t) => <li key={t}>{t}</li>)}
      </ul>
      {step.notes && step.notes.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs text-slate-600">
          {step.notes.map((t) => <li key={t}>Atenção: {t}</li>)}
        </ul>
      )}
    </li>
  );
}

export function TestList() {
  return (
    <section className="mt-8" aria-labelledby="lista-teste-final">
      <h2 id="lista-teste-final" className="text-lg font-semibold">Lista do teste final (na ordem recomendada)</h2>
      <p className="mt-1 text-sm text-slate-600">
        Só para seguir no dia do teste: esta lista não marca nada como aprovado. Anote o resultado de cada teste (passou, ou o que apareceu na tela) e
        mande para o responsável pelo sistema. Os blocos sem NFC-e vêm primeiro; o C2 antes da NFC-e; a NFC-e (A13 a A17) por último, com a loja fechada.
      </p>
      <details className="mt-3 rounded-xl border bg-white p-4">
        <summary className="cursor-pointer font-semibold">O que providenciar antes (nada pelo chat)</summary>
        <div className="mt-3 space-y-3">
          {TEST_PREREQUISITES.map((g) => (
            <div key={g.title}>
              <h3 className="text-sm font-semibold">{g.title}</h3>
              <ul className="list-disc pl-5 text-sm">
                {g.items.map((i) => <li key={i}>{i}</li>)}
              </ul>
            </div>
          ))}
        </div>
      </details>
      {TEST_BLOCKS.map((b) => (
        <details key={b.key} className="mt-3 rounded-xl border bg-white p-4">
          <summary className="cursor-pointer font-semibold">
            {b.title} <span className="font-normal text-slate-500">({b.steps.map((s) => s.code).join(", ")})</span>
          </summary>
          {b.warnings && b.warnings.length > 0 && (
            <div className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
              <p className="font-semibold">Aviso</p>
              <ul className="list-disc pl-5">
                {b.warnings.map((w) => <li key={w}>{w}</li>)}
              </ul>
            </div>
          )}
          {b.setup && b.setup.length > 0 && (
            <div className="mt-3">
              <p className="text-xs font-semibold uppercase text-slate-500">Preparo, uma vez só</p>
              <ol className="list-decimal pl-5 text-sm">
                {b.setup.map((t) => <li key={t}>{t}</li>)}
              </ol>
            </div>
          )}
          <ol className="mt-3 space-y-3">
            {b.steps.map((s) => <Step key={s.code} step={s} />)}
          </ol>
          {b.outcome && <p className="mt-3 text-sm text-slate-700">Depois do bloco aprovado: {b.outcome}</p>}
        </details>
      ))}
    </section>
  );
}
