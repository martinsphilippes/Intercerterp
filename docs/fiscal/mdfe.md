# MDF-e — carga própria (fase 4)

Unidade **04.05** (com **04.23** encerramento, **40.01** veículos e **40.02** motoristas incluídos), chave do runtime
`fiscal.mdfe_carga_propria`. A chave antiga `fiscal.mdfe` continua como “planejada” (os testes existentes dependem
disso). Catálogo `2.3.0-proposta`: EXT, módulo comercial, requer 04.01 (NF-e), só `retail`, **não vendável** até o
teste real.

## Para quem é e o que faz

Loja que leva a **própria mercadoria** no caminhão da empresa (entrega a cliente, transferência entre filiais de UFs
diferentes, etc.). Hoje o MDF-e é exigido nesse transporte quando há mais de uma NF-e ou quando sai da UF.

1. **Transporte → Veículos** e **Motoristas**: cadastro mínimo (placa, tara, carroceria; nome e CPF).
2. **MDF-e → Novo**: marque as NF-e autorizadas que vão na viagem, o veículo e o motorista. O sistema preenche sozinho
   o destino (município do destinatário de cada nota), a UF de início (a da filial), o valor da carga (soma das notas)
   e o peso (soma dos pesos das notas; se faltar, pede o peso total). Uma UF de destino por manifesto.
3. **Emitir** → autorizado → **Imprimir DAMDFE** (acompanha a carga, com QR Code).
4. Na chegada: **Encerrar viagem** (data, UF e município já preenchidos). Durante a viagem: **Incluir motorista**.
   Nas primeiras 24 h e sem a viagem ter começado: **Cancelar**.

Alertas: viagem sem encerramento há 5 dias ou mais aparece no topo da lista (a SEFAZ trava a placa — regras F85/F87);
o sistema também não deixa emitir outro MDF-e para a mesma placa com um anterior em aberto.

## Modos de emissão (por filial)

| Modo | O que faz | Exige |
|---|---|---|
| Simulação (padrão) | Nada sai do ERP; protocolo fictício; DAMDFE marcado “SIMULAÇÃO — SEM VALOR FISCAL” | nada |
| SEFAZ direto — homologação | Envia à SVRS (autorizador de todas as UFs) com o **mesmo certificado A1 e cofre** do SEFAZ direto da NF-e | certificado A1 da filial/empresa; NF-e autorizadas em homologação |

Produção bloqueada no código (`MDFE_PRODUCTION_RELEASED = false`) até a homologação real (fase 7). Focus NFe não é
usado para MDF-e (contrato pedido: SEFAZ direto + Simulação).

## Fontes oficiais (nada de leiaute “adivinhado”)

| Fonte | Endereço | Uso |
|---|---|---|
| Esquemas `PL_MDFe_300b_NT012025_1.04.zip` (pasta `PL_MDFe_300b_NT012025_1.05`) | https://dfe-portal.svrs.rs.gov.br/MDFE/Documentos | cópia sem alterações em `tests/fixtures/mdfe/xsd-3.00b`; todo XML gerado é validado com `xmllint` nos testes |
| MOC 3.00b — Anexo I (leiaute e regras) | mesmo portal (`MOC_MDFe_Anexo_I_v3.00b`) | regras F51 (quantidades), F52–F57 (prodPred/infLotacao/infPrazo só para prestador), F85/F87 (placa com MDF-e em aberto), F91 (seguro só obrigatório para prestador) |
| MOC 3.00b — Visão Geral | mesmo portal | 3.4.1 (SOAP 1.2, `mdfeDadosMsg`, recepção síncrona em GZip+Base64); 4.2 (retMDFe/protMDFe); 5.x (eventos, regras J e K: cancelamento em 24 h, encerramento, inclusão de condutor); 9.2 (QR Code) |
| NT 2026.001 | mesmo portal | regra 684 (CIOT obrigatório) vale para tpEmit 1/3 ou 2 **com** tpTransp — não se aplica à carga própria |
| Endereços dos serviços | https://dfe-portal.svrs.rs.gov.br/MDFE/Servicos (15/12/2026) | homologação `https://mdfe-homologacao.svrs.rs.gov.br/ws/<Serviço>/<Serviço>.asmx`; produção `https://mdfe.svrs.rs.gov.br/ws/...` |

## Decisões técnicas

- **Carga própria**: `tpEmit = 2`, sem `tpTransp`, emissão normal (`tpEmis = 1`), modal rodoviário, documentos =
  `infNFe/chNFe`. Não entram CIOT, vale-pedágio, contratante, pagamento do frete, `prodPred` nem `infLotacao` (o
  esquema permite omitir e o MOC só exige do prestador). CT-e (fase 5) e CIOT (fase 6) ficam para o transportador.
