# Emissão sem custo de provedor: SEFAZ direto e NFS-e Padrão Nacional

> Pedido do titular de 11/12/2026: "Novo caminho de emissão de notas, sem custo de provedor, mantendo o atual".
> Entregue em cinco fases, uma por PR. **Este documento descreve a fase 1** (NF-e pelo provedor `sefaz`) e o que
> fica para as próximas.

## 1. Regra principal: nada do que existe muda

- **Focus NFe e Simulação continuam como estão.** Isso vale para código, payload, telas, configurações salvas,
  documentos emitidos e testes. Nenhum teste existente foi alterado; a suíte inteira continua passando.
- **O caminho novo é mais uma opção de provedor**, escolhida por empresa ou filial. Quem não escolher continua como
  hoje: não há migração nem troca automática.
- **Mudanças nos arquivos compartilhados foram só aditivas:**
  - `fiscalProviderFrom` registra `sefaz` (`src/domain/fiscal/providers.ts`);
  - `INTEGRATION_CATALOG` e `saveFiscalIntegration` aceitam `sefaz` em NF-e/NFC-e (`src/domain/integrations.ts`);
  - a opção aparece na tela (`fiscal/configuracoes`) e na action de conexão;
  - `credentialMessage` ganhou uma linha com a mensagem certa para o `sefaz` sem certificado
    (`src/domain/fiscal/service.ts`);
  - o envio do certificado ganhou a opção de guardar a senha cifrada (`fiscal/actions.ts`).

  O código da Focus não foi reescrito nem apagado.
- **Cada documento guarda o provedor que o emitiu** (`doc.provider`). Consulta, cancelamento, CC-e, inutilização e
  download usam sempre esse provedor, mesmo depois de a filial trocar de caminho. O teste "nota emitida por um provedor
  segue com ele depois da troca de caminho" comprova os dois sentidos: da Simulação para o SEFAZ direto e de volta.
- **Voltar atrás é trocar o provedor da filial** para Focus ou Simulação. O token da Focus fica guardado na
  configuração enquanto a filial usa o SEFAZ direto, então as notas antigas da Focus continuam consultáveis.

## 2. Decisões do titular (11/12/2026)

| Pergunta | Decisão |
|---|---|
| Onde guardar a senha do certificado e o CSC de cada cliente | **Cifrados por empresa no banco** (cofre fiscal). Com uma variável na Vercel por cliente, cada cliente novo exigiria criar variável e republicar, o que não escala para centenas de clientes. O modo "nome de variável" continua aceito; o cofre tem precedência. |
| UF da empresa piloto | **SP** (SEFAZ própria, `homologacao.nfe.fazenda.sp.gov.br`). |
| Entrega | **Um PR por fase**, em branches `claude/nfe-sefaz-faseN` a partir da `master`. |

## 3. Fase 1: o que foi entregue

