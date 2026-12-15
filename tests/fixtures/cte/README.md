# Esquemas oficiais do CT-e 4.00

Cópia sem alterações do pacote oficial `PL_CTe_400_NT2026.005 RTC SN_1.01.zip`, baixado em 15/12/2026 do Portal DF-e
da SVRS:
`https://dfe-portal.svrs.rs.gov.br/CTE/DownloadArquivoEstatico/?sistema=CTE&tipoArquivo=2&nomeArquivo=PL_CTe_400_NT2026.005%20RTC%20SN_1.01.zip`
(página oficial: https://dfe-portal.svrs.rs.gov.br/CTE/Documentos).

Usados por `tests/cte.test.ts` para validar com `xmllint` o que o ERP gera: o CT-e (`cte_v4.00.xsd`, com o modal
rodoviário `cteModalRodoviario_v4.00.xsd` conferido à parte), o evento de cancelamento, a consulta, o status e os
arquivos `cteProc` e `procEventoCTe`. Fontes completas e regras usadas: `docs/fiscal/cte.md`.