- **Fase 6 (aditivo)**: com um CIOT escolhido, a carga própria com **veículo de terceiro** sai com `tpTransp`,
  proprietário do veículo, `infANTT` (CIOT, contratante, pagamento) e `prodPred`; e o **MDF-e de transportadora**
  (`tpEmit 1`) sai a partir dos CT-e autorizados, com CIOT obrigatório (regra 684), RNTRC e seguro completo. Detalhes
  e regras do MOC em `docs/fiscal/ciot.md`. Sem CIOT, nada muda.
- **Número e chave estáveis**: número (`nextNumber`, por empresa/filial/ambiente/série) e `cMDF` reservados uma vez;
  retransmissão depois de rejeição usa o mesmo número. Sem resposta da SEFAZ → situação “sem resposta” e o sistema
  **obriga a consultar pela chave** antes de reenviar (217 = não consta → libera reenviar).
- **Eventos**: sequência por tipo; repetição de um evento sem resposta usa a mesma sequência; 631 (duplicidade) é
  tratado como registrado. Assinatura do `infEvento` com o mesmo assinador da NF-e (RSA-SHA1, C14N).
- **Retornos**: lidos recortando o elemento do leiaute (`retMDFe`, `retEventoMDFe`, `retConsSitMDFe`,
  `retConsStatServMDFe`), sem depender do nome do invólucro SOAP — o WSDL de homologação exige certificado e não pôde
  ser baixado daqui; confirmar no teste real.
- **XML guardado**: `mdfeProc` (MDF-e + protocolo) e `procEventoMDFe` como arquivos do documento (download exige
  consulta do Fiscal). Validados contra `procMDFe_v3.00.xsd` e `procEventoMDFe_v3.00.xsd` nos testes.

## Segurança e LGPD

- CPF do motorista: obrigatório no XML (leiaute), **nunca** em auditoria, log ou eventos — lá aparece `***.982.***-**`.
  Telas mostram mascarado; só o DAMDFE (documento que acompanha a carga) mostra o CPF completo, como exige o leiaute.
- XML completo nunca vai para a auditoria (teste confere que `<MDFe`/`<infMDFe` não aparecem nos registros).
- Certificado e senha: os do cofre fiscal existente; nada novo.
- Permissões próprias: `transport.manage` (cadastros), `mdfe.issue` (montar, emitir, encerrar, incluir motorista),
  `mdfe.cancel`, `mdfe.configure`. Só o perfil Administrador recebe automaticamente.
- Auditoria: `transport.vehicle.*`, `transport.driver.*`, `mdfe.settings`, `mdfe.create`, `mdfe.issue`, `mdfe.close`,
  `mdfe.cancel`, `mdfe.driver`, `mdfe.discard`.

## Ajuste em código existente

`src/domain/licensing/license.ts`: na reativação de empresa (fim de suspensão/somente leitura), as unidades com acesso
preservado eram percorridas uma vez, em ordem fixa — uma unidade que depende de outra também preservada (MDF-e → NF-e)
perdia o direito se aparecesse antes. Agora a passagem repete até estabilizar; para as unidades que já existiam o
resultado é o mesmo (nenhuma dependia de outra preservada). Pego pelo teste existente `tests/licensing.test.ts`, que
continua igual e passando.

## Pendências (teste real — fase 7)

`docs/validacao.md` §6 (roteiro) e `docs/pendencias-externas.md` item 25.

## Proteções de transmissão (revisão da fase 4)

- **Envio único por tentativa:** trava em `operations` (`mdfe.send`, por documento e tentativa). Dois cliques ou duas abas: só um transmite.
- **Estado "sem resposta" gravado ANTES do envio.** Se o processo cair no meio, a tela pede consulta, nunca reenvio.
- **Reenvio liberado só quando é certo que o pedido não chegou:** a conexão nem foi estabelecida, ou houve HTTP 403 de certificado.
- **cStat 204 (duplicidade):** a chave já está autorizada. O ERP consulta e aplica o protocolo. Se a consulta falhar, fica "sem resposta" e não pode ser descartado.
- **XML guardado antes do envio (`sentFileId`):** a consulta monta o `mdfeProc` com o XML exato que foi enviado.
- **Eventos:**
  - a pendência guarda o conteúdo (CPF do motorista, dados do encerramento), e enquanto ela existe nenhum outro evento é aceito;
  - o 631 (duplicidade) só vale como registrado quando repete o pedido pendente;
  - `cOrgao` e CNPJ vêm da chave do manifesto.
- **Módulo desligado:** encerrar, consultar e cancelar continuam permitidos (`historyActions`).
- **Placa bloqueada também por manifesto "sem resposta":** ele pode já estar autorizado.
