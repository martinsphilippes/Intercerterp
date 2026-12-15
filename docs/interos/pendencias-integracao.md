# Pendências da integração Interos × ERP Intercert: o que o ERP entregou

> Resposta ao documento "Pendências da integração INTEROS × ERP Intercert" (26/11/2026).
> - Versão: branch `claude/eager-tesla-oark2w` (as quatro APIs numa versão só).
> - Testes: suíte inteira na memória e no Postgres. Cada correção tem um teste de regressão, indicado abaixo.

## 1. As seis entregas

| # | Pendência | Situação | Onde está |
|---|---|---|---|
| 1 | Unificar as duas branches | **Feito.** Uma versão com provisionamento, Torre, módulos (v1) e licenças (v2). Empresa criada pelo provisionamento aparece na API de licenças, e o código de vínculo vale para as duas. | merge `da01ada` |
| 2 | Um prefixo e uma autenticação | **Feito.** Ver §3. | `docs/interos/credenciais.md` |
| 3 | v1 de módulos respeita `companyIds` | **Feito.** Empresa fora da lista: `403 company_not_allowed` em leitura, simulação, aplicação, linha de base e histórico, antes de qualquer gravação; uma operação dela responde `404 operation_not_found`. | `tests/modules-enablement.test.ts` ("credencial restrita às empresas do piloto") |
| 4 | Um vocabulário de módulos | **Feito.** Ver §4. | `catalogo-modulos-erp-v2.json` → `translations` |
| 5 | Validar o catálogo v2 | **Feito (11/12).** O titular aprovou as 67 unidades comerciais sem ajustes, e o catálogo saiu como `2.0.0`. Ver §5. | `docs/MODULE_CATALOG/` |
| 6 | Credenciais de homologação e produção | **Feito.** Homologação: cadastradas em 27/11 (a de licenças restrita às empresas do piloto) e usadas na rodada da §10. Produção: registradas no ERP em 29/11, as três sem lista (a de licenças alcança só as empresas ligadas ao Interos, `credenciais.md` §4), e em uso pelo Interos desde 01/12. | §6 |

## 2. Correções de comportamento

| # | Prioridade | Correção | Teste |
|---|---|---|---|
| 1 | Alta | `POST /empresas` com outra `Idempotency-Key` nunca refaz a criação. A empresa já criada volta **como está** (`200`, `criacao: "ja_existia"`, `aviso`): não voltam módulos, unidade inicial nem situação (empresa inativada continua inativa). Implantação incompleta só completa as etapas que faltam. | `interos-provisionamento` ("correção 1") |
| 2 | Alta | O teto da empresa (suspensa, somente leitura, vigência vencida depois da carência) vale para **todas** as unidades, inclusive NF-e, NFC-e, NFS-e, Banco Intercert e Canais. O direito preservado continua registrado (`preservedAccess`) e volta na reativação. Só um item `inactive` explícito, ou a saída de uma dependência, encerra o direito. | `licensing` ("correção 2") |
| 3 | Alta | Teste, carência, agendamentos, fim de vigência, operações agendadas e desligamentos em conclusão valem **na hora**. A primeira requisição da empresa, ou leitura do Interos (licença, sincronização, histórico, módulos e as listas `GET /v2/companies` e `GET /v1/companies`, que aplicam o vencido de todas as empresas listadas), depois do instante aplica. O atraso vai até a primeira leitura da empresa e, na produção, no máximo até a rotina diária seguinte (05:47 em Brasília): o Interos não consulta as empresas de tempos em tempos, só lê a licença de quem tem alteração pendente (Interos, 12/12). O histórico de licença mostra a transição (`kind: "transition"`). A rotina diária fica como rede de segurança e só roda na produção. | `licensing` ("correção 3") |
| 4 | Alta | `upsell-requests` manda `requestedBy` como identificador pseudônimo e estável (`usr_…`) e `requesterRole` (perfil), nunca o nome. O ERP deixou de gravar o nome na solicitação. | `licensing` ("correção 4 (LGPD)") |
| 5 | Alta | Devoluções (CDC, 90 dias): pendência declarada (vendas no prazo). Desligar o PDV, direto ou em cascata, deixa as devoluções **em conclusão** até a última venda sair do prazo. A simulação mostra a pendência e a obrigação. | `modules-enablement` ("correção 5") |
| 6 | Média | A Torre respeita o contrato. O bloco de módulo não contratado vem `null` no resumo, a rota própria responde `409 modulo_nao_contratado` e `meta.modulosContratados` lista os contratados. Suspenso continua contratado. | `interos-torre` ("respeita o contrato") |
| 7 | Média | `X-Interos-Event-Id` registrado só **depois** da validação. Corpo inválido não consome o evento: corrija e reenvie com o mesmo id. Evento ainda em processamento: `409 event_in_progress`. | `licensing` ("correção 7") |
| 8 | Média | `activation_scheduled` numa unidade já ligada mantém a unidade ligada: agendar nunca desliga. | `licensing` ("correção 8") |
| 9 | Média | `controlMode: "enforced"` não marca divergências como revisadas. Com divergência aberta, exige `baselineReview: { reviewedBy, notes }` no retrato. Sem ela, as unidades valem, o controle não muda e vem o aviso `review_required`. | `licensing` ("correção 9") |
| 10 | Média | Sem `INTEROS_EVENTS_URL`/`INTEROS_OUTBOUND_SECRET`, o evento **fica na fila** (nunca dado como entregue) e aparece em `GET /v2/errors` (`event.undelivered`, `reason: "not_configured"`). Configurado o destino, os guardados são enviados. | `licensing` ("correção 10") |
| 11 | Média | `branches` da licença aplicado. Fora da lista, a filial opera **só em consulta** (nenhuma gravação, com o motivo na tela). Id inexistente gera o aviso `unknown_branch`. | `licensing` ("correção 11") |
| 12 | Média | Contrato v2 alinhado ao código: sem `unavailable`, `stale_version`, `operationalState` e `pendingObligations`, e com os campos e motivos reais. O catálogo publica `sellable`, `includedInParent` e `companyKinds` por unidade. O módulo `NN` liga só as unidades principais (`includedInParent`); as adicionais exigem item próprio. | `licensing` ("resolução de códigos") |
| 13 | Baixa | v1: `version_conflict` responde `409` no envelope de erro, com a operação recusada nos detalhes. Aplicação em empresa inexistente: `404 company_not_found`, sem registrar operação. | `modules-enablement` ("catálogo, módulos da empresa…") |
| 14 | Baixa | Quem cria um escritório contábil recebe o perfil de administrador do escritório (`firm_admin`), com menu. | `admin-access` ("correção 14") |
| 15 | Baixa | `vincular` confere o código **antes** de qualquer outra resposta. Sem código válido, a resposta é sempre `identidade_nao_confere`. Como empresa vinculada não gera código, não há enumeração. Reenviar o mesmo vínculo devolve `200`. | `interos-provisionamento` ("vínculo de empresa existente") |
| 16 | Alta | Credencial de licenças sem `empresas` alcança só as empresas ligadas ao Interos (`interosAccountId`), como o provisionamento e a Torre. Empresa não vinculada responde `404 company_not_found`, igual a uma inexistente, e fica fora das listas (`/companies`, `/errors`, `/upsell-requests` e `/v1/companies`); as listas só aplicam os prazos vencidos das empresas alcançadas. Antes, sem lista, a credencial alcançava todas as empresas do ERP. | `interos-credenciais` ("credencial de licenças sem `empresas`") |
| 17 | Média | Exibição por unidade (fase A, pedido de 27/11): o retrato aceita `displays: [{ code, display }]`, que vence o padrão da empresa (`display`) só para a unidade. Menu, página "módulo indisponível" e "Solicitar contratação" seguem a unidade; o pedido só é aceito para unidade em `upsell`, desligada, do tipo da empresa e vendável (a que não pode ser oferecida aparece com cadeado, sem botão). `effective[].display` no `PUT` (só as unidades que o retrato menciona ou muda) e `displays` no `GET .../license` (todas as escolhas). `displays` ausente mantém as escolhas; `[]` limpa. Mudar só a exibição não liga nem desliga nada. Função dentro da unidade ainda não tem exibição própria (aviso `display_not_supported`, fase B). | `licensing` ("exibição por unidade (fase A") |

## 3. Um prefixo e uma autenticação (pendência 2)

- **Um endereço.** As três APIs ficam no mesmo endereço do ERP (`ERP_INTERCERT_URL`), sob `/api/interos`, sem colisão:

  | API | Caminhos |
  |---|---|
  | Provisionamento | `/v1/status`, `/v1/empresas/...` |
  | Torre de Controle | `/v1/empresas/{id}/torre/...` |
  | Módulos (legado) | `/v1/catalog`, `/v1/companies/...`, `/v1/operations/...` |
  | Licenças | `/v2/...` |

  As variáveis `ERP_INTERCERT_URL_PROVISIONAMENTO` e `ERP_INTERCERT_URL_TORRE` deixam de ser necessárias.
- **Um esquema de credencial.** Um registro (`INTEROS_CREDENCIAIS`, só hashes) e um formato de token
  (`Bearer <id>.<segredo>`) para as três APIs. O registro separado `INTEROS_CLIENTS` foi retirado.
- **Escopos separados.** Três famílias: provisionamento, Torre e licenças. Uma credencial que misture famílias é
  recusada inteira.
- **Restrição por empresa.** O campo `empresas` vale para todas as APIs. Uma credencial restrita não cria nem vincula
  empresas.
- **Assinatura.** HMAC no mesmo formato em todas as gravações. A gravação de licença é sempre assinada.
- **Rotação sem parada.** O token novo e o antigo valem ao mesmo tempo, e o segredo de assinatura também (lista com os
  dois nomes).
- Detalhes, respostas e exemplos: `docs/interos/credenciais.md`.

## 4. Um vocabulário de módulos (pendência 4)

**As unidades v2 são a referência do contrato.** As outras chaves viraram traduções, publicadas no catálogo
(`GET /api/interos/v2/catalog`):
- `translations.provisioningModules`: cada módulo amplo do provisionamento e as suas unidades;
- `translations.v1Keys`: cada chave v1 e a sua unidade.

Na prática:
- **Empresa criada pelo provisionamento** nasce com a habilitação real dos módulos amplos traduzidos. Só entram as
  unidades vendáveis, com as dependências fechadas e o controle aplicado. Ela não recebe mais a linha de base "legada",
  que ligaria tudo, inclusive NF-e não homologada.
- **Com licença v2 aplicada**:
  - o contrato amplo da empresa passa a ser derivado do retrato (`contrato.origemModulos: "licenca"` na consulta do
    provisionamento);
  - `PUT /empresas/{id}/modulos` responde `409 licenca_governa`. Uma referência só, sem duas fontes brigando.

**Duas alavancas de suspensão, papéis diferentes.** Vale sempre a mais restritiva:

