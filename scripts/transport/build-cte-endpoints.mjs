#!/usr/bin/env node
/**
 * Gera src/domain/transport/data/cte-webservices.json (endereços do CT-e 4.00 por autorizador e ambiente).
 *
 * Fontes:
 *  - Produção: Portal Nacional do CT-e, "Relação de Serviços Web" (https://www.cte.fazenda.gov.br/portal/webServices.aspx),
 *    que também diz qual autorizador atende cada UF (SVRS, SVSP ou SEFAZ própria);
 *  - Homologação: NFePHP sped-cte (storage/wscte_4.00_mod57.xml), porque a página de homologação do portal
 *    (hom.cte.fazenda.gov.br) não publica a cadeia de certificados completa. Cada endereço de produção do NFePHP é
 *    conferido contra o portal; divergência interrompe a geração.
 *
 * Uso: node scripts/transport/build-cte-endpoints.mjs [portal.html wscte_4.00_mod57.xml]
 * (com os dois arquivos já baixados — por exemplo com curl — quando o fetch do Node não passa pelo proxy da rede).
 */
import fs from "node:fs";

const PORTAL = "https://www.cte.fazenda.gov.br/portal/webServices.aspx";
const NFEPHP = "https://raw.githubusercontent.com/nfephp-org/sped-cte/master/storage/wscte_4.00_mod57.xml";
const OUT = new URL("../../src/domain/transport/data/cte-webservices.json", import.meta.url);
const SERVICES = { CteRecepcao: "CTeRecepcaoSincV4", CteConsultaProtocolo: "CTeConsultaV4", CteRecepcaoEvento: "CTeRecepcaoEventoV4", CteStatusServico: "CTeStatusServicoV4" };

const text = async (u) => {
  const r = await fetch(u);
  if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`);
  return r.text();
};
const [portalFile, nfephpFile] = process.argv.slice(2);
const portal = (portalFile ? fs.readFileSync(portalFile, "utf8") : await text(PORTAL)).replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
const xml = nfephpFile ? fs.readFileSync(nfephpFile, "utf8") : await text(NFEPHP);

const authorizers = {};
const svsp = portal.match(/Estados que utilizam a SVSP[^:]*:\s*([A-Z, ]+?)\s+Estados/)?.[1];
const svrs = portal.match(/Estados que utilizam a SVRS[^:]*:\s*([A-Z, ]+?)\s+Autorizadores/)?.[1];
if (!svsp || !svrs) throw new Error("Lista de UFs por autorizador não encontrada no portal.");
for (const uf of svsp.split(/[,\s]+/).filter(Boolean)) authorizers[uf] = "SVSP";
for (const uf of svrs.split(/[,\s]+/).filter(Boolean)) authorizers[uf] = "SVRS";
for (const uf of ["MT", "MS", "MG", "PR", "RS", "SP"]) authorizers[uf] = uf;

const services = {};
for (const block of xml.split("<UF>").slice(1)) {
  const sigla = block.match(/<sigla>([A-Z]+)<\/sigla>/)?.[1];
  if (!sigla || sigla === "AN") continue;
  for (const env of ["homologacao", "producao"]) {
    const part = block.match(new RegExp(`<${env}>([\\s\\S]*?)</${env}>`))?.[1] ?? "";
    for (const [tag, op] of Object.entries(SERVICES)) {
      const m = part.match(new RegExp(`<${tag} method='([^']+)' operation='([^']+)' version='([^']+)'>([^<]+)</${tag}>`));
      if (!m) throw new Error(`${sigla}/${env}: ${tag} ausente no NFePHP.`);
      if (m[2] !== op) throw new Error(`${sigla}/${env}: operação ${m[2]} ≠ ${op}.`);
      const url = m[4].trim();
      if (env === "producao" && !portal.includes(url.replace(/\?wsdl$/i, ""))) throw new Error(`${sigla}: endereço de produção ${url} não confere com o portal.`);
      ((services[sigla] ??= {})[env] ??= {})[op] = { url, method: m[1], version: m[3] };
    }
    // endereço do QR Code do DACTE (infCTeSupl/qrCodCTe)
    const qr = part.match(/<QRCode [^>]*>([^<]+)<\/QRCode>/)?.[1]?.trim();
    if (!qr) throw new Error(`${sigla}/${env}: endereço do QR Code ausente no NFePHP.`);
    if (env === "producao" && portal.includes(`(${sigla}) Serviço Versão URL qrcode`) && !portal.includes(qr)) throw new Error(`${sigla}: QR Code ${qr} não confere com o portal.`);
    services[sigla][env].qrCode = qr;
  }
}
const date = new Date().toISOString().slice(0, 10);
const out = {
  _source: `Produção e UF→autorizador: Portal Nacional do CT-e (${PORTAL}); homologação: NFePHP sped-cte storage/wscte_4.00_mod57.xml (produção conferida contra o portal).`,
  _date: date,
  authorizers,
  services,
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
console.log(`gravado ${OUT.pathname} (${Object.keys(services).length} autorizadores, ${Object.keys(authorizers).length} UFs)`);