| Item do pedido | Onde | Situação |
|---|---|---|
| Payload da Focus → XML 4.00 (inclui IBS/CBS da NT 2025.002 quando a filial aderiu) | `sefaz/xml-nfe.ts` | Feito. Grupos de ICMS: CST 00, 10, 20, 40/41/50, 60, 70 e 90; CSOSN 101, 102/103/300/400, 201, 202/203, 500 e 900. PIS/COFINS: Aliq, NT e Outr. Também DIFAL, rastro, xPed, NFref, transporte, volumes, pagamentos (`card` para 03/04, `xPag` para 99, troco), infCpl e infRespTec. CST não suportado (ex.: 51) vira erro claro, sem transmitir. |
| Chave de 44 dígitos, cNF aleatório, DV módulo 11 | `sefaz/access-key.ts` | Feito. Conferido com o exemplo do MOC. |
| Assinatura XMLDSig (C14N, RSA-SHA1, digest SHA-1, `#NFe<chave>`) com o A1 enviado pela tela (node-forge) | `sefaz/sign.ts` | Feito. Conferida nos testes por uma biblioteca independente (xml-crypto); adulteração é recusada. |
| SOAP 1.2: autorização síncrona (`indSinc=1`, com recibo quando a UF responder 103), consulta por chave e status | `sefaz/soap.ts`, `sefaz/provider.ts` | Feito. |
| Endereços por UF e ambiente, incluindo SVRS, SVAN, SVC-AN e SVC-RS | `sefaz/data/webservices.json` | Feito, com fonte e data no arquivo (§6). |
| TLS mútuo; servidor verificado pela cadeia ICP-Brasil empacotada; nunca `rejectUnauthorized: false` | `sefaz/soap.ts`, `sefaz/data/icp-brasil.ts` | Feito. A cadeia oficial do ITI (188 certificados válidos) se soma às raízes públicas do Node. |
| cStat → estados do contrato | `sefaz/cstat.ts` | Feito (§4). |
| Idempotência: tempo esgotado ou duplicidade (204/539) consultam pela chave antes de reenviar | `sefaz/provider.ts` | Feito. O XML assinado e a chave ficam gravados **antes** do envio (`fiscal_sefaz_state`). O reenvio usa o mesmo XML, ou seja, a mesma chave: nunca existem duas notas. |
| Guardar o nfeProc (XML + protocolo) | `applyResult` (já existente) → `files` | Feito: o provedor entrega o nfeProc pelo `download` e o serviço guarda o arquivo como faz para a Focus. |
| `test()` = NFeStatusServico4 ("Testar conexão") | `sefaz/provider.ts` | Feito. Avisa quando o certificado vence em 30 dias ou menos. |
| Cancelamento (110111) e carta de correção (110110) por NFeRecepcaoEvento4 | `sefaz/xml-events.ts`, `sefaz/provider.ts` | **Fase 2 — feito.** Evento assinado (`#ID<tpEvento><chave><seq>`); o procEventoNFe fica no estado da nota. |
| Inutilização de numeração (NFeInutilizacao4) | `sefaz/xml-events.ts`, `sefaz/provider.ts` | **Fase 2 — feito** (NF-e); NFC-e na fase 3. O ProcInutNFe fica no estado. |
| DANFE | `fiscal/_components/print-docs.tsx` (já existente) | **Fase 2 — feito.** O DANFE é o documento auxiliar do ERP (dados do documento, código de barras da chave e protocolo). Em homologação leva a tarja "EMITIDA EM HOMOLOGAÇÃO — SEM VALOR FISCAL" (só no SEFAZ direto; Focus e Simulação inalterados). |
| Cópia dupla do XML | `sefaz/provider.ts` (`compactSefazStates`) | **Fase 2 — feito.** Quando o documento já guardou o nfeProc em `files`, o estado deixa de guardar a cópia. |
| NFC-e, QR Code, DANFCE e contingência off-line | `sefaz/qrcode.ts`, `sefaz/provider.ts` | **Fase 3 — feito** (§12). |
| NFS-e Padrão Nacional | — | **Fase 4.** |

### Proteções desta fase

- **Produção bloqueada no código** (`SEFAZ_PRODUCTION_RELEASED = false`) até a homologação real aprovada (fase 5).
  Uma filial em "Produção" com o SEFAZ direto recebe erro claro e nada é transmitido.
- **NF-e não enviada sem dados completos.** Sem número, IE, município, endereço do destinatário ou com CST não
  suportado, o resultado é "rejeitado" com a causa, antes de qualquer chamada.
- **Sem certificado A1, o documento fica "pendente de configuração"**, com a mensagem certa (não a do token da Focus).
- **O certificado precisa ser do emitente**: a raiz do CNPJ do A1 é conferida contra a do emitente.

## 4. Mapa de cStat

Regra do titular, mais três exceções deliberadas. "Rejeitado" pede correção do documento, e nestes casos o documento
está certo:

| cStat | Estado |
|---|---|
| 100, 150 | autorizado |
| 110, 301, 302, 303 | denegado |
| 135, 155 (eventos) | evento registrado |
| 102 (inutilização) | inutilizado |
| 101, 151 (consulta) | cancelado |
| 103, 104, 105 | **processando**, consulta depois (exceção) |
| 108, 109, 999 | **erro**, com nova tentativa automática: a SEFAZ está fora, a nota não está errada (exceção) |
| 204, 539 | **consulta pela chave**, nunca reemite (exceção) |
| demais | rejeitado, com o código e a mensagem da SEFAZ |

