import crypto from "node:crypto";
import forge from "node-forge";

/**
 * Certificado A1 (.pfx) → chave privada e certificado em PEM, e assinatura XMLDSig "enveloped" exigida pela SEFAZ
 * (MOC 7.0, item 4.3): C14N (REC-xml-c14n-20010315), RSA-SHA1, digest SHA-1, Reference URI "#<Id>".
 *
 * O XML assinado é gerado pelo próprio ERP já em forma canônica (ver xml-nfe.ts), então a canonização do elemento
 * referenciado se resume a declarar nele o namespace herdado — a mesma saída de um C14N completo para esse XML.
 * A conferência independente (xml-crypto) fica nos testes.
 *
 * Segurança: a senha e a chave privada nunca são registradas em log nem gravadas fora do cofre.
 */

export interface SigningCredentials {
  keyPem: string;
  certPem: string;
  /** certificado do titular em Base64 (DER) para o <X509Certificate> */
  certB64: string;
  cnpj: string | null;
  validTo: Date;
}

export class CertificateError extends Error {}

const DSIG = "http://www.w3.org/2000/09/xmldsig#";
const C14N = "http://www.w3.org/TR/2001/REC-xml-c14n-20010315";

export function loadPfx(pfx: Buffer, password: string): SigningCredentials {
  let p12: forge.pkcs12.Pkcs12Pfx;
  try {
    p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(forge.util.createBuffer(pfx.toString("binary"))), false, password);
  } catch {
    throw new CertificateError("Não foi possível abrir o certificado A1: senha incorreta ou arquivo inválido.");
  }
  const certs = (p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? []).map((b) => b.cert).filter(Boolean) as forge.pki.Certificate[];
  const keyBag =
    p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag]?.[0] ?? p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag]?.[0];
  const key = keyBag?.key as forge.pki.rsa.PrivateKey | undefined;
  if (!key || !certs.length) throw new CertificateError("O arquivo .pfx não contém chave privada e certificado.");
  // certificado do titular: o que corresponde à chave privada
  const leaf = certs.find((c) => (c.publicKey as forge.pki.rsa.PublicKey).n?.equals(key.n)) ?? certs[0];
  const der = forge.asn1.toDer(forge.pki.certificateToAsn1(leaf)).getBytes();
  const cn = String(leaf.subject.getField("CN")?.value ?? "");
  return {
    keyPem: forge.pki.privateKeyToPem(key),
    certPem: forge.pki.certificateToPem(leaf),
    certB64: forge.util.encode64(der),
    cnpj: cn.match(/(\d{14})\s*$/)?.[1] ?? null,
    validTo: leaf.validity.notAfter,
  };
}

/**
 * Assina o elemento `<tag Id="id" …>` do XML (forma canônica, sem prólogo) e insere <Signature> logo depois dele,
 * como irmão — posição exigida para NF-e, eventos e inutilização.
 * `inheritedNs`: namespace padrão herdado pelo elemento (o do documento da SEFAZ).
 */
export function signXml(xml: string, tag: string, id: string, cred: SigningCredentials, inheritedNs = "http://www.portalfiscal.inf.br/nfe"): string {
  const open = xml.indexOf(`<${tag} Id="${id}"`);
  const closeTag = `</${tag}>`;
  const close = xml.indexOf(closeTag, open);
  if (open < 0 || close < 0) throw new Error(`Elemento ${tag} com Id ${id} não encontrado para assinar.`);
  const element = xml.slice(open, close + closeTag.length);
  const canonical = element.includes(" xmlns=") ? element : element.replace(`<${tag} `, `<${tag} xmlns="${inheritedNs}" `);
  const digest = crypto.createHash("sha1").update(canonical, "utf8").digest("base64");
  const signedInfoInner =
    `<CanonicalizationMethod Algorithm="${C14N}"></CanonicalizationMethod>` +
    `<SignatureMethod Algorithm="${DSIG}rsa-sha1"></SignatureMethod>` +
    `<Reference URI="#${id}"><Transforms><Transform Algorithm="${DSIG}enveloped-signature"></Transform><Transform Algorithm="${C14N}"></Transform></Transforms>` +
    `<DigestMethod Algorithm="${DSIG}sha1"></DigestMethod><DigestValue>${digest}</DigestValue></Reference>`;
  const signedInfoC14n = `<SignedInfo xmlns="${DSIG}">${signedInfoInner}</SignedInfo>`;
  const signature = crypto.sign("sha1", Buffer.from(signedInfoC14n, "utf8"), cred.keyPem).toString("base64");
  const sig =
    `<Signature xmlns="${DSIG}"><SignedInfo>${signedInfoInner}</SignedInfo>` +
    `<SignatureValue>${signature}</SignatureValue>` +
    `<KeyInfo><X509Data><X509Certificate>${cred.certB64}</X509Certificate></X509Data></KeyInfo></Signature>`;
  const at = close + closeTag.length;
  return xml.slice(0, at) + sig + xml.slice(at);
}
