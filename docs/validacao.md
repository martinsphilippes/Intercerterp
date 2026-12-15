# Validação — cenários executados e resultados

> **Registro histórico** da validação feita na época do Appwrite. O Appwrite foi desligado pelo titular e retirado do
> código em 26/11/2026. O banco atual é o Postgres (Neon) desde 13/11/2026; as validações atuais estão em
> `docs/progresso.md` e `docs/multiempresa/homologacao*.md`.

Data da validação: 06/10/2026. Este documento registra **o que foi executado e onde** — sem misturar ambiente local, homologação e produção.

## 1. Ambientes usados

| Ambiente | O que é | Usado para |
|---|---|---|
| **Testes automatizados** | `vitest` com o `MemoryStore` (mesma interface do Appwrite) em dois modos: imediato e `MEMORY_TX_MODE=deferred` (escritas visíveis só no commit e limite de 100 operações por transação, como o Appwrite TablesDB) | Regras de negócio, concorrência, idempotência, cenários ponta a ponta de domínio |
| **Appwrite 1.8 local (Docker)** | Instância self-hosted completa (banco, Auth, Storage, workers) em `localhost:8090` | Provisionamento do esquema (~75 tabelas), login real, seed de demonstração, backup e restauração em nova base, navegação |
| **Aplicação em build de produção** | `next build` + `next start` apontando para a base `intercert_demo` do Appwrite local | Varredura de navegação e captura de evidências em Chromium (Playwright), fuso `America/Sao_Paulo` |
| Vercel (produção) | Implantação do commit 2373ab3 em https://intercerterp.vercel.app — build concluído (READY) | Sem as variáveis do Appwrite, o site mostra a página “configuração pendente”; o acesso a `*.vercel.app` está bloqueado na rede deste ambiente, então o conteúdo servido não foi conferido daqui |
| Appwrite Cloud | **Não executado** | Endpoint e Project ID não foram informados (ver `docs/pendencias-externas.md`) |
| Provedores externos (Focus NFe, Mercado Pago, Resend, adquirente/TEF, banco) | **Não executado em homologação nem produção** | Contratos testados contra servidores HTTP falsos/adaptadores de teste identificados — isso **não comprova** a integração real |

## 2. Verificações automatizadas (estado final)

| Verificação | Resultado |
|---|---|
| Verificação de tipos (`npx tsc --noEmit`) | 0 erros |
| Lint (`next lint`) | 0 avisos, 0 erros |
| Build de produção (`next build`) | concluído (81 páginas geradas) |
| Testes — modo imediato (`npm test`) | **37 arquivos, 374 testes — todos aprovados** |
| Testes — modo Appwrite (`MEMORY_TX_MODE=deferred npm test`) | **37 arquivos, 374 testes — todos aprovados** |
| Provisionamento Appwrite (`npm run appwrite:setup`) | idempotente; aplicado nas bases `intercert` e `intercert_demo` |
| Varredura de navegação (`scripts/dev/crawl.mjs`, login real, fuso de Brasília) | **230 páginas, 140 padrões de rota, 0 problemas** (sem HTTP ≥ 400, sem erro de página/console, sem tela de erro, sem erro de hidratação) |
| Evidências (`scripts/dev/evidence.mjs`) | **62 capturas** (48 telas + 14 visões) em `docs/evidencias/`, sem erro registrado |

## 3. Cenários obrigatórios (seção 14 do pedido)

