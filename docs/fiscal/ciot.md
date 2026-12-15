# CIOT — operação de transporte na ANTT (fase 6)

Unidade **04.27** “Geração de CIOT”, chave do runtime `fiscal.ciot`, **requer 04.05** (`fiscal.mdfe_carga_propria`).
Catálogo `2.5.0-proposta`: EXT, função opcional, só `retail`, **não vendável** até o teste real (fase 7).

## Para quem é e o que faz

O **CIOT** (Código Identificador da Operação de Transporte) é o registro, na ANTT, de cada frete contratado de um
caminhoneiro autônomo (TAC) ou de uma transportadora (ETC/CTC). É obrigatório quando a empresa paga alguém para levar
a carga. Desde a NT 2026.001 do MDF-e, o manifesto do transporte contratado é **rejeitado sem o CIOT** (regra 684).

1. **Transporte → CIOT**: escolha o modo da filial (Simulação ou ANTT direto). “Instituição de pagamento (IPEF)”
   aparece desligada: nenhuma foi contratada.
2. **Novo CIOT**: tipo (carga lotação, carga fracionada ou TAC-agregado), contratado (CPF/CNPJ, RNTRC e nome),
   frete, datas, veículos, origem e destino, carga e forma de pagamento (Pix ou conta). O sistema confere as regras
   da ANTT antes de gravar.
3. **Declarar na ANTT**: o sistema consulta o transportador (tipo TAC/ETC/CTC e RNTRC ativo) e declara. A resposta
   traz o CIOT (12 dígitos), o código verificador (4) e o **aviso ao transportador** — imprimir e entregar ao
   motorista; o aviso também sai nas informações complementares do MDF-e.
4. **Depois**: consultar, retificar (fracionada e TAC-agregado), encerrar (lotação com o peso total; TAC-agregado com
   as viagens) e cancelar (até 24 h depois do início da viagem, e só se nenhum MDF-e vivo usar o CIOT).
5. **No MDF-e**: escolha o CIOT. Com veículo de terceiro, o manifesto sai com o proprietário do veículo (`prop`), o
   tipo do transportador (`tpTransp`), o grupo da ANTT (`infCIOT`, contratante e pagamento do frete) e o produto
   predominante. Com CT-e (transportadora, `tpEmit 1`), o CIOT é obrigatório.

## Modos (por filial)

| Modo | O que faz | Valor legal |
|---|---|---|
| Simulação (padrão) | Gera código começando com `9999`, sem sair do servidor | Nenhum — rotulado em tela, lista e MDF-e |
| ANTT direto | REST JSON com TLS mútuo e o certificado A1 do cofre fiscal, **só homologação** (`CIOT_PRODUCTION_RELEASED = false`) | Teste |
| IPEF | Apenas o contrato (`CiotProvider`); a configuração recusa até a escolha de uma IPEF | — |

Cada CIOT guarda o modo (`provider`) e o ambiente com que foi criado; mudar a configuração não muda os já declarados.

## Fontes oficiais (nada de leiaute “adivinhado”)

| Fonte | Endereço | Uso |
|---|---|---|
| DCS PEF v1.2 (18/05/2026) — “Serviços PEF, Versão Piso Mínimo de Frete” | https://www.gov.br/antt/pt-br/assuntos/cargas/ciot-para-todos-1/dcs_pef_v1-2.pdf (página “documentos técnicos / piso mínimo CIOT”), baixado em 15/12/2026 | serviços, campos, regras B1–B126, códigos de retorno (110/111 sucesso), endereços |
| Endereços dos serviços | mesmo documento, seção “Endereços dos WebServices” | `src/domain/transport/data/ciot-endpoints.json` (fonte e data no arquivo). O documento manda **solicitar à ANTT host e contexto** antes de implementar |
| NT 2026.001 v1.00 do MDF-e (maio/2026) | https://dfe-portal.svrs.rs.gov.br/MDFE/Documentos | regra 684: com modal rodoviário e (tpEmit 1, tpEmit 3, ou tpEmit 2 com tpTransp), `infCIOT` é obrigatório. Homologação 21/09/2026, produção 23/11/2026. Base: Ajuste SINIEF 03/2026 |
| MOC 3.00b — Anexo I | mesmo portal | F14/F15 (documentos por tipo de emitente), F18–F20 (tpTransp × proprietário), F54/F55 (produto predominante e lotação), F56–F63 (pagamento), F64–F66 (proprietário e contratante), F91/F92 (seguro do prestador), F101/F102 (documentos), F108 (RNTRC) |
| Esquemas do MDF-e 3.00b | mesmo portal (cópia em `tests/fixtures/mdfe/xsd-3.00b`) | XML do MDF-e com CIOT validado com `xmllint`, inclusive o grupo do modal rodoviário à parte |