## 5. Segurança

- **Cofre fiscal (`fiscal_secrets`):**
  - AES-256-GCM com a chave `AUTH_ENCRYPTION_KEY`, que já existe na Vercel;
  - a senha nunca volta à tela, nunca vai para log nem para a auditoria (a auditoria registra só "gravada" ou
    "substituída");
  - a tela mostra apenas se está guardada, em que data e se está legível;
  - empresa alheia não lê (teste "cofre fiscal");
  - sem `AUTH_ENCRYPTION_KEY` em produção, gravar falha dizendo o que falta. Nada é cifrado com chave do código.
- **Nunca registrados:** a chave privada, a senha e o XML completo, que tem dados pessoais do destinatário. Os
  eventos do documento guardam só cStat, motivo, autorizador e ambiente (teste "nenhum segredo ou XML nos eventos").
- **Endereço da SEFAZ fixo no código.** `SEFAZ_BASE_URL` e `SEFAZ_EXTRA_CA_PEM` existem só para os testes e são
  ignorados quando `NODE_ENV=production`.
- **TLS 1.2 ou superior.** O servidor é verificado pela ICP-Brasil e pelas raízes públicas.

## 6. Endereços dos web services: fonte e atualização

- **Fonte de 11/12/2026:** tabelas mantidas pelo projeto NFePHP (`sped-nfe/storage`). O Portal Nacional da NF-e estava
  fora do ar (HTTP 503) na data da geração.
