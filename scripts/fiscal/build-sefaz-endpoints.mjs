#!/usr/bin/env node
/**
 * Gera src/domain/fiscal/sefaz/data/webservices.json a partir das tabelas de web services da NF-e/NFC-e 4.00.
 *
 * Uso: node scripts/fiscal/build-sefaz-endpoints.mjs <pasta-com-os-arquivos> "<fonte>" <data-AAAA-MM-DD>
 * A pasta deve ter wsnfe_4.00_mod55.xml, wsnfe_4.00_mod65.xml e autorizadores.json (formato do projeto NFePHP,
 * https://github.com/nfephp-org/sped-nfe/tree/master/storage). Confira sempre com o Portal Nacional da NF-e
 * (https://www.nfe.fazenda.gov.br/portal/WebServices.aspx) antes de publicar: a SEFAZ muda endereços por nota técnica.
 */
import fs from "node:fs";
import path from "node:path";
import { XMLParser } from "fast-xml-parser";

const [dir, source, date] = process.argv.slice(2);
if (!dir || !source || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) {
  console.error('Uso: node scripts/fiscal/build-sefaz-endpoints.mjs <pasta> "<fonte>" <AAAA-MM-DD>');
  process.exit(1);
}
const SERVICES = ["NfeAutorizacao", "NfeRetAutorizacao", "NfeConsultaProtocolo", "NfeStatusServico", "RecepcaoEvento", "NfeInutilizacao"];
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "" });

function read(model) {
  const xml = fs.readFileSync(path.join(dir, `wsnfe_4.00_mod${model}.xml`), "utf8");
  const ufs = [].concat(parser.parse(xml).WS.UF);
  const out = {};
  for (const u of ufs) {
    const entry = {};
    for (const env of ["homologacao", "producao"]) {
      const e = u[env];
      if (!e) continue;
      const svc = {};
      for (const s of SERVICES) {
        const v = e[s];
        const url = typeof v === "string" ? v : v?.["#text"];
        if (url && /^https:\/\//.test(url.trim())) svc[s] = { url: url.trim(), operation: v.operation, method: v.method, version: v.version };
      }
      if (Object.keys(svc).length) entry[env] = svc;
    }
    if (Object.keys(entry).length) out[u.sigla] = entry;
  }
  return out;
}

const auth = JSON.parse(fs.readFileSync(path.join(dir, "autorizadores.json"), "utf8"));
const pick = (m) => Object.fromEntries(Object.entries(auth[m]).filter(([k]) => /^[A-Z]{2}$/.test(k) && k !== "AN"));
const data = {
  _source: source,
  _date: date,
  _notice: "Conferir com o Portal Nacional da NF-e antes de cada publicação. Gerado por scripts/fiscal/build-sefaz-endpoints.mjs.",
  authorizers: { "55": pick("55"), "65": pick("65") },
  services: { "55": read("55"), "65": read("65") },
};
const target = path.join(process.cwd(), "src/domain/fiscal/sefaz/data/webservices.json");
fs.writeFileSync(target, JSON.stringify(data, null, 2) + "\n");
console.log(`Gravado ${target}: ${Object.keys(data.services["55"]).length} autorizadores NF-e, ${Object.keys(data.services["65"]).length} NFC-e.`);
