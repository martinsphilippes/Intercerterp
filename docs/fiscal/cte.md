# CT-e — emissão do frete (fase 5)

Unidade **04.04**, chave do runtime `fiscal.cte_emissao`, **requer 04.05** (`fiscal.mdfe_carga_propria`). Catálogo
`2.4.0-proposta`: EXT, módulo comercial, só `retail`, **não vendável** até o teste real (fase 7). A importação de CT-e
recebido (`compras.cte`, tela `/compras/cte`) não mudou.

## Para quem é e o que faz

Empresa que **cobra frete** para levar a carga de um cliente (transportadora ou loja que presta o serviço). O CT-e é
o documento fiscal desse serviço.

1. **Transporte → CT-e**: configure o modo (Simulação ou SEFAZ direto), a série, o **RNTRC** da empresa e o ICMS
   padrão (empresas do Simples Nacional não escolhem: vai “Simples Nacional”).
2. **Novo CT-e**: escolha remetente e destinatário no cadastro de clientes (endereço com código IBGE), quem paga o
   frete (remetente = CIF, destinatário = FOB), o valor do frete (com componentes, se quiser), as chaves das NF-e da
   carga, o produto, o valor e o peso. O sistema calcula o resto: origem/destino (endereços), CFOP (5353 dentro da UF,
   6353 entre UFs), ICMS e, com a reforma tributária ligada, IBS/CBS.
3. **Emitir** → autorizado → **Imprimir DACTE** (com QR Code) e **Baixar XML**.
4. Com **Contas a receber (18.02)** ligado, a autorização **em produção** gera o **título a receber do frete** contra o
   tomador, no vencimento do rascunho. Simulação e homologação nunca geram título (não há receita real). Se a geração
   falhar (período fechado, por exemplo), o CT-e continua autorizado e a tela mostra **Gerar o título de novo**.
5. **Cancelar** em até **7 dias (168 h)** e se o CT-e não estiver num MDF-e; o título a receber é cancelado junto.

## Modos de emissão (por filial)

| Modo | O que faz | Exige |
|---|---|---|
| Simulação (padrão) | Nada sai do ERP; protocolo fictício (começa com 9); DACTE e XML marcados “SIMULAÇÃO” | RNTRC |
| SEFAZ direto — homologação | Envia ao autorizador da UF da filial com o **mesmo certificado A1 e cofre** da NF-e | RNTRC e certificado A1 |

Produção bloqueada no código (`CTE_PRODUCTION_RELEASED = false`) até a homologação real. Cada CT-e guarda o provedor
que o emitiu. Focus NFe não é usado para CT-e (contrato pedido: SEFAZ direto + Simulação).

## Fontes oficiais (nada de leiaute “adivinhado”)

| Fonte | Endereço | Uso |
|---|---|---|
| Esquemas `PL_CTe_400_NT2026.005 RTC SN_1.01.zip` | https://dfe-portal.svrs.rs.gov.br/CTE/Documentos | cópia sem alterações em `tests/fixtures/cte/xsd-4.00`; todo XML gerado é validado com `xmllint` nos testes (inclui o grupo IBSCBS da reforma) |
| MOC CT-e 4.00 — Visão Geral | portal do CT-e (cte.fazenda.gov.br) | SOAP 1.2 **sem cabeçalho** (removido na 4.00a), `cteDadosMsg`, recepção síncrona em GZip+Base64; QR Code em `infCTeSupl`; regra O06 (cancelamento em 168 h) e Q15 (não cancela com MDF-e autorizado) |
| MOC CT-e 4.00 — Anexo I | mesmo portal | leiaute, chave de acesso (cUF AAMM CNPJ 57 série número tpEmis cCT DV), regras de CFOP e indIEToma |
| Endereços dos serviços e UF → autorizador | https://www.cte.fazenda.gov.br/portal/webServices.aspx (produção) e NFePHP `sped-cte/storage/wscte_4.00_mod57.xml` (homologação; produção conferida contra o portal) — 15/12/2026 | `src/domain/transport/data/cte-webservices.json`, gerado por `scripts/transport/build-cte-endpoints.mjs` com origem e data no arquivo |

O portal de homologação (hom.cte.fazenda.gov.br) não entrega a cadeia TLS completa e os endereços de homologação
respondem 403 sem certificado de cliente (existem). Por isso a tabela de homologação veio do NFePHP, como já foi feito
na tabela da NF-e. **Conferir no teste real.**

Autorizadores: SVSP (AP, PE, RR); SVRS (AC, AL, AM, BA, CE, DF, ES, GO, MA, PA, PB, PI, RJ, RN, RO, SC, SE, TO);
próprios (MT, MS, MG, PR, RS, SP).

## Decisões técnicas

- **Escopo**: CT-e normal (`tpCTe 0`), serviço normal (`tpServ 0`), emissão normal, modal rodoviário, tomador
  remetente ou destinatário (`toma3` 0 ou 3), documentos = NF-e (`infNFe/chave`). Uma NF-e só entra em um CT-e vivo.
- **ICMS**: CST 00, 20 (base reduzida), 40/41/51 (grupo ICMS45), 90 (outros) e Simples Nacional (`ICMSSN`, obrigatório
  para CRT 1/4 e proibido para os demais). **Bloqueado**: tomador não contribuinte em prestação interestadual
  tributada (exige `ICMSUFFim`, partilha — fica para depois).