- **Antes da homologação real**, conferir os endereços de SP no portal
  (https://www.nfe.fazenda.gov.br/portal/WebServices.aspx).
- **Para atualizar:**
  1. baixe `wsnfe_4.00_mod55.xml`, `wsnfe_4.00_mod65.xml` e `autorizadores.json`;
  2. rode `node scripts/fiscal/build-sefaz-endpoints.mjs <pasta> "<fonte>" <data>`;
  3. confira o diff.
- **Cadeia ICP-Brasil:** `node scripts/fiscal/build-icp-bundle.mjs <pasta-do-ACcompactado> <data>`. O pacote vem de
  https://acraiz.icpbrasil.gov.br/credenciadas/CertificadosAC-ICP-Brasil/ACcompactado.zip.

## 7. Espaço no banco gratuito

Medido com o gerador desta fase (nfeProc com assinatura e protocolo):

| Itens na nota | Tamanho do nfeProc |
|---|---|
| 1 | ~5 KB |
| 10 | ~10 KB |
| 50 | ~31 KB |

- **Por nota:** o XML fica em `files`, guardado no próprio banco enquanto não há Blob. O estado do provedor também
  guarda uma cópia (`fiscal_sefaz_state.data.procXml`), para o caso de o download falhar e precisar ser repetido.
  O XML assinado sem protocolo é apagado do estado assim que o nfeProc é montado.
  Total: **cerca de 10 a 20 KB por nota típica**.
- **Projeção:** um cliente com 1.000 notas por mês ocupa cerca de 15 MB por mês. Com 1 GB por projeto no Neon
  gratuito, **30 clientes nesse ritmo enchem o banco em cerca de 2 meses**.
- **Quando migrar:**
  - acima de ~30% do limite (painel em Administração → Diagnóstico, `databaseFileUsage`), conectar o Blob privado
    (Vercel → Storage → Blob, acesso Private). Os arquivos novos passam a ir para lá automaticamente
    (`PostgresBackendFileStorage`);
  - desde a fase 2, o estado deixa de guardar `procXml` quando o documento já tem `xmlFileId` (a compactação roda
    sempre que o provedor lê o estado da nota e pode ser chamada em lote por `compactSefazStates`). Ficam só o
    procEventoNFe de cancelamento/CC-e e o ProcInutNFe, que não têm outra cópia (~3–4 KB cada).
- **Retenção:** no mínimo 5 anos (prazo decadencial). Nada é apagado automaticamente.

## 8. XSD oficial

A validação contra os XSD oficiais (pacote PL_009/PL_010 da reforma) **não roda nesta fase**:
- o pacote vem do Portal da NF-e, que estava indisponível;
- validar XSD em Node exige uma biblioteca nativa (libxml), que não é garantida nas funções da Vercel.

A conferência fica com:
- a ordem dos grupos e os formatos testados em `tests/sefaz-unit.test.ts`;
- a SEFAZ de homologação, que valida o schema na hora (rejeição 225 com a mensagem do campo).

Na fase 5, o XML de cada cenário da homologação real será validado com `xmllint` localmente contra o PL vigente, e
o resultado registrado aqui.

## 9. O que depende do titular (pedir pela tela, nunca pelo chat)

Para a homologação real na SEFAZ-SP (fase 5, ou antes, para testar a fase 1):

1. Escolher a **empresa piloto** e conferir os dados do emitente em Fiscal → Configurações → Emitente: CNPJ, **IE
   habilitada para NF-e em SP**, CRT, endereço e município IBGE.
2. Em Fiscal → Configurações → Certificado, enviar o **A1 (.pfx)** com a opção "Guardar a senha cifrada" marcada. A
   senha é digitada só na tela.
3. Em Conexão, escolher **"SEFAZ direto (sem custo de provedor)"** e **Homologação**, depois "Testar conexão".
4. Opcional: `INTERCERT_RESPTEC_CNPJ`, `_CONTATO`, `_EMAIL` e `_FONE` na Vercel, para o grupo `infRespTec`
   (responsável técnico). Algumas UFs exigem; SP aceita sem ele em homologação.
5. Para a NFC-e: **ID do CSC** em Conexão e **CSC** no quadro "CSC da NFC-e" (cofre), gerados no portal da SEFAZ-SP. Em homologação SP usa QR v3 e dispensa o CSC; na produção (QR v2) ele é obrigatório.
6. Para a NFS-e (fase 4): **município do prestador**, para conferir a adesão ao padrão nacional.

## 10. Próximas fases

| Fase | Conteúdo |
|---|---|
| 2 | **Entregue** (§11). |
| 3 | **Entregue** (§12). NF-e em SVC ficou para depois da homologação real. |
| 4 | Provedor `nfse_nacional`: DPS assinada, compactada e em Base64 para o Sefin Nacional (Produção Restrita); consulta, cancelamento e DANFSe pelo ADN; município não aderente fica "pendente de configuração". |
| 5 | Homologação real (NF-e: autorizar, consultar, cancelar, CC-e e inutilizar; NFC-e: autorizar e conferir QR; NFS-e: emitir e cancelar); registro em `docs/validacao.md` (cenário 13). Depois: liberar a produção no código e trocar EXT → OP no catálogo v2 (04.01, 04.02, 04.03 e dependentes homologados). |

## 11. Fase 2 — eventos, inutilização e DANFE

### Regras

| Situação | O que o provedor faz |
|---|---|
| Cancelar NF-e autorizada | Evento 110111, sequência 1, com o protocolo de autorização e a justificativa (15–255). 135/155 → cancelada; o procEventoNFe fica em `fiscal_sefaz_state.data.cancel`. O **protocolo do documento continua o da autorização** (é o que o DANFE mostra); o do cancelamento vai na mensagem e no evento do documento. |
| Cancelamento sem resposta (tempo esgotado) | O envio fica gravado antes da transmissão. A tentativa seguinte **consulta a SEFAZ primeiro**; se o cancelamento já consta (cStat 101/151), aplica-o sem mandar outro evento. |
| SEFAZ responde 573 (duplicidade), 218 ou 420 (já cancelada) | Consulta pela chave e aplica o cancelamento encontrado. |
| CC-e | Evento 110110 com o texto fixo de condições de uso. Sequência própria por nota (1 a 20), guardada no estado. |
| CC-e sem resposta | A sequência pendente fica gravada. Na tentativa seguinte, a consulta diz se ela foi registrada: se sim e o texto é o mesmo, devolve a CC-e registrada sem reenviar; se o texto é outro, usa a sequência seguinte. Se não foi registrada, reaproveita o número. |
| CC-e com 573 (sequência já usada) | Alinha a sequência pelos eventos da consulta e tenta a seguinte uma vez. |
| Inutilizar faixa | `inutNFe` assinado (`#ID<cUF><AA><CNPJ><mod><série 3><ini 9><fim 9>`), guardado antes do envio. 102 → inutilizada, com o ProcInutNFe no estado. |
| Inutilização sem resposta | O **mesmo pedido assinado** é reenviado (mesmo Id, mesmo ano). Se o primeiro chegou, a SEFAZ responde 563 e a faixa é dada como inutilizada; o protocolo original fica na consulta do portal. |
| 108/109/999 em evento | "Erro" (nova tentativa), sem marcar o pedido como concluído. |
| NFC-e | Cancelamento e inutilização de NFC-e entraram na fase 3 (§12). |

As regras do serviço fiscal que já valiam para a Focus continuam valendo e não mudaram: prazo de cancelamento,
limite de 20 CC-e, faixa de inutilização sem números usados, idempotência de inutilização já homologada.

### Testes (servidor SOAP falso com TLS mútuo)

- cancelamento com a conexão caindo depois do registro: a segunda tentativa consulta e **não manda outro evento**;
  repetir o cancelamento não toca a SEFAZ; a assinatura do evento é conferida com biblioteca independente;
- CC-e 1, 2, queda na 3, nova tentativa reconhece a 3 registrada sem reenviar, depois a 4;
- inutilização com queda: o reenvio do mesmo pedido recebe 563 e a faixa fica inutilizada uma vez; NFC-e não chega
  à SEFAZ;
- DANFE: tarja de homologação só no SEFAZ direto; compactação da cópia do XML;
- unitários: Id e ordem dos campos dos eventos e da inutilização, texto fixo da CC-e, leitura dos eventos na
  consulta.

O teste de troca de provedor da fase 1 esperava "entra na fase 2" no cancelamento de uma nota SEFAZ; agora confere
que o cancelamento vai à SEFAZ (e não à Simulação da filial). Nenhum teste anterior ao caminho SEFAZ foi alterado.

### Ainda não validado

O formato dos eventos foi conferido contra o MOC, não contra a SEFAZ real. A homologação real (fase 5) inclui
cancelar, emitir CC-e e inutilizar em SP.

## 12. Fase 3 — NFC-e

### O que entrou

| Item | Onde | Situação |
|---|---|---|
| NFC-e (65) pelo mesmo provedor: XML com `tpImp` 4, destinatário opcional, textos de homologação; autorização síncrona, consulta, cancelamento (110111) e inutilização no autorizador da NFC-e da UF | `sefaz/provider.ts`, `sefaz/xml-nfe.ts` (já preparado) | Feito. |
| QR Code e `infNFeSupl` (entre `</infNFe>` e `<Signature>`, fora da parte assinada) | `sefaz/qrcode.ts` | Feito: **v2** (CSC + ID do CSC, hash SHA-1) e **v3** (NT 2025.001, sem CSC no on-line; off-line assinado com o certificado). A versão vem da tabela da UF. |
| Endereços do QR Code e da consulta pela chave (`urlChave`) das 27 UFs | `data/webservices.json` → `nfce` | Feito, gerados pelo mesmo script (fonte NFePHP, mesma data). |
| CSC no cofre fiscal | Fiscal → Configurações → Conexão (quadro "CSC da NFC-e", só no SEFAZ direto) | Feito. O ID do CSC continua no campo que já existia. Sem cofre, vale a variável já configurada (`cscTokenRef`). |
| "Testar conexão" | `test()` | Com NFC-e habilitada, consulta também o status do autorizador da NFC-e e confere CSC/ID quando a UF usa QR v2. |
| DANFCE | `print-docs.tsx` (já existente) | Usa o QR Code devolvido pelo provedor e, no SEFAZ direto, a URL de consulta da UF. |
| Contingência off-line (tpEmis 9) | `sefaz/provider.ts` | Feito — regras abaixo. |

### Contingência off-line — regras

1. **Só entra em contingência quando é certo que a SEFAZ não recebeu o pedido normal:** a conexão TLS nem se
   estabeleceu (`SoapTransportError.notDelivered`) ou a SEFAZ respondeu 108/109 (serviço paralisado, lote não
   processado). Tempo esgotado **depois** de conectar continua no caminho da fase 1: consulta pela chave antes de
   qualquer reenvio, e nada de contingência — senão poderiam existir duas notas.
2. A NFC-e off-line usa **nova chave** (tpEmis 9, novo cNF), o **mesmo número**, `dhCont` e `xJust`. O QR off-line é
   calculado com o DigestValue (v2) ou assinado com o certificado (v3). O documento volta ao serviço como
   "processando" + contingência (o mesmo contrato da Focus): DANFCE válido, venda concluída.
3. A transmissão é feita pela **consulta periódica** do serviço fiscal, que já existia (a cada ~20 s enquanto o
   documento está "processando", mais a rotina `fiscal.stuck`). Reenvia sempre o **mesmo XML** — a chave impressa.
4. Sem resposta depois de conectar: a tentativa seguinte consulta a chave off-line; se não consta, reenvia o mesmo XML.
5. Rejeitada depois de emitida off-line: ao corrigir e retransmitir, o XML é refeito **com a mesma chave** (mesmo cNF,
   tpEmis 9 e dados da contingência), porque a chave já está no DANFCE do consumidor.
6. No DANFCE, a nota off-line não leva a tarja "sem valor fiscal" (é válida); em homologação leva a de homologação.
   Só no SEFAZ direto — Focus e Simulação continuam como estavam.
7. Prazo legal de transmissão: 24 h (a mensagem do documento mostra o horário de entrada em contingência).

### O que ficou fora (e por quê)

- **NF-e em SVC (SVC-AN/SVC-RS):** os endereços já estão na tabela, mas ativar SVC é decisão manual do contribuinte
  e vale para todos os documentos da UF; fica para depois da homologação real, com tela própria.
- **EPEC da NFC-e (SP):** substituído pela contingência off-line, que todas as UFs aceitam.
- **QR v3 off-line:** o texto de referência da NT 2025.001 ainda tem pontos em aberto (o próprio NFePHP anota
  "suposição" sobre `cDest`). Seguimos o NFePHP; a homologação real em SP confirma.

### Testes

- Contrato (SEFAZ falsa com TLS mútuo), passando pela venda do PDV:
  - NFC-e on-line autorizada com QR v3 de homologação de SP, `infNFeSupl` antes da assinatura, assinatura conferida,
    cancelamento da venda gerando o evento no autorizador da NFC-e;
  - **SEFAZ inalcançável** → tpEmis 9, QR off-line com assinatura conferida, DANFCE sem tarja de "sem valor"; a
    consulta seguinte, ainda sem SEFAZ, mantém a contingência; com a conexão de volta, **a mesma chave** é
    autorizada e a chave on-line substituída nunca chega à SEFAZ;
  - **108 (serviço paralisado)** → contingência → autorizada na consulta seguinte;
  - inutilização de NFC-e no autorizador do modelo 65.
- Unitários: tabela de URLs por UF, QR v2 on-line/off-line (hash conferido de forma independente), posição do
  `infNFeSupl` sem quebrar a assinatura.
- O teste da fase 2 que esperava "fase 3" na inutilização de NFC-e foi retirado: agora ela é coberta pelo teste acima.

### Depende do titular (pela tela)

- **ID do CSC** (Conexão) e **CSC** (quadro "CSC da NFC-e", cifrado) gerados no portal da SEFAZ-SP — necessários
  para a produção (QR v2). Em homologação, SP usa QR v3 e dispensa o CSC.
- NFC-e habilitada na filial (Conexão → documentos) e "Testar conexão".