| # | Cenário obrigatório | Testes automatizados (vitest, normal + deferred) | Verificação no navegador / Appwrite | Resultado |
|---|---|---|---|---|
| 1 | Login, troca de filial e contexto correto dos registros | core.test.ts; scoped-store.test.ts (isolamento por empresa); admin.test.ts (convite → login, suspensão) | Login real no Appwrite local; seleção Empresa → Unidade; troca de filial no cabeçalho; consolidado restrito | **Aprovado** |
| 2 | Produto com variações e preços padrão/atacado, importação e persistência após recarregar | products.test.ts (combinações, atacado, vigência, histórico; importação CSV com prévia e política) | Cadastro com 2 variações e recarga da página (Appwrite) | **Aprovado** |
| 3 | Caixa aberto → venda com múltiplos meios → estoque/caixa/financeiro/fiscal coerentes | sales.test.ts “venda com múltiplos meios…” | PDV → pagamento → conclusão | **Aprovado** |
| 4 | Duplo clique e repetição não duplicam venda, baixa ou movimento | sales.test.ts “duplo clique e repetição (sequencial e paralela)…”; finance.test.ts “duas baixas concorrentes…” ; purchases.test.ts “confirmação concorrente/repetida…” | `ActionForm` com chave idempotente | **Aprovado** |
| 5 | Venda a prazo → parcelas → baixa parcial → conciliação sem nova entrada | finance.test.ts “venda a prazo → parcelas → baixa parcial → conciliação sem nova entrada → estorno bloqueado até desconciliar” | Conciliação na tela 25 | **Aprovado** |
| 6 | Pix/cartão pendente, confirmado e falha/timeout, com consulta de referência anterior | sales.test.ts “Pix: pendente bloqueia, falha permite nova cobrança após consultar a anterior…”, “cartão sem TEF exige NSU…”; integrations.test.ts | Pix em simulação rotulada (sem credencial Mercado Pago) | **Aprovado** |
| 7 | Devolução parcial e nova devolução excedente, vale-crédito e troca com diferença | sales.test.ts “devolução parcial, excedente bloqueado (inclusive em paralelo)…”, “troca com diferença…” | Tela 11 | **Aprovado** |
| 8 | Caixa com sangria/suprimento e fechamento com divergência preservada | cash.test.ts “sangria/suprimento e fechamento com divergência preservada…”, “reabertura…” | Telas 12–14 | **Aprovado** |
| 9 | Cotação com frete, mínimos e validade → pedidos agrupados → aprovação/revisão | purchases.test.ts “compara propostas com frete, mínimo e validade…”, “aprova em duas etapas…”, “alteração após aprovação gera revisão…” | Telas 47–48 | **Aprovado** |
| 10 | Pedido parcialmente recebido → nova entrada → saldo e obrigação corretos; XML repetido não duplica | purchases.test.ts “pedido parcialmente recebido → nova entrada…”, “confirmação concorrente/repetida…” | Tela 29 com XML de exemplo | **Aprovado** |
| 11 | Transferência parcial com trânsito e divergência | stock.test.ts “parcial com trânsito e divergência conserva o saldo físico total” | Tela 18 (TR-00003) | **Aprovado** |
| 12 | Inventário com movimentação ocorrida durante contagem | stock.test.ts “considera movimentos durante a contagem…”, “conclusões simultâneas…” | Tela 19 | **Aprovado** |
| 13 | Nota rejeitada/pendente, consulta/retransmissão e cancelamento suportado, sem falsos estados | fiscal.test.ts (rejeição → correção → retransmissão; pendente; contrato Focus contra servidor HTTP falso) | Simulação rotulada; Focus real depende de token | **Aprovado** |
| 14 | Fluxo e gerenciais conciliados com os registros, margem agregada pelos totais | reports.test.ts (margem pelos totais; resumo = detalhe = operações; painel = gerenciais); finance.test.ts (fluxo realizado) | Telas 03, 24, 44 | **Aprovado** |
| 15 | ABC com filtro de classe mantendo denominador e produtos sem receita | abc.test.ts | Tela 45 | **Aprovado** |
| 16 | Reposição com lote/múltiplo, entrega fora do horizonte e rascunho separado do confirmado | replenishment.test.ts | Tela 46 | **Aprovado** |
| 17 | Notificação lida com ocorrência ainda aberta, chamado e histórico reais | admin.test.ts “ler não resolve a ocorrência…”, “chamado com resposta…” | Telas 42–43, 37 | **Aprovado** |
| 18 | Backup gerado e recuperação comprovada em base de teste | backup.test.ts | Backup real no Appwrite local (1.264 registros/28 arquivos) e restauração em nova base | **Aprovado** |
| 19 | Operações concorrentes sobre mesmo título/estoque preservando saldo consistente | finance.test.ts “duas baixas concorrentes…”; stock.test.ts “duas saídas paralelas…”; sales.test.ts (paralelo) | — | **Aprovado** |
| 20 | Navegação e ações das 48 telas e 14 visões, sem rotas quebradas, botões inertes ou totais fixos | — | Varredura automática (crawler) + captura de evidências | **Aprovado** |

