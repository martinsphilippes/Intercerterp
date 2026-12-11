# Esquemas oficiais da NFS-e Padrão Nacional (v1.01)

Cópia sem alterações dos arquivos do pacote oficial
`https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/esquemas-xsd-v1.01-20260209.zip`
(baixado em 11/12/2026). Usados por `tests/nfse-nacional-unit.test.ts` para validar a DPS e o pedido de cancelamento
gerados pelo ERP com `xmllint`.

Defeito conhecido do pacote oficial: o tipo `TSSerieDPS` usa o padrão `^0{0,4}\d{1,5}$`. Em XML Schema `^` e `$`
não são âncoras (o padrão já casa a cadeia inteira), são caracteres literais — por isso validadores estritos (libxml2)
recusam qualquer série. O teste valida contra uma cópia temporária com esse único padrão corrigido para `0{0,4}\d{1,5}`;
os arquivos desta pasta continuam idênticos aos oficiais.
