import forge from "node-forge";
import { DOMParser } from "@xmldom/xmldom";
import { SignedXml } from "xml-crypto";

/** Utilidades dos testes do caminho SEFAZ direto: AC de teste, certificado A1 (.pfx) e conferência independente. */

export interface TestPki {
  caPem: string;
  caKey: forge.pki.rsa.PrivateKey;
  caCert: forge.pki.Certificate;
}

function keypair() {
  return forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 });
}

export function makeCa(): TestPki {
  const keys = keypair();
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = "01";
  cert.validity.notBefore = new Date(Date.now() - 86400000);
  cert.validity.notAfter = new Date(Date.now() + 365 * 86400000);
  const attrs = [{ name: "commonName", value: "AC Teste Intercert" }, { name: "countryName", value: "BR" }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([{ name: "basicConstraints", cA: true }, { name: "keyUsage", keyCertSign: true, cRLSign: true }]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return { caPem: forge.pki.certificateToPem(cert), caKey: keys.privateKey, caCert: cert };
}

function issue(pki: TestPki, cn: string, ext: any[], days = 365) {
  const keys = keypair();
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = String(Math.floor(Math.random() * 1e9));
  cert.validity.notBefore = new Date(Date.now() - 86400000);
  cert.validity.notAfter = new Date(Date.now() + days * 86400000);
  cert.setSubject([{ name: "commonName", value: cn }, { name: "countryName", value: "BR" }]);
  cert.setIssuer(pki.caCert.subject.attributes);
  cert.setExtensions(ext);
  cert.sign(pki.caKey, forge.md.sha256.create());
  return { keys, cert };
}

/** Certificado do servidor falso da SEFAZ (127.0.0.1). */
export function serverCert(pki: TestPki) {
  const { keys, cert } = issue(pki, "127.0.0.1", [{ name: "subjectAltName", altNames: [{ type: 7, ip: "127.0.0.1" }] }, { name: "extKeyUsage", serverAuth: true }]);
  return { keyPem: forge.pki.privateKeyToPem(keys.privateKey), certPem: forge.pki.certificateToPem(cert) };
}

/** Certificado A1 do emitente (CN "EMPRESA:CNPJ", como na ICP-Brasil) em .pfx. */
export function emitterPfx(pki: TestPki, cnpj: string, password: string, days = 365) {
  const { keys, cert } = issue(pki, `EMPRESA TESTE LTDA:${cnpj}`, [{ name: "extKeyUsage", clientAuth: true }, { name: "keyUsage", digitalSignature: true, keyEncipherment: true }], days);
  const p12 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password, { algorithm: "3des" });
  return { pfx: Buffer.from(forge.asn1.toDer(p12).getBytes(), "binary"), certPem: forge.pki.certificateToPem(cert) };
}

/** Conferência independente da assinatura XMLDSig (xml-crypto) — não usa o código do ERP. */
export function verifySignature(xml: string, certPem: string): boolean {
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const sigs = doc.getElementsByTagNameNS("http://www.w3.org/2000/09/xmldsig#", "Signature");
  if (!sigs.length) return false;
  const sig = new SignedXml({ publicCert: certPem });
  sig.loadSignature(sigs[0] as any);
  try {
    return sig.checkSignature(xml);
  } catch {
    return false;
  }
}
