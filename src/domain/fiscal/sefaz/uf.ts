/** Códigos IBGE das UFs (cUF da chave de acesso) e fuso horário legal de cada uma (dhEmi com deslocamento). */

export const UF_CODE: Record<string, string> = {
  RO: "11", AC: "12", AM: "13", RR: "14", PA: "15", AP: "16", TO: "17",
  MA: "21", PI: "22", CE: "23", RN: "24", PB: "25", PE: "26", AL: "27", SE: "28", BA: "29",
  MG: "31", ES: "32", RJ: "33", SP: "35",
  PR: "41", SC: "42", RS: "43",
  MS: "50", MT: "51", GO: "52", DF: "53",
};

export const UF_BY_CODE: Record<string, string> = Object.fromEntries(Object.entries(UF_CODE).map(([uf, c]) => [c, uf]));

/** Deslocamento em minutos (sem horário de verão, extinto em 2019). Fernando de Noronha usa PE (−03:00). */
const OFFSET_MIN: Record<string, number> = { AC: -300, AM: -240, RR: -240, RO: -240, MT: -240, MS: -240 };

export function ufOffsetMinutes(uf: string): number {
  return OFFSET_MIN[uf] ?? -180;
}

/** Data/hora no formato da NF-e (AAAA-MM-DDThh:mm:ss±hh:mm) no fuso da UF. */
export function nfeDateTime(iso: string | Date, uf: string): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  const off = ufOffsetMinutes(uf);
  const local = new Date(d.getTime() + off * 60000);
  const p = (n: number) => String(n).padStart(2, "0");
  const sign = off < 0 ? "-" : "+";
  const a = Math.abs(off);
  return `${local.getUTCFullYear()}-${p(local.getUTCMonth() + 1)}-${p(local.getUTCDate())}T${p(local.getUTCHours())}:${p(local.getUTCMinutes())}:${p(local.getUTCSeconds())}${sign}${p(Math.floor(a / 60))}:${p(a % 60)}`;
}