## Decisões técnicas

- **Código da operação (`IdOperacaoTransporte`)**: é gerado por um programa oficial da ANTT que **não é público**.
  No ANTT direto o usuário digita os 12 dígitos gerados pelo programa oficial (o sistema recusa os que começam com
  `9999` e repetidos na empresa). Pendência externa: pedir o gerador à ANTT (pef@antt.gov.br).
- **Divergências do DCS** (tabela × exemplo JSON gerado pelo Swagger): seguimos o **exemplo JSON** — `Veiculos[].RNTRC`;
  `DadosCarga.PesoTotalCarga` no encerramento; a resposta pode vir com `IdOperacaoTransporte` em vez de
  `CodigoIdentificacaoOperacao` (aceitamos os dois). **Confirmar na homologação.**
- **RNTRC**: a ANTT usa 9 dígitos (o sistema completa com zero à esquerda); o MDF-e usa 8 (o zero sai; RNTRC com 9
  dígitos significativos é recusado com mensagem).
- **Transmissão**: mesma proteção do MDF-e/CT-e — uma transmissão por vez (`claims`), o documento fica “sem resposta”
  antes do envio; falha **antes** de chegar (HTTP 401/403/404, conexão recusada) → recusado e pode reenviar; falha
  **depois** (tempo esgotado, 5xx, resposta ilegível) → consultar antes de reenviar. 219 (código já cadastrado) faz
  consulta automática. Cancelamento, retificação e encerramento ficam pendentes quando sem resposta; repetir o mesmo
  pedido e receber 222/251 (“já feito”) conta como feito.
- **MDF-e com CIOT**: proprietário = contratado do CIOT (tpProp 0 no TAC-agregado, 1 para TAC, 2 para os demais);
  tpTransp pelo documento (CPF → TAC; CNPJ → ETC, ou CTC se a ANTT disser); contratante = o emitente (F65);
  pagamento = frete do CIOT, componente 99 “Frete”, à vista ou parcelas (a diferença vira adiantamento), conta Pix ou
  banco e agência (pagamento “outros” não tem conta e o grupo é omitido); produto predominante com o tipo de carga do
  CIOT e, com um só documento, os CEP de carga e descarga (F55). A placa do veículo escolhido precisa estar no CIOT.
- **MDF-e de transportadora (tpEmit 1)**: documentos = CT-e autorizados da filial (agrupados pelo município de término),
  RNTRC da empresa (configuração do CT-e), seguro completo, contratantes = tomadores dos CT-e (sem proprietário).
- O MDF-e de carga própria **sem** CIOT continua exatamente como antes (testes antigos intactos).

## Segurança e LGPD

- Certificado e senha: os do cofre fiscal existente; nada novo.
- Auditoria (`ciot.settings`, `ciot.create`, `ciot.revoke`, `ciot.carrier_check`, `ciot.issue`, `ciot.cancel`,
  `ciot.update`, `ciot.close`) **sem** chave Pix, conta bancária nem CPF aberto (mascarado `***.982.***-**`); a tela
  também mascara o CPF do contratado. JSON completo da ANTT nunca vai para log.
- Permissões próprias: `ciot.issue`, `ciot.cancel`, `ciot.configure`. Só o perfil Administrador recebe
  automaticamente.
- Módulo desligado: CIOT declarados continuam visíveis; consultar, encerrar e cancelar no prazo continuam permitidos.

## Ficou para depois

- Integração com uma IPEF (depende da escolha do titular), cartão pré-pago (só IPEF — regra B118), parcelas do
  pagamento pela tela (o serviço aceita; a tela envia à vista), vale-pedágio, MDF-e de `tpEmit 3`.

## Pendências (teste real — fase 7)

`docs/validacao.md` §6 (roteiro do CIOT) e `docs/pendencias-externas.md` item 26.
