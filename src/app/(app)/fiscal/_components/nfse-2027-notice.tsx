import Link from "@/components/ui/link";
import { Notice } from "@/components/ui/empty";
import { listAll } from "@/lib/db";
import type { Doc } from "@/lib/db/types";
import { featureOn } from "@/lib/server/features";
import type { SessionInfo } from "@/lib/server/session";
import { nfseReadiness } from "@/domain/fiscal/nfse-reform";
import { nfse2027NoticeOn } from "@/domain/fiscal/reform-rates";

/**
 * Aviso de IBS/CBS na nota de serviço (§88). Só aparece quando a plataforma liga o aviso, na filial que emite nota de
 * serviço em produção e ainda não está pronta. Não bloqueia nada.
 */
export async function Nfse2027Notice({ s, cfg }: { s: SessionInfo; cfg: Doc | null }) {
  if (!cfg || cfg.nfseEnabled === false || cfg.environment !== "producao" || cfg.provider === "simulated") return null;
  if (!(await nfse2027NoticeOn(s.ctx.store))) return null;
  const services = await listAll(s.ctx.store, "products", { filters: [["eq", "companyId", s.ctx.companyId], ["eq", "type", "service"]] });
  const r = await nfseReadiness(s.ctx.store, s.ctx.companyId, cfg, await featureOn(s, "reformaTributaria"), services);
  if (r.ready) return null;
  return (
    <div className="mb-4">
      <Notice tone="warn" title="A partir de 01/01/2027, sua nota de serviço pode ser recusada sem IBS e CBS">
        <p>Até 31/12/2026 o sistema nacional ainda aceita a nota sem esses dados. Para se preparar, com o contador, falta:</p>
        <ul className="ml-5 list-disc">{r.missing.map((m) => <li key={m}>{m};</li>)}</ul>
        <p>Emita primeiro uma nota de teste em homologação. <Link className="underline" href="/fiscal/configuracoes?tab=tributacao">Abrir as configurações fiscais</Link></p>
      </Notice>
    </div>
  );
}