| Alavanca | Uso | Efeito |
|---|---|---|
| Conta (`POST /empresas/{id}/suspender`, provisionamento) | Encerramento, fraude, bloqueio total | `bloqueio`: ninguém entra. `somente_leitura`: entra, consulta e exporta, sem gravar. |
| Licença (`commercialStatus` no retrato v2) | Situação comercial do contrato (inadimplência, vigência) | Módulos suspensos ou em consulta. Login, administração e obrigações em curso continuam. |

## 5. Catálogo v2 (pendência 5): validado, versão `2.0.0`

Já está no catálogo:
- **`companyKinds` por unidade** (`retail`, `accounting`, `certification`);
- **dependências "basta um"** em `dependencies.requiredAnyOf`, incluindo as quatro citadas:

  | Unidade | Basta uma de |
  |---|---|
  | `06.12` (comissões) | `06.01`, `07.01`, `12.01` |
  | `22.21` (exportação Domínio) | `18.01`, `18.02` |
  | `02.09` (substituição tributária) | `04.01`, `04.02` |
  | `02.14` (IBS e CBS) | `04.01`, `04.02` |

- **`sellable` e `includedInParent`** por unidade.

**Validado em 11/12.** O titular conferiu as 67 unidades comerciais, uma a uma, e aprovou todas sem ajustes. O catálogo
saiu como `2.0.0`, sem "proposta":
- `catalogVersion` no catálogo, o `ETag` de `GET /api/interos/v2/catalog` e `meta.catalogVersion` das respostas v2
  passam a `2.0.0`, na homologação e, desde o PR #20, na produção. O Interos importou pela produção em 12/12 (ele
  não tem homologação desde 01/12), com a diferença vazia: o conteúdo é o mesmo da proposta;
- o conteúdo comercial é o mesmo que foi validado: só a versão e o status mudaram;
- a versão agora fixa esse conteúdo. Mudar nome, vendável, pacote, classe, tipos de empresa ou dependência de uma
  unidade exige versão nova, e um teste barra a mudança sem ela. Exemplo: quando a NF-e for homologada e virar
  vendável, o catálogo sobe de versão.

## 6. Credenciais (pendência 6) e validação conjunta

Ordem combinada:
1. O ERP publica esta versão na homologação e cadastra as credenciais (a de licenças restrita às empresas do piloto).
2. O Interos liga a integração e importa o catálogo.
3. Vinculam-se 2 a 3 empresas de teste.
4. Os 9 cenários são repetidos.
5. Confere-se junto o histórico de licença.
6. Credenciais de produção, sem lista (a de licenças alcança só as empresas ligadas ao Interos): registradas no ERP em
   29/11 e em uso pelo Interos desde 01/12, antes da aprovação da homologação.

**Variáveis no Interos (homologação):**

| Variável | Valor |
|---|---|
| `ERP_INTERCERT_URL` | endereço da homologação do ERP |
| `ERP_INTERCERT_TOKEN_LICENCAS` | `interos-licencas-hml.<segredo>`, com escopos `erp.license.read`, `erp.license.write`, `erp.modules.read`, `erp.usage.read` e restrita às empresas do piloto |
| `ERP_INTERCERT_SEGREDO_ASSINATURA` | segredo HMAC (o mesmo valor fica no ERP, na variável indicada em `assinatura`) |
| `ERP_INTERCERT_CREDENCIAL_PROVISIONAMENTO` | `interos-prov-hml.<segredo>` |
| `ERP_INTERCERT_CREDENCIAL_TORRE` | `interos-torre-hml.<segredo>` |
| `ERP_INTERCERT_AMBIENTE` | `homologacao` |
| `ERP_INTERCERT_SEGREDO_EVENTOS` | segredo dos avisos do ERP para o Interos (o mesmo valor de `INTEROS_OUTBOUND_SECRET` no ERP) |

Cada valor vai **direto para as variáveis da Vercel**, colado por quem tem acesso a elas. Nunca por chat, e-mail ou
documento.

- **Situação desde 01/12:** o Interos não tem mais homologação. A produção dele usa o ERP de produção, com as
  credenciais de produção. Para os passos 4 e 5, ele monta uma instância ligada à homologação do ERP (§11). O item
  abaixo descreve a ligação de 27/11.
- **No Interos, as variáveis vão no ambiente Production**, com `ERP_INTERCERT_AMBIENTE=homologacao`: as prévias do
  Interos não têm banco. Vínculos, catálogo e histórico do Interos ficam separados por ambiente, então a troca para a
  produção do ERP depois não mistura nada.
- `ERP_INTERCERT_URL_PROVISIONAMENTO` e `ERP_INTERCERT_URL_TORRE` não são mais usadas: as três APIs ficam no mesmo
  endereço.
- **Empresa criada depois pelo provisionamento:** com a credencial de licenças restrita (`empresas`), a empresa nova
  só recebe licença depois de entrar na lista (`403 company_not_allowed` até lá). Na homologação, acrescente o id da
  empresa criada ao `empresas` da credencial de licenças e publique.

## 7. Resultado na homologação (prévia publicada, 26/11/2026)

A versão unificada foi publicada na homologação e homologada de ponta a ponta na prévia real (Vercel + Neon), com
duas empresas fictícias criadas pelo provisionamento: **97 verificações, 0 falhas**. A evidência, sem tokens, senhas
nem links de convite, está em `docs/multiempresa/evidencias/homologacao-unificada/`.

| Bloco | O que foi conferido |
|---|---|
| Interface de serviço | Credencial ausente ou errada (401, mesma resposta), escopos separados (403) e produção sem credenciais (503) |
| Migração | Simular e aplicar com o retrato antes e depois idêntico |
| Provisionamento | Criar; reenviar com a mesma chave (resposta original); reenviar com outra chave (volta como está, `criacao: "ja_existia"`) |
| Acesso pela tela | Convites aceitos e de uso único; dados próprios cadastrados |
| Isolamento | Acesso cruzado entre as empresas e a demonstração (tela, APIs, busca, exportação, arquivos, troca de empresa, Torre e provisionamento): bloqueado, sem vazar dados. Módulo não contratado leva a "módulo indisponível". |
| Administração pelo cliente | Logins e filiais da própria empresa; empresa nova, não |
| Suspensão | Somente leitura, bloqueio e reativação na hora |
| Licenças (v2) | Catálogo com a tradução; retrato inválido sem consumir o Event-Id; o mesmo Event-Id corrigido aceito; repetição idêntica devolve a original; outro conteúdo, `409`; sem assinatura, `401`; licença como referência (`origemModulos: "licenca"`, `409 licenca_governa`); Torre pelo contrato (`null` e `409 modulo_nao_contratado`); histórico; LGPD; credencial restrita ao piloto com `403 company_not_allowed` (v2 e v1) e lista filtrada |

## 8. Avisos do ERP para o Interos (pedido de 27/11)

| # | Pedido | Situação |
|---|---|---|
| 1 | Configurar os avisos em homologação | **Feito.** `INTEROS_EVENTS_URL=https://interos-two.vercel.app/api/webhooks/erp` e `INTEROS_OUTBOUND_SECRET` configurados na homologação do ERP em 27/11; os avisos foram entregues na hora (§10). |
| 2 | Entregar o aviso na hora | **Feito.** Logo depois de enfileirar, o ERP tenta entregar aquele aviso (`runDueJobs` com o id do job, em `after()`). Se falhar, as novas tentativas vêm a cada consulta do Interos e depois de cada ação de usuário; a rotina diária fica como rede de segurança. Teste: `tests/interos-avisos.test.ts`. |
| 3 | Rever o `sync.stale` | **Feito.** Conta desde a última confirmação (retrato recebido, novo ou repetido; consulta do Interos; consulta diária que responde). Só é enviado com a consulta diária configurada. Teste: `licensing` ("reconciliação"). |
| 4 | Código comercial em `license.transition` | **Feito.** Cada item de `changes` traz `code` (por exemplo `07.01`) além de `module`. O histórico de licença (`kind: "transition"`) usa o mesmo formato. Teste: `licensing` ("teste vencido e suspensão programada"). |

## 9. Homologação com o Interos real (27/11/2026)

O Interos (build de produção) foi ligado a esta versão do ERP (build de produção, uma instância, armazenamento local)
com credenciais descartáveis geradas pelo `scripts/interos/credencial.mjs`: uma por família, **um endereço só**.

| Cenário | Resultado |
|---|---|
| Credenciais | `GET /api/interos/v1/status` reconhece cada família; o Interos funciona sem `ERP_INTERCERT_URL_PROVISIONAMENTO` e `ERP_INTERCERT_URL_TORRE` |
| Catálogo | Importado pelo Interos (67 unidades, 62 vendáveis); a diferença para a versão anterior foi registrada |
| Criar empresa pelo Interos | Empresa criada e vinculada; **licença inicial aplicada (v1)**. Na homologação com as branches separadas ela ficava aguardando: a API de licenças não conhecia a empresa |
| Alteração de módulo | 18.10 Conciliação bancária: aplicada pelo ERP (v2) em 0,3 s |
| Avisos do ERP | Dois `license.applied` entregues **na hora**, sem rodar `/api/jobs`, cada um na primeira tentativa; o Interos conferiu e registrou |
| Torre de Controle | Pela credencial da Torre, no mesmo endereço; empresa nova "sem movimento" |
| Suíte do ERP | 1812 de 1812 (memória); typecheck, lint e build de produção limpos |

**Achado fora da integração (já existe na `master`):** a demonstração local (`npm run seed`) parou em 27/11 com
"Estoque insuficiente — CADERNO: disponível 1, vendido 8" num módulo da demonstração que depende da data. Os arquivos
da demonstração são os mesmos da `master`; a produção só é afetada se um `demo-update` rodar numa data assim.

**Corrigido em 11/12.** A causa não era a data. Os 45 dias de histórico do `npm run seed` vendem 55 dos 60 cadernos
da Matriz, e o pedido da Escola Saber Mais precisava de 15. Os testes carregavam de 1 a 7 dias e não pegavam o erro.

A mesma falta de saldo também tirava da primeira carga a venda do kit e a transferência recebida com avaria, que só
apareciam numa segunda carga.

Agora cada um desses cenários completa só o saldo que falta, com uma entrada identificada como demonstração
(`src/domain/seed/demo-stock.ts`, o mesmo padrão dos cenários do dia).

Verificação:
- teste novo da carga padrão de 45 dias (`tests/seed.test.ts`): sem a correção ele falha com a mesma mensagem;
- a carga simulada em 65 datas, de outubro de 2026 a março de 2027, completa sempre;
- a segunda carga não cria nenhuma venda, transferência ou movimento.

A produção não é afetada: desde a remoção da demonstração, ela recusa `demo` e `demo-update`.

## 10. Homologação com empresas de teste (27/11/2026)

O Interos de produção (`ERP_INTERCERT_AMBIENTE=homologacao`) foi ligado à prévia de homologação deste ERP com as
credenciais `interos-*-hml`. Do lado do Interos, os dados de teste (dois clientes "TESTE HML") foram apagados no fim. O
mesmo resultado, visto do Interos: `docs/central-de-produtos.md`, seção 12.1, no repositório do Interos.