Observações:
- Cenário 6: Pix confirmado/pendente/falha validado com o provedor de **simulação** (rotulado) e contrato do Mercado Pago com servidor falso; nenhuma cobrança real foi emitida.
- Cenário 13: autorização SEFAZ real **não** foi executada (sem token Focus); os estados vêm do provedor de simulação rotulado e do contrato da Focus contra servidor falso.
- Cenário 13 (11/12/2026, caminho SEFAZ direto, fase 1): contrato do provedor `sefaz` contra uma SEFAZ falsa com TLS mútuo (`tests/sefaz-provider.test.ts`): status do serviço, autorização com assinatura conferida por biblioteca independente, rejeição → correção → XML novo, queda de conexão depois da autorização → consulta → reenvio do mesmo XML → duplicidade → uma nota só, troca de provedor sem perder consulta/cancelamento, produção bloqueada, cofre sem segredo em claro. **Homologação real na SEFAZ-SP: pendente** (depende do certificado A1 da empresa piloto; roteiro em `docs/fiscal/sefaz-direto.md` §9).
- Cenário 13 (fase 2): cancelamento, CC-e e inutilização da NF-e contra a mesma SEFAZ falsa, cada um com queda de conexão depois de a SEFAZ registrar: a nova tentativa consulta (eventos) ou reenvia o mesmo pedido (inutilização, 563) e **nunca gera evento duplicado**. **Homologação real: pendente** (fase 5).
- Cenário 13 (fase 3): NFC-e pela venda do PDV contra a SEFAZ falsa — on-line com QR Code v3 de homologação de SP e cancelamento pela venda; SEFAZ inalcançável e serviço paralisado (108) → contingência off-line (tpEmis 9) com DANFCE válido → efetivação da **mesma chave** quando a SEFAZ volta. **Homologação real: pendente** (fase 5).
- Cenário 13 (fase 4): NFS-e Padrão Nacional contra Sefin Nacional e ADN falsos com TLS mútuo (`tests/nfse-nacional-provider.test.ts`): convênio do município, DPS assinada e validada no XSD oficial v1.01, queda de conexão depois de a Sefin gerar → consulta pela DPS → uma nota só sem reenvio, rejeição → mesma DPS, cancelamento e101101 sem pedido duplicado, troca de provedor. **Homologação real na produção restrita: pendente** (fase 5).
- Cenário 18: backup real gerado no Appwrite local (1.264 registros / 28 arquivos, SHA-256 verificado) e restaurado em base nova; os testes automatizados repetem a geração, a adulteração detectada e a retenção.

## 4. Revisão adversarial e correções

| Etapa | O que foi feito | Resultado |
|---|---|---|
| Revisão adversarial 1 | Revisores por módulo procuraram defeitos; cada achado foi verificado de forma independente | **93 confirmados** (19 críticos, 29 altos, 45 médios) + 21 baixos; 3 refutados |
| Correções 1 | Núcleo (isolamento por empresa no acesso a dados, consolidado restrito, tarefas travadas, arquivos, login, CSV) + 7 frentes por módulo | todos tratados, com testes de regressão para críticos e altos |
| Verificação independente | Revisores céticos tentaram contornar cada correção e procuraram regressões, com testes temporários | 14 correções parciais e 30 novos achados (2 altos — um deles pré-existente: credenciais do sistema exfiltráveis pela configuração do Pix) |
| Correções 2 | 7 frentes por módulo | todos tratados, com testes de regressão |
| Revisão final | Revisão das mudanças da 2ª rodada (4 revisores) com dupla verificação de cada achado médio ou maior | **15 confirmados** (0 críticos, 0 altos, 7 médios, 8 baixos) |
| Correções 3 | 4 frentes; regra conservadora revisada pelo coordenador na restrição de filiais (sem ampliação silenciosa de acesso) | todos tratados, com testes de regressão; limite geral de reagendamento de tarefas no núcleo |

