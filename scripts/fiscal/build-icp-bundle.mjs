#!/usr/bin/env node
/**
 * Gera src/domain/fiscal/sefaz/data/icp-brasil.ts: raízes e ACs da ICP-Brasil para verificar o certificado dos
 * servidores da SEFAZ (TLS). Só entram certificados ainda válidos.
 *
 * Uso: baixe e descompacte https://acraiz.icpbrasil.gov.br/credenciadas/CertificadosAC-ICP-Brasil/ACcompactado.zip
 * e rode: node scripts/fiscal/build-icp-bundle.mjs <pasta-descompactada> <AAAA-MM-DD>
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const [dir, date] = process.argv.slice(2);
if (!dir || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) {
  console.error("Uso: node scripts/fiscal/build-icp-bundle.mjs <pasta> <AAAA-MM-DD>");
  process.exit(1);
}
const now = Date.now();
const parts = [];
let skipped = 0;
for (const f of fs.readdirSync(dir).sort()) {
  const text = fs.readFileSync(path.join(dir, f), "utf8");
  for (const pem of text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? []) {
    const c = new crypto.X509Certificate(pem);
    if (new Date(c.validTo).getTime() < now) {
      skipped++;
      continue;
    }
    parts.push(`# ${f} — ${c.subject.replace(/\n/g, ", ")} — válido até ${new Date(c.validTo).toISOString().slice(0, 10)}\n${pem.trim()}`);
  }
}
const header = `# Cadeia ICP-Brasil (raízes e ACs) para verificar os servidores da SEFAZ.\n# Fonte: https://acraiz.icpbrasil.gov.br/credenciadas/CertificadosAC-ICP-Brasil/ACcompactado.zip — baixado em ${date}.\n# Gerado por scripts/fiscal/build-icp-bundle.mjs (${parts.length} certificados; ${skipped} vencidos descartados).\n`;
const target = path.join(process.cwd(), "src/domain/fiscal/sefaz/data/icp-brasil.ts");
const body = header + parts.join("\n") + "\n";
fs.writeFileSync(target, `// Arquivo gerado — não editar à mão.\nexport const ICP_BRASIL_PEM = ${JSON.stringify(body)};\n`);
console.log(`Gravado ${target}: ${parts.length} certificados, ${skipped} vencidos descartados.`);
