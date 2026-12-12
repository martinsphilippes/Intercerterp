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
| 6 | Credenciais de homologação e produção | **Em andamento.** Homologação: cadastradas em 27/11 (a de licenças restrita às empresas do piloto) e usadas na rodada da §10. Produção: registradas no ERP em 29/11, as três sem lista (a de licenças alcança só as empresas ligadas ao Interos, `credenciais.md` §4), e em uso pelo Interos desde 01/12. | §6 |

## 2. Correções de comportamento

| # | Prioridade | Correção | Teste |
|---|---|---|---|
| 1 | Alta | `POST /empresas` com outra `Idempotency-Key` nunca refaz a criação. A empresa já criada volta **como está** (`200`, `criacao: "ja_existia"`, `aviso`): não voltam módulos, unidade inicial nem situação (empresa inativada continua inativa). Implantação incompleta só completa as etapas que faltam. | `interos-provisionamento` ("correção 1") |
| 2 | Alta | O teto da empresa (suspensa, somente leitura, vigência vencida depois da carência) vale para **todas** as unidades, inclusive NF-e, NFC-e, NFS-e, Banco Intercert e Canais. O direito preservado continua registrado (`preservedAccess`) e volta na reativação. Só um item `inactive` explícito, ou a saída de uma dependência, encerra o direito. | `licensing` ("correção 2") |
| 3 | Alta | Teste, carência, agendamentos, fim de vigência, operações agendadas e desligamentos em conclusão valem **na hora**. A primeira requisição da empresa, ou leitura do Interos (licença, sincronização, histórico, módulos e as listas `GET /v2/companies` e `GET /v1/companies`, que aplicam o vencido de todas as empresas listadas), depois do instante aplica. Com a consulta do Interos a cada 5 minutos, o atraso máximo é de 5 minutos. O histórico de licença mostra a transição (`kind: "transition"`). A rotina diária fica como rede de segurança. | `licensing` ("correção 3") |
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
  passam a `2.0.0`, na homologação e, desde o PR #20, na produção. O Interos ainda vai importar, na produção (ele
  não tem homologação desde 01/12). Como o conteúdo é o mesmo da proposta, a diferença sai vazia;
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

Desde 01/12 o Interos de produção usa o ERP de produção. A rodada final usa uma **instância do Interos ligada à
homologação do ERP** (a prévia da branch `claude/eager-tesla-oark2w`), que o Interos está montando. Nada desta rodada
passa pela produção, de nenhum dos lados.

### 11.1 Antes da rodada: ambiente

| # | O que acertar | Por quê | Quem faz |
|---|---|---|---|
| A1 | **Destino dos avisos.** `INTEROS_EVENTS_URL` da prévia aponta hoje para `https://interos-two.vercel.app/api/webhooks/erp`, que desde 01/12 é o Interos de produção. Trocar pelo endereço de avisos da instância de teste e pôr em `INTEROS_OUTBOUND_SECRET` da prévia o mesmo valor do `ERP_INTERCERT_SEGREDO_EVENTOS` dela. Publicar a prévia de novo. | Sem isso, os avisos da rodada (`license.applied`, `license.rejected`, `license.transition`) vão para o Interos de produção e a instância de teste não os recebe. O cenário 4 e a conferência do histórico dependem deles. | Endereço: o ERP, com a autorização do titular (não é segredo). Segredo: o titular, direto na Vercel. |
| A2 | **Credenciais da instância de teste:** os três tokens `interos-*-hml` e o segredo de assinatura (`INTEROS_ASSINATURA_HML` no ERP). | O ERP guarda só os hashes. Se os valores de 27/11 não estão no cofre do Interos, gere três novos (`credenciais.md` §7, passo a passo da homologação), troque as entradas no `INTEROS_CREDENCIAIS` da prévia e publique. | O titular, no próprio computador. |
| A3 | **Empresa vinculada à instância de teste.** A empresa A continua vinculada à conta do Interos usada em 27/11. Com outra conta, o vínculo responde `409 empresa_ja_vinculada`, e o ERP não tem tela para desvincular (contrato v1 §20). | Saídas: (a) vincular de novo a empresa A com a **mesma** `contaInterosId` de 27/11 (a listagem de empresas vinculadas do provisionamento mostra qual é) e um código de vínculo novo: o ERP responde 200 e devolve a empresa como está; (b) vincular a empresa B do piloto, se o cartão "Vínculo com o Interos" dela mostrar que não tem vínculo; (c) criar uma empresa pelo provisionamento: a licença inicial só entra depois de pôr o id dela em `empresas` da `interos-licencas-hml` e publicar a prévia (§10). | O Interos escolhe. O código de vínculo é gerado pelo administrador da empresa, na homologação do ERP. |
| A4 | **Versão da licença.** A empresa A está na versão 2 no ERP (27/11). A instância nova continua da 3 em diante: leia `appliedVersion` em `GET …/companies/{id}/license` antes do primeiro envio. | Versão já recebida responde `duplicate` com o resultado antigo, mesmo com conteúdo diferente, e nada é aplicado. Versão que nunca chegou, mas não passa da aplicada, responde `stale`. | O Interos. |