| Cenário | Resultado |
|---|---|
| Vincular empresa existente | A empresa A do piloto, achada pelo CNPJ na API de licenças e vinculada |
| Criar empresa pelo Interos | Empresa `273b6b98…` ("TESTE HML Empresa Nova"), administrador e convite criados. A licença inicial foi recusada (`403 company_not_allowed`) antes de qualquer gravação: a empresa nova não estava em `empresas` da credencial de licenças (isolamento conferido). Incluído o id e publicada a prévia, a nova tentativa aplicou a licença versão 1 |
| Convite e pedido de módulo | O administrador ativou o acesso, entrou e pediu 05.02 Cotação com fornecedores; o `upsell.requested` chegou na hora e virou tarefa no Interos |
| Primeira licença pelo Interos | Empresa A: 03.13 com 05.06 por dependência, simulada e aplicada (licença versão 2; o ERP estava na 1) |
| "Basta um" | 02.09 e 02.14 barrados no Interos: exigem 04.01 ou 04.02 |
| Torre e uso | Torre de Controle e uso das duas empresas lidos pelas credenciais da Torre e de licenças |
| Avisos | `license.applied` das duas empresas entregues e processados |

Não repetidos nesta rodada: dois usuários na mesma empresa, desligar com pendência e aprovação, falha de assinatura e
teste com data. Passaram na homologação local do Interos (26/11) e nos testes automáticos.

**Para aprovar a homologação** ainda faltam esses 4 cenários, como manda a ordem combinada com o Interos (passo 4), e
a conferência conjunta do histórico de licença (§6, passo 5). O catálogo v2 foi validado em 11/12 (§5). Como o Interos
de produção usa o ERP de produção desde 01/12, a rodada será com uma instância do Interos ligada à homologação do ERP,
que o Interos está montando (§11).

Ficam na homologação do ERP:
- a empresa `273b6b98…` e o administrador de teste dela. O Interos apagou o vínculo do lado dele, mas a empresa continua
  com `interosAccountId`. Se ela for apagada, tire o id também de `empresas` da `interos-licencas-hml`;
- a empresa A com 03.13 e 05.06 ligados (licença versão 2).

**Decisão (27/11), revista no mesmo dia:** na produção, a credencial de licenças fica sem `empresas` e alcança só as
empresas ligadas ao Interos (`credenciais.md` §4, correção 16). Com lista, cada empresa criada pelo Interos exigiria
incluir o id e publicar o ERP antes da licença inicial. Sem lista e sem a correção 16, a credencial alcançaria todas as
empresas do ERP, e o Interos vincularia pelo CNPJ uma empresa que nunca deu consentimento.

## 11. Rodada final da homologação (passos 4 e 5 da §6)

Desde 01/12 o Interos de produção usa o ERP de produção. A rodada final usa uma **instância de teste do Interos**: um
projeto separado na Vercel, com endereço fixo (previsto `https://interos-hml.vercel.app`), ligado à homologação do ERP
(a prévia da branch `claude/eager-tesla-oark2w`). Nada desta rodada passa pela produção. Roteiro acertado com o
Interos em 12/12.

### 11.1 Antes da rodada: ambiente

| # | Item | Situação | Quem faz |
|---|---|---|---|
| A1 | Destino dos avisos (`INTEROS_EVENTS_URL` da prévia) | **Desligado em 12/12**, a pedido do Interos: apontava para `interos-two`, a produção dele desde 01/12. Vazio, os avisos da homologação ficam na fila (até 30 dias) e não saem. Endereço da instância, confirmado pelo Interos em 12/12: `https://interos-hml.vercel.app/api/webhooks/erp`. Liga depois que o segredo novo dos avisos estiver nos dois lados e a instância tiver sido publicada de novo (antes disso ela responde 503), com nova publicação da prévia. A ordem importa: o ERP repete um aviso que recebeu `503`, mas não repete um recusado com `4xx`. **Conferido em 12/12, 06:14 UTC**, com um aviso de teste de empresa fictícia: o segredo novo confere nos dois lados (a assinatura errada recebe `401`, e a certa passa da assinatura). Mas a instância respondeu `500`: faltava `DATABASE_URL` no projeto dela, e sem banco ela não processava aviso nenhum. Às 06:31 UTC o Interos já tinha configurado um banco só da homologação e publicou a instância com as correções da rodada (§11.1, "Instância da rodada"). Às 06:35 UTC um novo aviso de teste recebeu `200` "ignorado", e às 06:38 UTC o ERP **ligou o destino**: `https://interos-hml.vercel.app/api/webhooks/erp`, com autorização do titular, e publicou a prévia. | Banco da instância: o Interos. Endereço: o ERP |
| A2 | Credenciais, **todas novas** (o Interos não guardou as de 27/11) | **Trocadas em 12/12.** O titular opera pelo iPad, sem terminal, e pediu que o ERP gerasse e gravasse os valores. É uma exceção só da homologação: os valores passaram pelo assistente de desenvolvimento. Na produção segue a regra de sempre: cada valor é colado por quem tem acesso às variáveis. O ERP gerou os dez valores com `scripts/interos/credenciais-homologacao.mjs --empresas=<A>,<B>` (`credenciais.md` §7): as três `interos-*-hml` (a de licenças restrita à A e à B), o segredo de assinatura, o segredo dos avisos e o `INTEROS_CREDENCIAIS`. Criou na instância as cinco variáveis que faltavam (Production, sensíveis) e trocou na prévia só as três linhas da branch. A lista nova substituiu a de 27/11, e as credenciais antigas deixaram de valer. As duas foram publicadas de novo. | O ERP, a pedido do titular |
| A3 | Empresa da rodada: **B** | No ERP, já vinculada pelo provisionamento (abaixo). **Vinculada na instância em 12/12, às 06:55 UTC**, pelo titular, por identificação, como cliente `vQCREQZcIqXPXG1zxXNX` (abaixo). | O Interos |
| A4 | Versão e estado da B | Sem licença até hoje (abaixo). | O Interos |

**A1 e A2: ordem combinada em 12/12.**
1. Feito em 12/12 pelo ERP, a pedido do titular (A2): os valores de 3 a 7 na instância (o 1 e o 2 já estavam certos)
   e os de 8 a 10 na prévia, com as duas publicadas de novo. O `INTEROS_EVENTS_URL` da prévia continua vazio.
2. Na instância, o Interos ou o titular abre Administração › Integrações › "Testar conexão". O teste chama
   `GET /api/interos/v1/status` uma vez por credencial e não altera nada. Esperado:
   - "Licenças e módulos: aceita · lista fechada de 2 empresa(s)";
   - "Criação e vínculo de empresas: aceita · só empresas vinculadas ao INTEROS";
   - "Torre de Controle: aceita · só empresas vinculadas ao INTEROS".

   O teste recusa família trocada, permissão faltando, licenças sem assinatura exigida e provisionamento com
   assinatura exigida: "aceita" nas três linhas cobre família, lista e assinatura. A tela mostra quantas empresas a
   lista tem, não quais; a B se confirma no vínculo por identificação, que só encontra empresa da lista.

   O teste feito em 12/12, às 06:09 UTC, rodou na produção do Interos: as respostas vieram das credenciais
   `interos-*-prd`, e só a produção do ERP recebeu as consultas. Na instância, o teste ainda falta. Sinal de que é a
   instância: os nomes entre parênteses terminam em `-hml`.
3. Com os três "aceita", o banco próprio da instância e o painel "Avisos do ERP na hora" em "Recebendo · nenhum
   recebido ainda", o ERP liga o `INTEROS_EVENTS_URL` da prévia e a publica de novo. A autorização do titular já foi
   dada em 12/12.
4. Avisos antigos da fila da homologação, de empresa sem vínculo na instância, recebem `200` e ficam como "ignorado"
   ("Empresa do ERP sem vínculo ativo com um cliente do INTEROS."). O ERP não repete, e nada muda no Interos.

**Situação em 12/12, 06:48 UTC: ambiente pronto, menos o congelamento da instância**, feito às 07:03 UTC
("Instância da rodada", abaixo). Os passos 1, 2 e 3 estão feitos. No passo 4, não havia aviso antigo na fila.
- O destino dos avisos foi ligado antes do teste de conexão, porque os avisos não dependem dos tokens: o segredo dos
  avisos e o banco da instância já estavam conferidos.
- O titular criou o login na homologação às 06:42 UTC, e o Interos o vinculou ao usuário dele.
- Passo 2, às 06:45 UTC, na instância ("Ligado ao ERP de homologação"): três "aceita", com `interos-licencas-hml` em
  lista fechada de 2 empresas e `interos-prov-hml` e `interos-torre-hml` só com empresas vinculadas.
- Às 06:46 UTC o catálogo 2.0.0 foi importado na instância (53 módulos, 1019 submódulos e 62 de 67 unidades vendáveis),
  com o mesmo hash da importação na produção do Interos.
- O painel mostra "Recebendo", e o único aviso é o teste do ERP. O ERP confirmou ao Interos que a lista fechada é a A
  e a B (`c657fe5b…` e `e90d0076…`).

**Fila antes do vínculo da B (12/12, 06:45 UTC).** O Interos pediu, antes de vincular a B, que o ERP conferisse a
fila, porque o webhook dele processa como novo um aviso antigo que chegue depois do vínculo. O `GET /api/interos/v2/errors`
mostrou zero avisos da A e da B em nova tentativa ou com falha definitiva. As mesmas consultas dispararam as novas
tentativas já vencidas, e com o destino ligado esses avisos saem antes do vínculo, como "ignorado". O ERP não tem
descarte por API e não altera a fila à mão. Recomendação para a produção: o webhook do Interos deve ignorar aviso
com `at` anterior ao vínculo do cliente, porque o ERP entrega aviso atrasado por desenho (até 30 dias sem destino e
até 12 tentativas com falha). O Interos concordou e vai propor a regra para a produção: aviso com `at` anterior ao
vínculo fica registrado sem efeito ("anterior ao vínculo"). A regra não está na versão da rodada.

**Instância da rodada (Interos, 12/12).**
- A instância roda a branch `claude/wonderful-tesla-ptkfpn`, commit `5b6856b`, com o banco só da homologação. Ela já
  inclui a leitura do ERP em sequência (licença, depois módulos), o aviso das unidades na linha do `license.transition`,
  a conferência de retratos depois de data vencida e o "Ler no ERP" do histórico de licença.
- A versão da rodada é a `5b6856b`, no ar (conferido às 06:52 e às 07:03 UTC). Sem bloqueio, um push na `main` do
  Interos publicaria a instância de novo com a `main`, que ainda não tem essas correções.
- **Instância congelada em 12/12, às 07:03 UTC.** O titular decidiu, e o ERP ligou o bloqueio só no projeto da
  instância, pela API da Vercel. É o Ignored Build Step
  `if [ "$VERCEL_GIT_COMMIT_REF" = "claude/wonderful-tesla-ptkfpn" ]; then exit 1; else exit 0; fi`: só o build da
  branch da rodada segue, e um push na `main` é cancelado. Às 07:09 UTC o Interos confirmou que o repositório não
  tem `ignoreCommand`, que anularia esse campo: o `vercel.json` só tem a região e um cron, e não há `vercel.ts` nem
  `vercel.js`. A produção da instância continua na `5b6856b`. Para desfazer depois da rodada, basta limpar o campo.
