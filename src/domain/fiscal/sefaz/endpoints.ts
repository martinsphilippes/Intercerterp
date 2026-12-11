import data from "./data/webservices.json";

/**
 * Endereços dos web services da NF-e/NFC-e 4.00 por autorizador e ambiente. Os dados ficam em
 * `data/webservices.json` (fonte e data no próprio arquivo), gerado por `scripts/fiscal/build-sefaz-endpoints.mjs`.
 */

export type SefazService = "NfeAutorizacao" | "NfeRetAutorizacao" | "NfeConsultaProtocolo" | "NfeStatusServico" | "RecepcaoEvento" | "NfeInutilizacao";
export type SefazEnvironment = "homologacao" | "producao";

export interface Endpoint {
  url: string;
  operation: string;
  method: string;
  version: string;
  authorizer: string;
}

type Table = Record<string, Partial<Record<SefazEnvironment, Partial<Record<SefazService, { url: string; operation: string; method: string; version: string }>>>>>;

export const WEBSERVICES_SOURCE = { source: data._source, date: data._date };

/** Autorizador da UF: SEFAZ própria, SVRS ou SVAN. Contingência: SVC-AN ou SVC-RS conforme a UF (NT 2013.007). */
export function authorizerFor(model: "55" | "65", uf: string, opts: { svc?: boolean } = {}): string {
  const map = (data.authorizers as Record<string, Record<string, string>>)[model];
  const a = map[uf];
  if (!a) throw new Error(`UF ${uf} sem autorizador de ${model === "55" ? "NF-e" : "NFC-e"} na tabela de web services.`);
  if (opts.svc && model === "55") return SVC_RS_UFS.has(uf) ? "SVCRS" : "SVCAN";
  return a;
}

/** UFs atendidas pela SVC-RS na contingência; as demais usam a SVC-AN (mesma fonte da tabela de endereços). */
const SVC_RS_UFS = new Set(["AM", "BA", "GO", "MA", "MS", "MT", "PE", "PR"]);

export function endpointFor(model: "55" | "65", uf: string, env: SefazEnvironment, service: SefazService, opts: { svc?: boolean } = {}): Endpoint {
  const authorizer = authorizerFor(model, uf, opts);
  const table = (data.services as Record<string, Table>)[model];
  const e = table[authorizer]?.[env]?.[service];
  if (!e) throw new Error(`Serviço ${service} não encontrado para ${authorizer} (${env}).`);
  return { ...e, authorizer };
}

export function allEndpoints(): Array<Endpoint & { model: string; env: string; service: string }> {
  const out: Array<Endpoint & { model: string; env: string; service: string }> = [];
  for (const [model, table] of Object.entries(data.services as Record<string, Table>))
    for (const [authorizer, envs] of Object.entries(table))
      for (const [env, svcs] of Object.entries(envs ?? {}))
        for (const [service, e] of Object.entries(svcs ?? {})) out.push({ ...(e as any), authorizer, model, env, service });
  return out;
}