A API de licenças não depende do vínculo na homologação: a credencial restrita alcança as empresas da lista, ligadas
ou não (`credenciais.md` §4). O vínculo serve às telas do Interos.

### 11.2 Preparação dos dados (ERP de homologação)

1. Na empresa da rodada, 05.06 Recebimento de mercadorias ligado. A empresa A já tem, com 03.13, desde a licença
   versão 2.
2. Um recebimento **em rascunho**: Compras › Recebimentos, novo recebimento com um fornecedor e um produto, salvo sem
   confirmar. É a pendência do cenário 2.
3. Um segundo operador no Interos, para o cenário 1.

### 11.3 Os quatro cenários (passo 4)

| # | Cenário | Como fazer | O que o ERP responde |
|---|---|---|---|
| 1 | Dois usuários na mesma empresa | Dois operadores do Interos mudam a licença da mesma empresa ao mesmo tempo. | Um retrato por vez. O que chega durante uma aplicação recebe `409 license_busy` e pode repetir em instantes. Depois: versão já recebida → `duplicate`, com o resultado anterior; versão nova que não passa da aplicada → `stale`, com `appliedVersion`. |
| 2 | Desligar com pendência e aprovação | (a) Simular o desligamento de 05.06 e 03.13 juntos. (b) Aprovar no Interos e aplicar. (c) Controle: um retrato que desliga 05.06 e mantém 03.13 ligado. | (a) `simulation.impacts`: 05.06 em `to: "draining"`, com o bloqueio "Recebimentos em rascunho ou em conferência" (1); 03.13 desliga na hora. (b) 05.06 fica em conclusão por até 15 dias: o rascunho ainda pode ser salvo, conferido ou cancelado; depois, só o histórico. (c) O retrato inteiro é recusado (`dependency_missing`: 03.13 depende de 05.06), nada muda e sai `license.rejected`. O retrato corrigido usa a versão seguinte: repetir a versão recusada devolve a mesma recusa. |
| 3 | Falha de assinatura | Enviar uma gravação com a assinatura errada. Depois, reenviar com o mesmo `X-Interos-Event-Id` e a assinatura certa. | `401 signature_invalid` e nada muda. O reenvio corrigido é aceito: a recusa da assinatura não consome o Event-Id. Sem assinatura: `401 signature_required`. Horário fora de ±5 min: `401 signature_invalid`. |
| 4 | Teste com data | Num retrato, três itens: (a) em teste com `until` há mais de 7 dias; (b) em teste com `until` ontem; (c) `suspension_scheduled` com `effectiveAt` daqui a 5 minutos. | (a) Desligado na hora: "Teste encerrado sem contratação." (b) Continua ligado: "Teste vencido em D: carência até D+7." (c) Ligado até o instante; no primeiro acesso depois dele, desliga e sai `license.transition` (depende de A1). |

**A confirmar pelo Interos:** se os cenários 1 e 2 são estes. O cenário 1 foi lido como concorrência entre dois
operadores (não como limite de usuários da empresa); o 2, como desligamento com pendência no ERP e aprovação no
Interos. Os quatro passaram na homologação local do Interos (26/11), cujo roteiro está no repositório dele.

### 11.4 Conferência do histórico de licença (passo 5)

- **Interos:** para cada empresa da rodada, lê `GET …/companies/{id}/license/history` e confere, um a um, com o que
  enviou: `licenseVersion`, `eventId` e `status` (`applied`, `rejected`, `stale` ou `duplicate`). As transições locais
  (`kind: "transition"`) aparecem sem `eventId`, com `source: "local"`.
- **ERP:** na empresa da rodada, Administração › Módulos contratados › Histórico de alterações mostra cada versão
  aplicada, com o autor (`interos`) e o motivo "Licença vN (push)".
- As versões 1 e 2 da empresa A são de 27/11, enviadas pela instância daquele dia, cujos dados de teste o Interos
  apagou. Elas aparecem no ERP e não no Interos: é esperado.

### 11.5 Registro

O resultado entra numa tabela nesta seção, no formato da §10. Com os quatro cenários e o histórico conferidos, a
homologação fica pronta para o aceite do titular (`docs/pendencias-externas.md`, item 18).