Detalhes das regras resultantes: `docs/regras-assumidas.md` (seções 18 e 19). Riscos residuais conhecidos: `docs/pendencias-externas.md`.

## 5. O que a validação **não** cobre

- Emissão fiscal real (SEFAZ/prefeitura), cobrança Pix real, TEF/adquirente, envio de e-mail real, API bancária: dependem de credenciais e contratos externos (`docs/pendencias-externas.md`).
- Appwrite Cloud: não conectado por falta do Endpoint e do Project ID; a publicação na Vercel existe, mas sem banco configurado.
- Carga/volume: os testes cobrem concorrência lógica (corridas determinísticas e paralelas), não desempenho com milhares de usuários simultâneos.

## 6. Entregas de dezembro/2026: homologação real pendente

Cada entrega nova só vira operacional (OP) e vendável no catálogo depois do teste real abaixo, com o resultado
registrado aqui.

**Antes de cada roteiro:** na filial piloto, abra **Administração → Teste real (o que falta)** — a tela confere
cadastro, certificado, configurações e cadastros de cada entrega e lista o que depende de fora. Guia do titular:
`docs/teste-real-guia.md`.

### Consulta de preços (46.11) — teste em aparelho real

Automático (feito em 15/12/2026): `tests/price-check.test.ts` (22 testes; consulta = PDV em varejo, atacado,
promoção, leve 3 pague 2, tabela da filial com vigência e etiqueta de balança; pareamento, limites, revogação,
permissões, módulo desligado). Bateria toda: 108 arquivos, 1.958 testes no modo imediato; Postgres (PGlite) verde.

Roteiro no aparelho (pendente — depende do tablet/celular e do leitor do titular):

| # | Passo | Esperado | Resultado |
|---|---|---|---|
| 1 | Cadastrar o aparelho e parear pelo código em `/consulta-precos` | Pareia; o código não serve de novo | Pendente |
| 2 | Ler 5 produtos com o leitor (USB ou Bluetooth em modo teclado) | Nome, foto e preço iguais ao PDV | Pendente |
| 3 | Mesmo produto lido no PDV (cliente não identificado) | Mesmo preço, centavo a centavo | Pendente |
| 4 | Produto em promoção e produto com atacado | “De/por”, validade e “a partir de” iguais ao PDV | Pendente |
| 5 | Etiqueta da balança | Peso e total iguais ao PDV | Pendente |
| 6 | Câmera (Chrome no Android) | Lê o código de barras | Pendente |
| 7 | Deixar parado 10 minutos | Tela não apaga; volta à espera | Pendente |
| 8 | Revogar na administração | Aparelho volta para a tela de código | Pendente |

### PDV sem internet (07.18) — teste num caixa real

Automático (feito em 15/12/2026): `tests/pdv-offline.test.ts` (pacote, bloqueios, totais do aparelho = PDV em varejo,
atacado, promoção, leve 3 pague 2 e balança; sincronização idempotente com o horário original; pendências por preço,
caixa fechado, janela de 24 h e Pix; aceite, nova tentativa e descarte com motivo; CPF apagado; permissões).

Roteiro no caixa (pendente — computador ou tablet do caixa, com leitor, numa filial sem NFC-e real):