- **IBS/CBS**: calculado na emissão com o mesmo motor da NF-e (`computeItemReform`), só quando a reforma está ligada e
  a adesão vale na data de emissão; base = frete − ICMS; alíquotas de teste de 2026.
- **Cobrança** (`cobr/fat/dup`): uma duplicata com o vencimento do rascunho.
- **Número e chave estáveis**, como no MDF-e: número por **CNPJ do emitente** + ambiente + série (como a SEFAZ conta;
  filiais sem CNPJ próprio dividem a sequência), reservado uma vez; reenvio depois de rejeição usa o mesmo número.
- **Nome em homologação**: o `xNome` de remetente e destinatário vai com a literal “CTE EMITIDO EM AMBIENTE DE
  HOMOLOGACAO - SEM VALOR FISCAL” (Anexo I, regras G002/G005, rejeições 646/649). O DACTE mostra o nome real.
- **539 (mesmo número com outra chave)**: a SEFAZ devolve a chave autorizada. Se for de uma tentativa anterior deste
  CT-e (todo XML enviado fica guardado em `sentFiles`), ela volta a ser a chave do documento e a consulta recupera o
  protocolo. Se não for nossa, o número é marcado como queimado (`burnedNumbers`) e o próximo envio usa número novo.
  Sem a chave na mensagem, fica “sem resposta”.
- **XML do protocolo certo**: na autorização, o `cteProc` usa o XML enviado cujo `DigestValue` é o `digVal` do
  protocolo (evita juntar o protocolo de uma tentativa com o XML de outra).
- **Consulta e descarte esperam a transmissão** em andamento (outra aba): consultar no meio do envio daria 217 e
  liberaria um reenvio indevido. O MDF-e recebeu a mesma proteção.
- **Vencimento** que ficou para trás quando o rascunho é emitido dias depois: mantém o mesmo prazo, contado da emissão.
- **Indicador de IE** do cadastro do cliente: “isento” sem número vai como `ISENTO` (`indIEToma` 2); “não contribuinte”
  vai sem IE.
- **Chaves de NF-e**: uma por linha; os espaços do DANFE são ignorados; linha que não dá 44 dígitos é erro (nada é
  descartado em silêncio). Peso digitado no formato brasileiro (1.250,5).
- **Proteções de transmissão** (iguais às do MDF-e, `docs/fiscal/mdfe.md`): trava de envio único por tentativa
  (`src/domain/transport/claims.ts`, agora usada pelos dois), “sem resposta” gravado antes do envio, XML enviado
  guardado antes (`sentFileId`), 403 = não chegou (pode reenviar), 204 → consulta e aplica o protocolo, 539 → “sem
  resposta”, 217 na consulta → libera reenviar, evento pendente repetido com a mesma sequência e 631 aceito só nele.
- **Cancelamento**: 168 h; recusado se algum MDF-e não descartado nem cancelado (encerrado inclusive — regra Q15: só o
  cancelamento do MDF-e libera) tem a chave do CT-e. Hoje o MDF-e do ERP é de carga própria e não leva CT-e; a
  proteção passa a valer com o MDF-e de transportadora (fase 6).
- **Uma NF-e em um CT-e vivo por vez**: proteção contra cobrar o mesmo frete duas vezes. Entregas parciais e CT-e
  complementar (fora do escopo desta fase) vão exigir rever essa regra.
- **Título a receber**: a tela decide se Contas a receber está ligado; falha ao gerar ou cancelar o título não desfaz
  a autorização — fica registrada no CT-e (`titleNote`) e na auditoria.

## Ficou para depois (documentado)

- **MDF-e de transportadora a partir de CT-e** (tpEmit 1): vai para a **fase 6**, junto com o CIOT. O MOC liga esse
  MDF-e ao CIOT (regra 684), contratante, pagamento do frete, produto predominante e seguro (F52–F57, F91).
- Expedidor/recebedor, redespacho/subcontratação, CT-e complementar, de anulação e substituto, carta de correção,
  partilha do ICMS (`ICMSUFFim`), outros modais, CT-e OS.

## Segurança e LGPD

- XML completo nunca vai para a auditoria (teste confere que `<CTe`/`<infCte` não aparecem). CPF de remetente ou
  destinatário pessoa física só no XML e no DACTE (exigência do leiaute).
- Certificado e senha: os do cofre fiscal existente; nada novo. Download do XML exige permissão do Fiscal.
- Permissões próprias: `cte.issue` (montar, emitir, consultar, descartar), `cte.cancel`, `cte.configure`. Só o perfil
  Administrador recebe automaticamente.
- Auditoria: `cte.settings`, `cte.create`, `cte.issue`, `cte.discard`, `cte.cancel` e `cte.receivable` (título gerado, cancelado ou com falha).
- Módulo desligado: CT-e autorizados continuam visíveis; consultar e cancelar dentro do prazo continuam permitidos.

## Pendências (teste real — fase 7)

`docs/validacao.md` §6 (roteiro do CT-e) e `docs/pendencias-externas.md` item 25.