- Do lado do ERP, a homologação é a prévia da branch `claude/eager-tesla-oark2w`. Durante a rodada, o ERP só envia
  documentação para essa branch, e cada envio publica a prévia de novo com o mesmo código. Se uma correção de código
  for necessária, o ERP combina antes com o Interos.
- Nenhuma rotina do Interos roda sozinha na instância (conferido pelo Interos às 07:13 UTC):
  - a rotina de 5 minutos (`/api/cron/central`), a única que fala com o ERP, é disparada pelo `pg_cron` do Supabase,
    por meio do `pg_net`, e o banco da instância não tem nenhuma das duas extensões;
  - o cron do `vercel.json` (`/api/cron/sweep`, uma vez por dia, entre 09:00 e 09:59 UTC) é chamado na instância,
    mas recusado com `401` antes de rodar qualquer coisa, porque ela não tem `CRON_SECRET`. Mesmo rodando, nenhuma
    das varreduras chama o ERP. Conferido depois das 09 UTC de 12/12: o registro das varreduras no banco da instância
    não mudou desde as 06:45:34 UTC. Essa última gravação veio de uma varredura de vendas que a tela disparou quando o
    titular entrou, e ela não chama o ERP (Interos, 12:27 UTC).

  Por isso:
  - o Interos não lê a B sozinho: toda leitura ou envio ao ERP começa com alguém abrindo uma tela ou tocando num
    botão, o que reforça o protocolo do D+1 e do D+2;
  - o catálogo entra pelo botão "Importar catálogo agora";
  - um envio que falhar só é repetido pelos botões "Tentar de novo" ou "Reenviar pendentes". A tela promete uma nova
    tentativa automática, que na homologação não acontece. Os avisos do ERP continuam chegando normalmente.
- Na produção do Interos, a rotina de 5 minutos também não está instalada (informado pelo Interos em 12/12). Lá,
  um envio que falhar não se repete sozinho, uma alteração aplicada não se conclui sozinha, e o catálogo não é
  conferido a cada 6 horas. É um item de produção do Interos, para depois da rodada.

**A3: a B no ERP e na instância.** O banco novo da instância começou sem a B. O ERP sugeriu cadastrar o cliente com
o id da conta abaixo. O Interos preferiu o id gerado pelo sistema, porque a conta só serve ao provisionamento, que não
entra na rodada. Antes do vínculo, o ERP conferiu que não havia aviso da B na fila (§11.1, "Fila antes do vínculo da
B").

**Vínculo feito em 12/12** (Interos):
- cliente criado às 06:54:59 UTC, com o id `vQCREQZcIqXPXG1zxXNX`;
- vínculo às 06:55:33 UTC, ativo, feito pelo titular por identificação ("Procurar pelo CNPJ" › "Vincular"). Id do
  vínculo: `homologacao__vQCREQZcIqXPXG1zxXNX`;
- correspondência: cliente `vQCREQZcIqXPXG1zxXNX` no Interos ↔ conta `homolog-b-202611261623` ↔ empresa
  `e90d007639b0684d930829cffb8a5b3c` no ERP;
- primeira leitura na aba Módulos ERP: "Licença ainda não registrada pelo INTEROS" e controle "Contrato aplicado".
  Ligados: Cadastros básicos, PDV e caixa, Vendas, Estoque e Financeiro. Compras: "Não contratado";
- nenhuma alteração enviada. Depois do vínculo, não chegou aviso antigo: o único aviso no banco da instância continua
  sendo o teste do ERP.

No ERP, a B (`e90d007639b0684d930829cffb8a5b3c`, "Boreal Papelaria 202611261623") foi criada em
26/11 pelo provisionamento, na homologação do ERP, com a conta `homolog-b-202611261623`. Por isso:
- o cartão "Vínculo com o Interos" dela mostra "vinculada", e o ERP não gera código de vínculo para empresa vinculada;
- o vínculo por código do provisionamento (CNPJ, id e código) não se aplica. A instância acha a B pela identificação
  da API de licenças ("Procurar no ERP"), caminho escolhido pelo Interos em 12/12. A busca pela conta
  (`GET /api/interos/v1/empresas?contaInterosId=homolog-b-202611261623`) também acharia a B, mas a rodada não usa a
  conta;
- a API de licenças alcança a B pela lista da credencial, vinculada ou não.

A A está na mesma situação, com a conta `homolog-a-202611261623`, também de 26/11. O ERP não troca a conta de uma
empresa vinculada (`409 empresa_ja_vinculada`), então ela continua a mesma desde então.

**A4: a B nunca recebeu licença.** Pelos registros de 26 e 27/11, as licenças foram para a A e para a `273b6b98…`. A B
deve estar com `appliedVersion` 0 e o histórico vazio, e a primeira versão da instância é a 1. Antes do primeiro
envio, a instância confere:
- `GET …/companies/{B}/license`: `appliedVersion`;
- `GET …/companies/{B}/license/history`: vazio, sem versão recusada;
- `GET /api/interos/v1/companies/{B}/modules`: o que está ligado. Os módulos da B vêm do provisionamento de 26/11
  (pdv, vendas, estoque e financeiro).

O primeiro retrato passa a governar a B: o que está ligado e não vier nele é desligado. Ele precisa trazer o que a B já
usa, mais 03.13 e 05.06.

### 11.2 Preparação dos dados

**Situação em 12/12, 07:21 UTC: preparação pronta.** Os itens 2, 4 e 5 estão feitos. Os itens 1, 3 e 6 são do dia D.

1. A primeira alteração da rodada, pelo Interos, liga 03.13 na B, com 05.06 por dependência.
2. Acesso à B (corrigido em 12/12). O convite do administrador da B não venceu. Ele foi aceito em 26/11, às 16:23
   UTC, pelo roteiro automático da homologação (`scripts/interos/homologacao-previa.mjs`), com e-mail fictício e senha
   aleatória que não foi guardada. Por isso não há convite a reenviar (`409 convite_ja_aceito`), e ninguém entra com
   os acessos criados naquele dia. A versão da rodada do Interos também não tem tela de convite.
   - **Feito em 12/12, às 07:19 UTC, pelo ERP, com autorização do titular:** um administrador novo na B, "Titular
     (homologação 12/12)", com e-mail fictício (`POST /api/interos/v1/empresas/{B}/administradores`, com
     `entregaConvite: "interos"`).
   - A chamada usou a credencial de provisionamento da homologação, com `x-request-id` e `Idempotency-Key` começando
     por `erp-titular-`. A auditoria do ERP grava "criado pelo Interos", que é um texto fixo; quem chamou foi o ERP.
   - O link de ativação, de uso único e válido até 19/12, foi mostrado só ao titular e não foi guardado.
   - Não sai `limit.reached`: o provisionamento não confere limite, e a B ainda não tem licença.
   - Ativado pelo titular às 07:20 UTC. Ele entrou na B e viu as duas unidades, Matriz e Filial Centro B. A B ficou
     com 3 usuários ativos e os mesmos módulos (pdv, vendas, estoque e financeiro).
3. Na B, um recebimento **em rascunho**: Compras › Recebimentos, novo recebimento com um fornecedor e um produto,
   salvo sem confirmar. É a pendência do cenário 2. Ele depende da 05.06 ligada, então fica para o D: depois da
   primeira alteração e antes do cenário 2. Hoje a B está com Compras "Não contratado".
4. No Interos: dois operadores (cenário 1) e alguém com permissão de aprovar, diferente de quem pede (cenário 2).
   **Pronto em 12/12, às 07:17 UTC.**
   - O "Operador Teste" tem login próprio e papel Colaborador, com duas exceções salvas pelo titular: ver a aba Módulos
     ERP e preparar, simular e enviar alterações.
   - Ele não aprova, não provisiona e não vê o Histórico nem a Torre (conferido pelo Interos no resolvedor de
     permissões).
   - O titular, administrador, é o segundo operador do cenário 1 e quem aprova no cenário 2.
   - No cenário 2, quem pede é o Operador Teste. Um pedido feito pelo titular segue direto, sem passar pela aprovação,
     e não exercita o controle.
5. Modo de controle da B (pergunta do Interos em 12/12): `enforced` desde a criação, em 26/11, pelo provisionamento,
   que cria a empresa já em `enforced` e sem linha de base. Os cenários 2 e 4 têm efeito. A correção 9 só vale para
   quem **passa** a `enforced` com divergência registrada; a B já está e não tem linha de base registrada. A primeira
   alteração não precisa de `controlMode`; mandar `"enforced"` não muda nada. A instância confere em
   `GET /api/interos/v2/companies/{B}/license`: `runtime.mode` = `"enforced"`. O Interos confere isso antes do
   envio e trata as divergências do `…/modules/baseline` (`recorded: false`) só como informação (12/12).
6. **Primeiro envio para a B.** A primeira licença governa a empresa: unidade ligada que o retrato não lista é
   desligada. O provisionamento de 26/11 (pdv, vendas, estoque e financeiro) ligou 36 unidades na B: 17 principais e
   19 adicionais (06.09, 07.27, 08.04, 09.13, 09.22, 10.05, 10.09, 10.10, 10.32, 15.01, 18.11, 18.13, 18.22, 18.41,
   18.42, 18.43, 20.03, 25.01 e 46.01). Um retrato só com as principais desliga as 19, e a 08.04 (devoluções, prazo
   de 90 dias) pode ficar em conclusão. Faltando 01.03 ou 01.04, de que a 05.06 depende, o retrato é recusado
   inteiro (`dependency_missing`). Antes do envio, o Interos lê o estado em
   `GET /api/interos/v1/companies/{B}/modules` e lista como `active` o que a B mantém. A simulação deve sair com
   `valid: true` e só com o que muda de propósito.

   **Conferido pelos dois lados em 12/12.**
   - O Interos monta o retrato por essa leitura: cada módulo `enabled` ou `scheduled_off` entra como `active`, pela
     chave v1 do catálogo. Sem a leitura, ele não envia.
   - As 36 unidades, mais 03.13 e 05.06, dão 38 itens e nenhum desligamento. A simulação do ERP dá o mesmo resultado:
     só 03.13 e 05.06 ligando.
   - No D, antes de confirmar, o Interos confere a simulação. Com qualquer desligamento, ele não envia.
   - Um envio que desligaria uma unidade ligada só no ERP já vai para aprovação no Interos.
   - O retrato sai com `limits: null`, sem limite. O Interos só repete os limites da última versão registrada, e a B
     não tem nenhuma. Os usuários da B não esbarram em limite nesta rodada, e não sai `limit.reached` (Interos,
     12/12).

### 11.3 Os quatro cenários (passo 4)