| # | Passo | Esperado | Resultado |
|---|---|---|---|
| 1 | Ligar na filial, dar a permissão ao operador, abrir o caixa e “Preparar este caixa” | Pacote baixado; tela aberta | Pendente |
| 2 | Desligar a internet (cabo/Wi-Fi) e abrir `/pdv-offline` | Tela abre sem internet | Pendente |
| 3 | Vender 3 vezes (dinheiro com troco, cartão com NSU, item de balança) | Vendas guardadas; total igual ao PDV on-line | Pendente |
| 4 | Religar a internet | Vendas enviadas sozinhas; aparecem no histórico com o horário original | Pendente |
| 5 | Mudar um preço antes de religar | A venda vira pendência; gerente aceita o valor cobrado | Pendente |
| 6 | Fechar o caixa e conferir o dinheiro | Valores do caixa batem | Pendente |

### MDF-e — carga própria (04.05, 04.23, 40.01, 40.02) — homologação real na SVRS

Automático (feito em 15/12/2026): `tests/mdfe.test.ts` (15 testes). MDF-e e eventos (cancelamento, encerramento,
inclusão de condutor), consulta e status validados com `xmllint` contra os esquemas OFICIAIS 3.00b
(`tests/fixtures/mdfe`); assinatura conferida por biblioteca independente; `mdfeProc` e `procEventoMDFe` também
validados. Fluxo no ERP: rascunho a partir das NF-e (destino, valor e peso automáticos), uma UF de destino, nota em
um só manifesto, placa com MDF-e em aberto, cancelamento em 24 h, inclusão de motorista, SEFAZ com transporte falso
(GZip+Base64, rejeição e reenvio com o mesmo número, sem resposta → consulta pela chave), permissões e auditoria sem
CPF nem XML.

Roteiro na homologação da SVRS (pendente — empresa piloto, A1, veículo e motorista do titular):

| # | Passo | Esperado | Resultado |
|---|---|---|---|
| 1 | Filial com certificado A1 e NF-e em homologação; MDF-e → Emissão: “SEFAZ direto — homologação” | Configuração salva | Pendente |
| 2 | Cadastrar o veículo e o motorista reais | Cadastro aceito | Pendente |
| 3 | Emitir NF-e em homologação para outra UF e montar o MDF-e com ela | Destino, valor e peso preenchidos | Pendente |
| 4 | Emitir o MDF-e | Autorizado (cStat 100), protocolo e XML guardados | Pendente |
| 5 | Imprimir o DAMDFE e ler o QR Code no celular | Abre a consulta pública da SVRS com a chave | Pendente |
| 6 | Incluir um segundo motorista | Evento 110114 registrado (135) | Pendente |
| 7 | Encerrar | Evento 110112 registrado; placa liberada | Pendente |
| 8 | Emitir outro e cancelar dentro de 24 h | Evento 110111 registrado | Pendente |
| 9 | Conferir o nome do invólucro SOAP da resposta e anotar aqui | Sem mudança no código (leitura pelo elemento do leiaute) | Pendente |

### CT-e — emissão do frete (04.04) — homologação real no autorizador da UF

Automático (feito em 15/12/2026): `tests/cte.test.ts` (24 testes). CT-e (ICMS 00, 20, 41, Simples Nacional, com e sem
IBS/CBS, com e sem cobrança), evento de cancelamento, consulta, status, `cteProc` e `procEventoCTe` validados com
`xmllint` contra os esquemas OFICIAIS 4.00 (`tests/fixtures/cte`); modal rodoviário validado à parte; assinatura
conferida por biblioteca independente. Fluxo no ERP: rascunho a partir do cadastro de clientes, NF-e em um só CT-e,
SEFAZ com transporte falso (GZip+Base64, endereço e ação do autorizador da UF, rejeição e reenvio com o mesmo número,
204 recuperado pela consulta, 539 com chave de tentativa anterior recuperada e com chave de outro documento (número novo), nome literal de homologação, sem resposta → consulta com o XML exato enviado, 403, dois cliques),
título a receber gerado e cancelado junto, cancelamento em 168 h e bloqueado por MDF-e, permissões e auditoria sem XML.

Roteiro na homologação (pendente — empresa piloto com IE, RNTRC e A1 do titular):