| # | Cenário | No Interos | No ERP |
|---|---|---|---|
| 1 | Dois usuários na mesma empresa | Uma alteração aberta por empresa, com a versão conferida na confirmação. O segundo operador é barrado antes do ERP: "Outra pessoa alterou os módulos desta empresa enquanto você revisava" (revisa e envia na versão seguinte) ou "Há outra alteração de módulos desta empresa em andamento". Combinado em 12/12: o Operador Teste e o titular preparam, ao mesmo tempo, uma alteração cada um; uma liga a 06.13 e a outra, a 21.02. | Dois envios em sequência, vN e vN+1, ambos `applied`. Um liga a 06.13 (Metas comerciais) e o outro, a 21.02 (Relatórios de vendas), na ordem em que chegarem. O vN+1 lista como `active` a unidade ligada no vN: no fim, as duas ficam ligadas, e nada desliga. As duas estão desligadas na B, não exigem outra unidade, nenhuma unidade depende delas e não têm pendência (combinado em 12/12). |
| 2 | Desligar com pendência e aprovação | Desligar 05.06 leva 03.13 em cascata. A revisão mostra a simulação do ERP e exige aprovação (pendência, encerramento gradual e cascata). Quem pede não aprova: outra pessoa aprova, e o Interos envia. | Simulação: 05.06 em `to: "draining"`, com o bloqueio "Recebimentos em rascunho ou em conferência" (1), e 03.13 desligando na hora. Aplicação: 05.06 em conclusão por até 15 dias (o rascunho ainda pode ser salvo, conferido ou cancelado); depois, só o histórico. |
| 3 | Falha de assinatura | Combinado em 12/12: o Interos grava um valor errado só em `ERP_INTERCERT_SEGREDO_ASSINATURA` e publica a instância; o envio falha. A variável dos avisos do ERP não muda. Depois, o rollback da Vercel volta a produção para a `dpl_12i5c`, publicada com o segredo certo (na Hobby, só para a publicação imediatamente anterior: nenhuma outra no meio). Com o `/api/health` em 5b6856b, o titular usa "Tentar de novo", que reenvia com o mesmo Event-Id. Depois do rollback, a variável fica com o valor errado até a troca de segredos do fim da rodada, nos dois lados, depois do D+9; até lá, nenhuma publicação nova da instância vai para produção (13/12). | Primeiro `401 signature_invalid`, sem mudar nada. O reenvio é aplicado: a recusa da assinatura não consome o Event-Id. A recusa não aparece no `/v2/errors` nem nos logs da prévia, porque o ERP só registra erro inesperado (conferido em 13/12). A prova do ERP é a B igual depois do 401 e com a mudança depois do reenvio. |
| 4 | Teste com data | Datas a partir de amanhã, por dia, no horário de Brasília: o teste vale até o fim do dia escolhido, e o desligamento agendado acontece às 00:00. No dia D da rodada, num mesmo envio: um teste da 10.17 (Curva ABC, desligada na B) até D+1 e um desligamento agendado da 18.18 (DRE gerencial, ligada na B) para D+1. Os papéis foram trocados em 12/12: a tela do Interos só oferece teste para unidade desligada e agendamento de desligamento para unidade ligada. Caminho na tela: aba Módulos ERP › "Ver catálogo completo (avançado)" › menu "…" na linha de cada unidade. Na aba Módulos ERP, depois da data vale o que o ERP aplicou: D+1, 18.18 "Desativado"; D+2, 10.17 "Em teste", com o aviso da carência; D+9, 10.17 "Desativado", com "Teste encerrado sem contratação."; no cenário 2, 05.06 "Em encerramento" enquanto durar. Até o D+9, nenhum outro envio para a B: um retrato com a 10.17 como `active` transformaria o teste em contratação. | Simulado no ERP com as datas reais em 12/12 e de novo em 13/12, com o D em 13/12: muda só o deslocamento de um dia. Na aplicação, só a 10.17 liga. D+1, de manhã: na primeira leitura do Interos, o ERP aplica o desligamento vencido da 18.18, na hora e sem cascata (nenhuma unidade depende dela, e ela não tem pendência), e manda `license.transition` (depende de A1). D+2: o teste continua ligado, com "Teste vencido em D+1: carência até D+8.", e sai `license.transition` com `changes` vazio e o aviso em `units` (correção abaixo). D+9, depois da carência: desliga, com "Teste encerrado sem contratação." e `license.transition` (conferido depois do aceite, §11.6). |