| # | Passo | Esperado | Resultado |
|---|---|---|---|
| 1 | CT-e → Emissão: RNTRC real e “SEFAZ direto — homologação” | Configuração salva | Pendente |
| 2 | Cadastrar remetente e destinatário reais (endereço com IBGE) e emitir NF-e em homologação | Cadastros aceitos | Pendente |
| 3 | Montar o CT-e com a NF-e e emitir | Autorizado (cStat 100), protocolo e XML guardados | Pendente |
| 4 | Imprimir o DACTE e ler o QR Code no celular | Abre a consulta do autorizador com a chave | Pendente |
| 5 | Conferir que **não** foi gerado título a receber (homologação não lança receita); o título é conferido na liberação em produção | Aviso “Homologação…” no CT-e | Pendente |
| 6 | Emitir outro e cancelar | Evento 110111 registrado (135); título cancelado | Pendente |
| 7 | Com a reforma ligada, emitir um CT-e | Grupo IBSCBS aceito | Pendente |
| 8 | Conferir o endereço de homologação usado (tabela veio do NFePHP) e o invólucro SOAP da resposta | Sem mudança no código | Pendente |

### CIOT — operação de transporte na ANTT (04.27) e MDF-e com CIOT — homologação real

Automático (feito em 15/12/2026): `tests/ciot.test.ts` (24 testes) e `tests/mdfe-ciot.test.ts` (8 testes). Regras do
DCS PEF v1.2 conferidas localmente (lotação, fracionada, TAC-agregado, datas, contingência, veículos, origem e destino,
pagamento, cancelamento, retificação, encerramento); ANTT direto com servidor falso (JSON no formato do exemplo
oficial, 110/111, recusa 291 e reenvio com o mesmo código, tempo esgotado → consulta, 219 → consulta automática, 502,
HTTP 403, B27/B14 do transportador, cancelamento pendente e 222, encerramento 263); Simulação; auditoria sem Pix nem
CPF. MDF-e com CIOT (veículo de TAC e de ETC, Pix e conta, à vista e parcelado) e de transportadora a partir de CT-e
validados com `xmllint` nos XSD oficiais 3.00b, inclusive o modal rodoviário à parte; recusas 684, F14, F15, F18–F20,
F54, F55, F58, F60, F62, F64–F66, F91, F108.

Roteiro na homologação (pendente — empresa piloto com IE e RNTRC, A1 cadastrado na ANTT, host/contexto e gerador
do código de operação fornecidos pela ANTT):

| # | Passo | Esperado | Resultado |
|---|---|---|---|
| 1 | Conferir com a ANTT host e contexto da homologação e atualizar `ciot-endpoints.json` se mudar | Endereço confirmado | Pendente |
| 2 | CIOT → modo “ANTT direto — homologação” | Configuração salva | Pendente |
| 3 | Novo CIOT de carga lotação com TAC real, código do programa oficial | Rascunho criado | Pendente |
| 4 | Declarar | Transportador consultado; 110 com CIOT, verificador e aviso | Pendente |
| 5 | Conferir nomes divergentes do DCS (`Veiculos[].RNTRC`, `PesoTotalCarga`, `IdOperacaoTransporte` na resposta) | Aceitos sem ajuste, ou ajuste documentado | Pendente |
| 6 | MDF-e (SEFAZ homologação) com o CIOT e veículo do TAC | Autorizado com `infANTT`, `prop` e `prodPred` (sem 684) | Pendente |
| 7 | Encerrar o MDF-e; encerrar o CIOT com o peso | Encerramento aceito | Pendente |
| 8 | Outro CIOT: declarar e cancelar dentro de 24 h | Cancelado | Pendente |
| 9 | CT-e autorizado + CIOT → MDF-e de transportadora (tpEmit 1) com seguro completo | Autorizado | Pendente |
| 10 | TAC-agregado: declarar, retificar o fim do período e encerrar com as viagens | Aceitos | Pendente |