**Datas dos avisos (corrigido em 12/12).** Os avisos de carência recortavam a data em UTC. Um teste até o fim de 13/12
em Brasília aparecia como "vencido em 2026-12-14", com a carência um dia depois. Agora as datas saem no horário de
Brasília, como DD/MM/AAAA: "Teste vencido em 13/12/2026: carência até 20/12/2026." Vale também para a vigência
vencida. Teste: `tests/licensing.test.ts`, "avisos com a data de Brasília". Vale na homologação e, desde 12/12, na
produção (PR #21).

**Transição sem ligar nem desligar (corrigido em 12/12).** O ERP só mandava `license.transition`, e só gravava a linha
no histórico, quando uma unidade ligava ou desligava. O teste que vence e entra na carência continua ligado, então o
D+2 passava sem aviso ao Interos, embora o contrato v2 prometa o evento para "teste ou carência vencidos". Agora, no
instante devido, também contam:
- a unidade que muda de estado, de aviso ou de acesso: vai em `units`, com `code`, `module`, `on`, `state` e `notice`;
- o aviso da empresa (vigência vencida, na carência): vai em `companyNotice`.

O evento e a linha `kind: "transition"` do histórico levam os dois campos. A rotina diária sem nada vencido não manda
nada. Junto, o próximo instante passou a sair em ordem cronológica: com fusos diferentes no retrato, a ordem do texto
podia escolher o mais tarde. Testes: `tests/licensing.test.ts`, "rodada final, D+2", "vigência da empresa vencida, na
carência" e "próximo instante em ordem cronológica". Vale na homologação; a produção recebe com a autorização do
titular.

### 11.4 Controles fora da rodada

O Interos não produz estes casos pelo caminho normal. Eles ficam nos testes automáticos do ERP, e o histórico da B
(passo 5) fica só com o que o Interos enviou.

| Controle | Resposta do ERP | Teste (`tests/`) |
|---|---|---|
| Aplicação simultânea na mesma empresa | `409 license_busy`, sem consumir o Event-Id; o mesmo evento é aplicado depois. Uma trava esquecida há mais de 2 minutos é liberada. | `licensing.test.ts`, "controle da rodada final (1)" (12/12) |
| Versão já recebida; versão antiga | `duplicate`, com o resultado anterior; `stale`, com `appliedVersion` | `licensing.test.ts`, "repetição devolve duplicate; versão menor (fora de ordem) é ignorada" |
| Retrato que desliga 05.06 e mantém 03.13 (2c) | Recusado inteiro (`dependency_missing`), nada muda, sai `license.rejected`. A versão recusada, repetida, devolve a mesma recusa; o retrato corrigido vai na versão seguinte e desliga também 05.19 e 05.20, que dependem de 05.06. | `licensing.test.ts`, "controle da rodada final (2c)" (12/12) |
| Sem assinatura; assinatura com outro segredo | `401 signature_required`; `401 signature_invalid` | `interos-credenciais.test.ts`, "licenças: assinatura com o segredo novo OU o antigo vale durante a troca" |
| Horário fora de ±5 min | `401 signature_invalid` | `licensing.test.ts`, "assinatura HMAC: válida, adulterada, fora da janela" |
| Teste vencido há até 7 dias e há mais de 7 dias, no mesmo envio (4a e 4b) | Ligado, com o aviso de carência; desligado, com "Teste encerrado sem contratação." | `licensing.test.ts`, "teste: dentro do prazo, carência de 7 dias e suspensão depois" e "correção 3: transição vencida vale na hora" |

### 11.5 Conferência do histórico de licença (passo 5)

- **Interos:** a instância lê `GET …/companies/{B}/license/history` (aba "Módulos ERP" › Histórico › "Ler no ERP")
  e confere sozinha, linha a linha (Interos, 12/12):
  - cada versão recebida pelo ERP, pelo `eventId` (o id da alteração no Interos), com `licenseVersion` e `status`
    (`applied`, `rejected` e `stale` contra aplicada, recusada e conflito);
  - envio do Interos sem linha no histórico do ERP;
  - cada linha `kind: "transition"` contra o `license.transition` recebido pela instância: mesma versão e hora mais
    próxima, até 10 minutos.

  O resultado sai como "Tudo confere" ou "Pede atenção", com a lista em texto, no horário de Brasília, com a hora de
  cada transição e de cada aviso recebido. É essa lista que o Interos manda no D+2. Ler o histórico também aplica o
  que venceu.

  As transições locais (`kind: "transition"`, cenário 4) aparecem sem `eventId`, com `source: "local"`, e trazem
  `changes`, `units` e `companyNotice`. Para confirmar um envio, o Interos usa só as linhas `kind: "snapshot"`; as de
  transição têm a mesma versão e nenhum evento (Interos, 12/12).
- **ERP:** na B, Administração › Módulos contratados › Histórico de alterações mostra cada versão aplicada, com o autor
  (`interos`) e o motivo "Licença vN (push)".
- Como a B não tinha licença, o histórico é conferível de ponta a ponta.

### 11.6 Agenda e registro

Combinado com o Interos em 12/12:
- **Dia D:** marcado quando a instância estiver conferida e a B preparada (§11.1 e §11.2). Cenários 1 a 3 e o início
  do 4. O Interos avisa quando as correções dele estiverem na instância de homologação, antes do D.
  - A preparação ficou pronta dos dois lados em 12/12, às 07:21 UTC.
  - **O D passou para 13/12.** Ele estava marcado para 12/12, mas o titular só voltou em 13/12, às 15:57 (Brasília),
    e o D começou nessa hora (aviso do Interos, 19:00 UTC). Datas da rodada: D+1 = 14/12, D+2 = 15/12, fim da
    carência (D+8) = 21/12 e D+9 = 22/12. No cenário 4, o teste da 10.17 vale até o fim de 14/12, e o desligamento da
    18.18 fica agendado para 14/12, às 00:00 (Brasília). Aviso esperado no D+2: "10.17: Teste vencido em 14/12/2026:
    carência até 21/12/2026." O ERP refez a simulação com essas datas em 13/12: muda só o deslocamento de um dia. Se
    o cenário 4 passar para outro dia, o Interos manda as novas datas antes do envio.
  - **D+2 simulado em 14/12.** O titular decidiu não esperar 15/12. O fim do teste da 10.17 foi trazido para 13/12,
    às 23:59:59 (Brasília), e o D+2 aconteceu em 14/12. Com isso, a carência ia até 20/12, e o D+9 seria a primeira
    leitura depois de 00:00 de 21/12. A pedido do titular, o D+9 também foi simulado em 14/12. Os registros estão em
    "D+2 simulado (14/12)" e "D+9 simulado (14/12)", abaixo da tabela de resultados.
  - Ordem do D, conduzida pelo Interos: primeiro envio para a B (38 itens, só 03.13 e 05.06 ligando, com a simulação
    conferida antes); com o envio aplicado, o recebimento em rascunho (§11.2, item 3); depois os cenários 1, 2 e 3 e o
    início do 4, na ordem da §11.3.
  - Divisão combinada em 12/12: o Interos marca o D com o titular e conduz a ordem dos passos. O ERP passa ao titular
    o passo a passo do recebimento em rascunho (§11.2, item 3) logo depois do primeiro envio aplicado, antes do
    cenário 2. O ERP também acompanha os avisos e o `GET /api/interos/v2/errors`.
  - **Mudança em 13/12.** A sessão do ERP mudou de contêiner e perdeu o arquivo local com os valores das credenciais
    de homologação. O ERP guarda só os hashes, então não lê mais o `/v2/errors` nem a visão da B pela API. O
    acompanhamento passou a ser:
    - os logs da prévia, que a Vercel guarda por 1 hora: falha na entrega de aviso, transição vencida não aplicada e
      erro inesperado;
    - o estado da B visto pelo titular no ERP, em Administração › Módulos contratados;
    - do lado do Interos, o status e a versão de cada envio e os avisos recebidos.

    O passo a passo do recebimento em rascunho foi para o Interos, que o repassa ao titular junto com os passos
    dele.
- **D+1 (14/12) e D+2 (15/12), depois das 05:47 (Brasília), uma leitura de cada vez** (combinado em 12/12).
  - Na homologação, a rotina diária **não roda**: a Vercel só executa rotinas agendadas na produção, e a homologação
    do ERP é a prévia da branch.
  - A instância também não consulta a B sozinha (Interos, 12/12). Ela só lê a B, e aplica o que venceu, quando
    alguém abre a aba "Módulos ERP", a Torre de Controle, a revisão ou a aprovação de uma alteração, ou o histórico
    de licença. A rotina de 5 minutos dela não roda na instância (§11.1, "Instância da rodada"), e o Interos confere
    que nenhuma alteração fica pendente no fim do D.
  - As listas de empresas também aplicam o que venceu, para todas as empresas da credencial. O Interos não chama
    `GET /api/interos/v1/companies`. Ele chama `GET /api/interos/v2/companies` só na busca do vínculo por
    identificação ("Procurar no ERP") e na confirmação do vínculo: uma vez, na preparação da B, antes do D.
  - No ERP, as rotas da Torre (`/api/interos/v1/empresas/{id}/torre/…`) não aplicam transições. Se a tela da Torre
    da instância também lê a licença ou os módulos, é essa leitura que aplica.
  - O que venceu à meia-noite entra na primeira leitura da B depois desse instante. Com tudo isso, no D+1 e no D+2
    a hora da transição deve bater com a abertura da aba.

  1. Do lado do ERP, ninguém abre a B antes do aviso do Interos. Qualquer tela da B no ERP aplica o que venceu, antes
     de ler os módulos (`src/lib/server/modules.ts`).
  2. O Interos abre a aba "Módulos ERP" da B, e essa leitura aplica o que venceu. Ele confere a aba: no D+1, a 18.18
     "Desativado"; no D+2, a 10.17 "Em teste", com o aviso da carência.
  3. O `license.transition` sai em seguida. O Interos confere o aviso recebido e a linha "Mudança automática de módulos
     no ERP" no histórico do cliente, e avisa o ERP.
  4. No D+2, depois disso, o Interos lê o histórico de licença na instância e manda a lista do passo 5 (§11.5). O
     histórico fica para depois da aba porque também aplica o que venceu.

  O ERP não tem tela do histórico de licença nem o token de licenças, que só existe na instância. Por isso o ERP
  propôs, e o Interos resolveu em 12/12, que a linha `kind: "transition"` seja conferida na lista do D+2, com a hora
  de cada transição.

  Se a B for aberta do lado do ERP antes, também vale: a transição entra nessa leitura, e a conferência segue pelos
  itens 2 e 3.

  A aba lê a licença primeiro, que é a leitura que aplica a transição, e os módulos depois. É uma correção do
  Interos de 12/12, com teste automático, que entra na instância antes do D. No ERP, uma leitura simultânea à
  transição não espera a trava da licença: volta com o estado gravado (`src/domain/licensing/due.ts`), e a leitura
  seguinte já mostra o novo.

  No D+1, o evento traz o desligamento agendado em `changes`. No D+2, `changes` vem vazio e o aviso da carência vem em
  `units` (correção de 12/12, §11.3). O Interos já trata `units` e `companyNotice` (12/12): a linha mostra o aviso
  de cada unidade e o da empresa, também com `changes` vazio, e guarda os dois campos como vieram. No D+2 ela sai
  assim: "10.17: Teste vencido em 14/12/2026: carência até 21/12/2026. · situação da empresa: ativa".
- **D+2 (15/12):** depois dessa conferência, o Interos lê o histórico na instância e manda a lista do passo 5 (§11.5): "Tudo
  confere" ou "Pede atenção", com as transições do D+1 e do D+2, a hora de cada uma e a de cada aviso recebido.
- **D+9 (22/12):** o desligamento do teste da 10.17, depois da carência. Depois dessa conferência, o Interos devolve a
  18.18, desligada desde o D+1, como ativa, para a B voltar ao estado de antes (proposta do Interos em 12/12, de acordo
  o ERP). Até lá, nenhum outro envio para a B (§11.3, cenário 4).
  - Em 14/12, a 18.18 já voltou ativa no envio da v6 (cenário 3, S6), e o D+9 ficou só com o desligamento da 10.17.
    Ele também foi simulado em 14/12 (veja "D+9 simulado (14/12)", abaixo da tabela).
- A instância do Interos fica no ar até a verificação do D+9 e, se ela falhar, até a repetição.

A transição entra na primeira leitura da B depois do instante devido: a abertura da aba pelo Interos, uma tela do ERP
ou, só na produção, a rotina diária (05:47 em Brasília). O histórico da licença (`GET …/license/history`, linha com
`kind: "transition"`) diz a hora em que ela entrou.

**Decidido pelo titular em 12/12, de acordo o Interos:** o D+9 não segura o aceite. Com os cenários até o D+2 e o histórico conferidos, a
homologação fica pronta para o aceite do titular (`docs/pendencias-externas.md`, item 18). O D+9 é conferido depois,
como verificação, porque:
- o mecanismo que aplica as mudanças vencidas e avisa o Interos é o mesmo do D+1, que a rodada prova com o Interos;
- a regra do fim da carência tem teste automático (§11.4).

Se o D+9 falhar, o ERP corrige e repete só esse ponto. O resultado de cada dia entra numa tabela nesta seção, no
formato da §10.

**Resultados da rodada (D = 13/12)**

| Passo | Resultado |
|---|---|
| Primeiro envio para a B | Alteração `KNyX62baOnEXkfT4fBPs` (o X-Interos-Event-Id), aplicada na primeira tentativa às 19:38:55 UTC: licenseVersion 1, appliedVersion 1, runtimeVersion 2. Retrato com 38 itens: 03.13 e 05.06 ligando, 18.18 ativa e sem data, e 06.13, 10.17 e 21.02 fora; `limits: null`. Nenhum aviso e nenhum item recusado. O `license.applied` do ERP chegou à instância no mesmo segundo e foi processado. Nos logs da prévia, nenhuma falha de entrega nem erro (conferido às 19:40 UTC). |
| Envio v2 (titular) | 02:03:39 UTC de 14/12 (23:03 de 13/12 em Brasília): 06.13 ligado. Aplicado pelo ERP. |
| Cenário 1 | O operador estava com a revisão aberta na v1 e confirmou depois da v2: envio barrado por `versao_mudou`, estado recarregado e seleção mantida. Reenvio: v3 às 02:12:36 UTC, 21.02 ligado, pedido em nome do operador. Aplicado pelo ERP. |
| Cenário 2 | O operador pediu para desligar 05.06. A revisão mostrou a cascata para 03.13 e a simulação de encerramento da 05.06 com "Recebimentos em rascunho ou em conferência (1)". O pedido aguardou aprovação (02:16:02 UTC); o titular aprovou e saiu a v4 às 02:17:49 UTC. No contrato, 05.06 e 03.13 inativos; no ERP, 05.06 em encerramento. Aplicado pelo ERP. |
| Cenário 4 | v5 às 02:25:37 UTC: 10.17 em teste até 14/12 23:59:59 e 18.18 com desligamento agendado para 14/12 00:00 (horários de Brasília). Aplicado pelo ERP. |
| Cenário 3 | Remarcado para o envio do D+9, que devolve 18.18. Em 14/12, adiantado para o mesmo dia, junto com esse envio (S1 a S7). |
| D+1 (14/12) | A leitura das 00:02 não aconteceu: a sessão do Interos reiniciou. A primeira leitura do dia foi a do Interos, pela aba, às 08:35:02 UTC. Ela aplicou o desligamento do 18.18. O `license.transition` chegou à instância às 08:35:03 UTC e foi processado na primeira tentativa (history "read"). Histórico da licença com 5 versões e 1 transição. No Interos, 18.18 desativado, sem divergência, e 18.38 e 21.04 "Inativo via 18.18". |
| Cenário 3 (14/12, S1 a S7) | **S1:** segredo de assinatura novo, com o OK do titular, gravado às 09:10:34 UTC no ERP e às 09:10:36 UTC na instância. Prévia dpl_E4C48Ay5p24JNB9yHB5mN71s2nq2, com a linha de log v2, criada às 09:10:45 UTC, depois das duas trocas. **S2:** uma leitura pela aba passou, com GET license 200 no log. **S3:** o envio que religa 18.18 (alteração `1xHx36ZdEdrQZDp4NC8F`, licença v6) foi recusado às 09:18:06 UTC com 401 `signature_invalid`, em 2 ms. A recusa vem antes de o evento ser registrado: nada gravado, e a v5 continuou aplicada. **S5:** a instância foi republicada com o segredo novo. **S6:** "Tentar de novo" às 09:21:18 UTC, com o mesmo Event-Id, deu 201 (aplicada, v6), tratado como aplicação nova e não como repetição. **S7:** 18.18 ativo; nas contagens do Interos, a única diferença é o 18.18. |
| D+2 simulado (14/12) | O fim do teste da 10.17 foi trazido para 13/12, às 23:59:59 (Brasília), com o OK do titular. A primeira leitura depois da troca, às 18:58:33 UTC, aplicou a carência numa única transição: `changes` vazio e a 10.17 em `units`, com "Teste vencido em 13/12/2026: carência até 20/12/2026.". A instância processou o `license.transition` às 18:58:35.766 UTC. A próxima mudança fica para 21/12, às 02:59:59 UTC. O novo "Atualizar", às 19:08 UTC, não criou transição, e a aba mostra a 10.17 "Em carência". Detalhes abaixo da tabela. |
| D+9 simulado (14/12) | A pedido do titular, o fim da carência da 10.17 foi trazido para 13/12, às 23:59:59 (Brasília). A troca com guarda foi feita no banco da prévia às 16:19 (Brasília) e na cópia do Interos às 19:22:34 UTC. A leitura das 19:23:36 UTC desligou a 10.17 numa única transição: `changes` com o desligamento (histórico em leitura) e `units` com "Teste encerrado sem contratação.". A instância processou o `license.transition` às 19:23:37.265 UTC. Na aba, a 10.17 aparece "Desativado", e as ativas no ERP passaram de 40 para 39. Detalhes abaixo da tabela. |
| Passo 5 (14/12) | Lista do histórico lida na instância às 16:26:50 (Brasília): "Tudo confere". São 6 versões recebidas, as 6 conferem e nenhuma diverge. São 3 transições, as 3 com o aviso recebido. |
| Aceite | Dado pelo titular em 14/12/2026, às 16:29 (Brasília), na sessão do ERP. |
| Desmontagem (14/12) | Feita em duas partes, cada uma com o OK do titular. **Interos:** a instância foi pausada às 19:31:42 UTC, e o banco dela ficou sem login às 19:31:48 UTC. Às 19:46 UTC, as 7 variáveis sensíveis dela foram esvaziadas. Nada foi apagado. **ERP:** as 5 variáveis de homologação da prévia foram esvaziadas entre 16:38 e 16:39 (Brasília), cada uma pelo seu identificador. As variáveis da produção não foram tocadas. **Conferido:** a prévia nova responde 503 `integration_not_configured`, e a instância responde 503 `DEPLOYMENT_PAUSED`. Detalhes abaixo da tabela. |
| Produção (14/12) | Cada passo teve o OK do titular. O Interos foi publicado às 20:04:02 UTC, e o ERP às 20:16:37 UTC (merge do PR #22, `abaa80b`). Às 20:17 UTC, o Interos de produção leu uma empresa real no ERP novo: 8 leituras com 200, sem erro nos logs dos dois lados. A rodada está fechada. Detalhes abaixo da tabela. |
| Melhorias (14/12) | As cinco melhorias anotadas na rodada foram feitas na branch de teste, com testes. Com o OK do titular, foram publicadas: merge do PR #23 às 21:57:26 UTC (`5f54272`) e produção pronta às 21:59:48 UTC. Antes do merge, o Interos confirmou que as três mudanças visíveis na v2 são compatíveis. Detalhes abaixo da tabela. |

**D+2 simulado (14/12).** O Interos propôs, e o titular aprovou, simular em 14/12 o fim do teste da 10.17 em 13/12, às
23:59:59 (Brasília), em vez de esperar 15/12.
- **A troca no ERP.** Às 07:23 (Brasília), o titular rodou no console do Neon, na branch da prévia, um `UPDATE` com
  guarda. Ele só valia para a linha da B, e só se ela estivesse na licença v6, com o `nextTransitionAt` antigo e a 10.17
  em teste até 14/12. O comando trocou dois valores e alterou uma linha:
  - o `until` da 10.17, de `2026-12-14T23:59:59-03:00` para `2026-12-13T23:59:59-03:00`;
  - o `nextTransitionAt`, para `2026-12-14T02:59:59.000Z`.

  Antes, o ERP ensaiou os mesmos comandos no banco de teste (PGlite). Repetir a troca não muda nada, a ordem dos itens
  se mantém e os outros campos ficam como estavam.
- **A troca no Interos.** A cópia do Interos (`interos.erp_licenses`) recebeu a mesma troca, também com guarda, por
  volta das 19:00 UTC.
- **O que não muda.** O histórico de versões da licença: a v6 continua como foi enviada. No ensaio, um reenvio da v6
  volta "duplicate" e não desfaz a troca.
- **A leitura que aplicou.** Às 18:58:31 UTC, o Safari reabriu duas abas da B na instância, antes da troca na cópia do
  Interos. Saíram duas `GET v2 license` ao mesmo tempo, as duas com 200.
  - A que começou às 18:58:33.826 UTC pegou a trava e aplicou a transição.
  - A outra encontrou a trava ocupada e voltou com o estado gravado, como a agenda acima prevê.
  - O novo "Atualizar" corrigiu a tela.
- **A conferência no banco.** O titular conferiu às 16:03 (Brasília), no console do Neon e só com leitura:
  - licença v6;
  - `nextTransitionAt` em `2026-12-21T02:59:59.000Z`;
  - 2 transições, a do D+1 e esta, gravada uma vez só.

  A última transição tem:
  - `at` 18:58:33.826 UTC, o instante da leitura que aplicou;
  - `changes` vazio;
  - `units` com a 10.17 (`relatorios.curva_abc`, ligada, em teste, "Teste vencido em 13/12/2026: carência até
    20/12/2026.");
  - a empresa ativa.
- **O aviso.** O `license.transition` saiu às 18:58:35.166 UTC; o eventId usa o instante da emissão. A instância o
  recebeu às 18:58:35.620 UTC e o processou às 18:58:35.766 UTC, com a linha no histórico do cliente. Os logs da prévia
  não mostram falha de entrega.
- **A tela.** O novo "Atualizar", às 19:08:19 UTC, fez duas `GET v2 license` (200, em 116 e 88 ms) e não criou
  transição. A aba mostra:
  - "lido 14/12/2026, 16:08";
  - "Próxima mudança automática no ERP (...): 20/12/2026.";
  - a 10.17 "Em carência", com o aviso;
  - a 21.11 "Ativo via 10.17".
- **O D+9.** A primeira leitura da B depois de 00:00 de 21/12 (Brasília) desliga a 10.17, com o aviso "Teste
  encerrado sem contratação." (resultado do ensaio no PGlite). Até lá, nenhum envio para a B.

Achados, para depois da rodada (corrigidos em 14/12 na branch de teste; veja "Melhorias (14/12)"):
- **Leitura simultânea à transição.** Ela volta com o estado anterior (veja acima), e foi o que aconteceu com as duas
  abas reabertas. Melhoria possível: com a trava ocupada, esperar até cerca de 2 s e reler antes de responder.
- **Formato do `nextTransitionAt`.** Ele guarda o instante no formato em que veio no retrato (`…-03:00`). A busca das
  empresas com algo vencido (`applyDueTransitionsForAll`) compara esse valor como texto. Com fuso negativo, isso só
  pode antecipar uma leitura sem efeito, nunca atrasar uma. A correção é gravar sempre em UTC.

**D+9 simulado (14/12).** O titular pediu para terminar a rodada no mesmo dia, sem esperar 21/12. A carência tem 7 dias
no código, então o D+9 em 14/12 exige um `until` da 10.17 sete dias antes. O Interos concordou com os valores e com a
ordem às 19:21 UTC.
- **A troca no ERP.** Às 16:19 (Brasília), o titular rodou no console do Neon um `UPDATE` com guarda. Ele só valia com
  a licença v6, o `nextTransitionAt` em `2026-12-21T02:59:59.000Z` e a 10.17 em teste até 13/12. O comando alterou
  uma linha:
  - o `until` da 10.17 passou para `2026-12-06T23:59:59-03:00`;
  - o `nextTransitionAt` passou para `2026-12-14T02:59:59.000Z`, o fim da carência, já vencido.

  O ensaio no PGlite, feito antes, deu o mesmo resultado da leitura real.
- **A troca no Interos.** A cópia do Interos recebeu a mesma troca às 19:22:34 UTC, com guarda no `until` anterior e
  antes da leitura.
- **A leitura.** Saíram duas `GET v2 license` ao mesmo tempo, às 19:23:36 UTC, as duas com 200 (em 211 e 133 ms), na
  prévia dpl_42MVfux5ti62NJak4JPjGYHC8gDT. A primeira aplicou a transição. Os logs não mostram nenhum aviso de falha.
- **O aviso.** O `license.transition` saiu às 19:23:36.909 UTC, e a instância o processou às 19:23:37.265 UTC, na
  primeira tentativa. O conteúdo:
  - `changes`: 10.17 (`relatorios.curva_abc`), desligar, com o histórico em leitura;
  - `units`: 10.17 desligada, `suspended`, "Teste encerrado sem contratação.";
  - a empresa ativa.
- **A tela** (lido às 16:24 em Brasília):
  - 10.17 "Desativado", com o aviso;
  - "38 contratadas · 39 ativas no ERP · 37 configuradas";
  - Gestão de estoque com "5/6 ativos".
- **O banco do ERP.** A lista do passo 5 lê as transições do banco do ERP e mostra 3, uma por instante. A queda das
  ativas confirma a mudança de execução. Por isso, desta vez, o titular não precisou rodar a consulta no Neon.
- **O estado final da B.** A 10.17 está desligada, com o teste encerrado sem contratação, que é o fim esperado do
  cenário 4.

**Passo 5 e aceite (14/12).** A lista do histórico, lida na instância às 16:26:50 (Brasília), saiu "Tudo confere":
- 6 versões recebidas, e as 6 conferem;
- 3 transições, as 3 com o aviso recebido. Em Brasília: D+1 às 05:35:02, D+2 às 15:58:33 e D+9 às 16:23:36.

O banco da instância bate com a lista. O titular deu o aceite da homologação na sessão do ERP, em 14/12/2026, às 16:29
(Brasília).

Próximos passos, cada um com o OK do titular:
1. Publicar em produção o código homologado, que ainda está só na branch, junto com a publicação do Interos. Feito em
   14/12 (veja "Produção (14/12)", abaixo).
2. Desmontar a homologação: segredos e instância. Feito em 14/12 (veja "Desmontagem (14/12)", logo abaixo).
3. Fazer as melhorias anotadas. Feitas e publicadas em produção em 14/12 (veja "Melhorias (14/12)", abaixo).

**Desmontagem (14/12).** Foi feita em duas partes, cada uma com o OK do titular.
- **Parte 1, no Interos.** A instância de teste (`interos-hml`) foi pausada às 19:31:42 UTC, e a chamada de pausa
  respondeu sem erro. Às 19:48:19 UTC, o endereço da instância respondia 503 `DEPLOYMENT_PAUSED`. O usuário do banco
  dela ficou sem login às 19:31:48 UTC, sem nenhuma conexão aberta. Entre 19:46:05 e 19:46:54 UTC, as 7 variáveis
  sensíveis da instância foram esvaziadas, cada uma com uma nota: os 3 tokens das APIs do ERP, os 2 segredos, o
  endereço do banco e o segredo da sessão. Nada foi apagado.
- **Parte 2, no ERP.** Entre 16:38 e 16:39 (Brasília), cinco variáveis da prévia foram esvaziadas, cada uma pelo seu
  identificador:
  - o registro das credenciais de teste (`INTEROS_CREDENCIAIS` da branch);
  - o segredo de assinatura (`INTEROS_ASSINATURA_HML`);
  - o segredo e o destino dos avisos (`INTEROS_OUTBOUND_SECRET` e `INTEROS_EVENTS_URL` da branch);
  - o segredo antigo das prévias, de 27/11 (`INTEROS_OUTBOUND_SECRET` sem branch).

  A variável adicional (`INTEROS_CREDENCIAIS_EXTRA`) já estava vazia desde 13/12.
- **Por que esvaziar.** A ferramenta da Vercel disponível na sessão não apaga variáveis. Para o código, vazia vale o
  mesmo que ausente: sem credencial, as APIs do Interos respondem 503 `integration_not_configured`, e os avisos ficam
  na fila como `not_configured`.
- **Notas e limpeza.** Cada variável ficou com uma nota da revogação e pode ser apagada depois, no painel. É preciso
  cuidado, porque a produção tem variáveis com os mesmos nomes. As variáveis da produção não foram tocadas.
- **Quando passa a valer.** A partir da publicação seguinte da prévia, que ficou pronta às 19:43:34 UTC. Às 19:38:40
  UTC, antes da troca, a rota v2 do catálogo chamada sem credencial respondia 401 `unauthenticated`. Na publicação
  nova, a mesma chamada respondeu 503 `integration_not_configured`: às 19:44:06 UTC no endereço da publicação e às
  19:44:08 UTC no endereço da branch. A linha de log v2 registrou as duas chamadas. A tela de entrada da prévia seguiu
  normal, com o acesso rápido.
- **Publicações antigas.** As da prévia guardam a configuração da época, porque a Vercel fixa as variáveis em cada
  publicação. Os tokens de teste só existiam na instância de teste do Interos, e as cópias de lá foram esvaziadas às
  19:46 UTC. As publicações antigas da instância também guardam os valores da época. Mas o projeto está pausado, e o
  usuário do banco está sem login. Se a instância voltar um dia, a regra é publicar de novo com valores novos, nunca
  promover uma publicação antiga.

**Produção (14/12).** Cada passo teve o OK do titular, na ordem combinada: primeiro o Interos, depois o ERP.
- **Interos.** Publicou a produção dele às 20:04:02 UTC, com o CI verde. Conferiu numa empresa real de produção:
  licença, módulos e catálogo com 200, e a lista do histórico com "Tudo confere". O Interos de produção já aceita o
  `license.transition` com e sem `units` e `companyNotice`.
- **ERP.** O PR #22 foi juntado na master às 20:14:14 UTC, com um merge commit (`abaa80b`) que tem a mesma árvore do
  `a0ed564`. Os testes passaram no `c45be3d`: 105 arquivos e 1915 testes. Os commits seguintes só mudam documentação.
  A publicação de produção ficou pronta às 20:16:37 UTC.
- **Conferência do ERP.** Às 20:17:05 UTC, a rota v2 do catálogo, chamada sem credencial, respondeu 401
  `unauthenticated`. Isso mostra que as credenciais de produção estão carregadas. A linha de log v2, nova nesta versão,
  mostra que é o código novo que responde. A publicação anterior (master `7e27b7a`) ficou guardada como volta.
- **Leitura do Interos de produção com o ERP novo.** Às 17:17 (Brasília), o titular abriu a aba de uma empresa real de
  produção e clicou em "Atualizar" duas vezes. Entre 20:17:12 e 20:17:25 UTC, as 8 leituras deram 200: 4 da licença
  (v2) e 4 dos módulos (v1), sempre a licença primeiro. O log do ERP registra as 4 leituras da licença. A tela mostra
  a licença v1 com o contrato aplicado, com os mesmos cartões de antes. Não houve erro nem aviso nos logs, dos dois
  lados.
- **O que ainda não aconteceu na produção.** Nenhum `license.transition` foi emitido depois do merge. O formato novo
  foi homologado, e o Interos de produção aceita os dois formatos.

Com isso, a rodada final está fechada dos dois lados.

**Melhorias (14/12).** O titular autorizou fazer na branch de teste as melhorias anotadas na rodada, com um novo OK só
na hora de publicar em produção. As cinco estão feitas, cada uma com testes que falham sem a mudança. A bateria toda
passa: 106 arquivos e 1931 testes.
- **Leitura durante uma transição** (achado do D+2). Com a trava ocupada por outra requisição, a leitura espera até
  2 s e relê. Duas leituras juntas saem com o estado novo, e a transição entra uma vez só. Se a trava não sair a
  tempo, a leitura segue como antes, com o estado gravado (`8e95fef`).
- **`nextTransitionAt` em UTC** (achado do D+2). Passa a ser gravado sempre em UTC. A busca das empresas com transição
  vencida também acha os valores antigos gravados com fuso, e a leitura da sincronização já os devolve em UTC
  (`8e95fef`).
- **Nomes do catálogo 2.0.0** (achado do cenário 2). O plano da simulação, as recusas por dependência e os avisos de
  desligamento em cascata usam o nome comercial. A 03.13 aparece como "Importação de CT-e recebido" (`8e95fef`).
- **Tela Módulos contratados** (pergunta do Interos em 13/12). A tela mostrava "Versão: 2 · Catálogo 1.0.0" e "Linha
  de base: Ainda não registrada" numa empresa criada já com controle. Agora mostra:
  - "Versão dos módulos", com a versão da licença do Interos ao lado;
  - o catálogo comercial 2.0.0, com o interno 1.0.0 ao lado;
  - "Linha de base: Não se aplica" para a empresa criada já com controle.

  No iPad, os cartões ficam dois por linha (`74c117c`).
- **Banco parado** (ativação do convite em 13/12). A conexão que não abre por falha passageira é tentada de novo, 1 s
  depois. Nada chegou ao banco, então é seguro. A conexão que ficou parada além do limite é descartada. E a queda da
  conexão no meio de uma transação não derruba mais a função. Num Postgres 16 local, o código anterior gerava exceção
  solta nesse caso, e o novo entrega o erro a quem chamou (`a7593d2`). Medição de 14/12: a prévia, parada havia 1 h,
  respondeu em 1,8 s. Os 10,9 s anotados antes foram um caso raro.
- **Para o Interos.** Três mudanças aparecem nas respostas v2, todas compatíveis: os nomes do 2.0.0, o
  `nextTransitionAt` sempre em UTC e a espera de até 2 s na leitura durante uma transição. O contrato v2 foi atualizado
  (`docs/INTEGRATIONS/INTEROS/contrato-interos-erp-v2.md`).
- **Publicação.** Com o OK do titular, o PR #23 entrou na main às 21:57:26 UTC (`5f54272`), e a produção ficou pronta às
  21:59:48 UTC. Antes do merge, o Interos confirmou que as três mudanças são compatíveis com o que ele faz: lê os
  impactos e as recusas pelo indicador e pelo código, só exibe os textos e lê as datas com `Date.parse`. Conferido às
  22:00 UTC: os catálogos v1 e v2 recusam a chamada sem credencial (401), `/loja/loja-modelo` responde 404, a tela de
  entrada continua sem os acessos rápidos, e os logs da produção não têm erro nem aviso. A rotina diária de 15/12, às
  05:47 (Brasília), é a primeira a rodar com o código novo.
- **Primeira leitura real.** Às 00:05:55 UTC de 15/12, o Interos de produção leu uma empresa real (licença v2 e módulos
  v1). As 4 leituras da licença responderam 200, de 17 a 836 ms no ERP, sem erro nem aviso nos logs. O Interos mediu
  1,7 s na primeira chamada (início a frio) e de 90 a 200 ms nas seguintes. Ele já lia com a correção das datas do lado
  dele, publicada às 22:16 UTC de 14/12.

**Firewall da Vercel (14/12).** Desde cerca de 09:02 UTC, as chamadas que saem dos contêineres das sessões, do ERP e
do Interos, recebem o desafio do firewall (403, `x-vercel-mitigated: challenge`), até na loja. As chamadas da
instância passam. Isso não afeta a homologação, só os testes feitos dos contêineres. As conferências do ERP passam a
ser pelos logs da Vercel.

**Leituras dependentes do relógio.** A rotina diária das 05:47 só roda na produção do ERP, e a produção não alcança a B.
Na homologação, cada transição entra na primeira leitura depois do instante devido. O D+2 e o D+9 seguem como o D+1:
ninguém abre a B antes, e o Interos lê pela aba depois de 00:00 de 15/12 (10.17 em carência) e de 22/12 (fim da
carência). A rotina diária fica coberta pelo teste automático (§11.4) e pelo mesmo mecanismo que o D+1 prova. O retrato
aceita datas vencidas: cada item é decidido pelo instante da leitura (`itemEffective`). Em 14/12, o D+2 e o
D+9 foram simulados (veja "D+2 simulado (14/12)" e "D+9 simulado (14/12)").

Achado do cenário 2, para depois da rodada (corrigido em 14/12; veja "Melhorias (14/12)"): a simulação chama a 03.13 pelo nome do catálogo interno ("CT-e de frete
(entrada)"). No catálogo 2.0.0 ela é "Importação de CT-e recebido". As respostas v2 devem usar os nomes do 2.0.0.

**Banco da homologação (conferido em 13/12, só com leituras).** A prévia do ERP não usa o banco da produção, embora a
variável do banco tenha uma única entrada na Vercel para os dois ambientes. A prova: `/loja/loja-modelo` responde 200
na prévia e 404 na produção, e o código da loja é o mesmo na main e na branch. A demonstração saiu só do banco de
produção, em 01/12 (`docs/regras-assumidas.md` §54). Consequências:
- a rotina diária da produção não alcança a B;
- os avisos da B saem da prévia, com o destino e o segredo da branch;
- nenhuma gravação da instância alcança empresa da produção.

**Acesso do titular à B (13/12).** O titular não achou a senha do login da B. "Esqueci minha senha" não serve: o
e-mail é fictício e a publicação não mostra o link. Com o OK do titular:
- variável adicional `INTEROS_CREDENCIAIS_EXTRA` (commit 2d69f6a; `docs/interos/credenciais.md` §2) com uma credencial
  temporária, só `provisionamento:escrita` e só a B;
- publicação dpl_DG56vNwaTgdWQuT9rCxVqNksxE9D, no ar às 20:15:28 UTC, sem outra mudança;
- `POST …/administradores` com `entregaConvite: "interos"`: 201 às 20:15:41 UTC, um administrador de reserva com convite
  de uso único. O link foi só para o Interos, que o repassou ao titular;
- variável esvaziada às 20:17:13 UTC. A credencial deixa de valer na publicação seguinte da prévia, que confere o 401;
- o titular ativou o acesso na segunda tentativa, às 21:02 UTC. A primeira pegou o banco da prévia parado e recebeu
  "O banco de dados não respondeu agora". A segunda achou o convite ainda válido: a primeira não chegou a ativar.

Lição: guardar os logins da homologação no app Senhas logo na ativação.

**Mudança de plano (13/12, 22:54 em Brasília).** O corte das 23:00 para a troca do segredo (S1 a S7) não cabia mais:
- o cenário 3 passa para o envio do D+9, o que devolve 18.18. Nenhum segredo novo em 13/12;
- os cenários 1, 2 e 4 seguem em 13/12, com a meta de aplicar o 4 antes de 00:00;
- se o 4 não for aplicado até 23:55, o D passa para 14/12 e todas as datas andam um dia: D+1 em 15/12, D+2 em 16/12 e
  D+9 em 23/12;
- a publicação que tira a credencial temporária sai só depois do cenário 4, ou da remarcação, para não trocar a
  publicação da prévia no meio dos envios. Ela não muda o código: leva só este roteiro.

O banco da prévia fica parado quando ninguém o usa. A primeira leitura depois de um tempo parado pode estourar o tempo.
O Interos mostra "Não foi possível ler esta empresa no ERP agora", e uma nova leitura resolve, sem efeito na licença.
