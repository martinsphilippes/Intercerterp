# Contrato Interos ↔ ERP Intercert — v2

> **Situação:** IMPLEMENTADO (26/11/2026), com as decisões do titular incorporadas (§0).
> - Código: `src/app/api/interos/v2/*` e `src/domain/licensing/*`.
> - Testes: `tests/licensing.test.ts`, rodando também sobre o Postgres.
> - A v1 (`docs/modulos/contrato-interos-erp-v1.md`) continua disponível em paralelo.

## 0. Decisões do titular (26/11/2026)

| # | Decisão | Onde está no código |
|---|---|---|
| 1 | Unidade dependente de integração externa (NF-e, NFC-e, NFS-e, Banco Intercert) e unidade em desenvolvimento (Canais) **só são vendáveis depois da homologação**. Quem já tem mantém o acesso. | `units-v2.generated.ts` (`sellable`) e `planLicense` (`not_homologated`, `preserved_access`) |
| 2 | Carência de **7 dias** depois do vencimento da vigência sem renovação; depois, somente leitura. Teste vencido: **7 dias** de carência antes de suspender. | `LICENSE_POLICY`, `companyCap` e `itemEffective` |
| 3 | Limite de documentos fiscais **nunca bloqueia** a emissão: só avisa e gera o evento `limit.reached` com `blocking: false`. | `noteFiscalDocumentUsage` |
| 4 | Granularidade: mantidas as **67 unidades comerciais**. | `unidades.tsv` |
| 5 | Não contratado: **oculto** para os clientes atuais e **oportunidade** ("Solicitar contratação") nos planos novos. O Interos pode fixar `display` no retrato (padrão da empresa) e, desde a fase A (27/11), a exibição de cada unidade em `displays` (§7). | `displayMode`, `displayResolver`, menu e `/modulo-indisponivel` |
| 6 | Autenticação: **token servidor a servidor** (o ERP guarda só o hash), mais **HMAC por evento** nas escritas, com segredo próprio por cliente. Sem mTLS ou OAuth2 nesta versão. | `interos-auth.ts` e `v2/_lib.ts` (`signedWrite`) |
| 7 | O ERP **consulta** o Interos diariamente, e o Interos **reenvia** quando a versão diverge (`GET .../sync`). | Rotina `interos.reconcile` (`sync.ts`) |
| 8 | Cargo, departamento e função são atributos do usuário. Uma regra da empresa aplica o perfil; o perfil continua sendo o único contêiner de permissões. | `roleFromAttributes` e `access.attributeRoles` |

**Consequência da decisão 1, a registrar comercialmente:**
- A **Loja virtual** (12.01) depende de NF-e: a expedição exige a nota autorizada.
- Por isso a loja também **não pode ser ativada para empresas novas** até a homologação da NF-e.
- O retrato que a liste é recusado com `dependency_missing`, citando a NF-e.

## Configuração (servidor)

As credenciais seguem o **esquema único** das três APIs do Interos no ERP: `docs/interos/credenciais.md`.

| Variável | Uso |
|---|---|
| `INTEROS_CREDENCIAIS` | Registro único (só hashes). A credencial de licenças tem os escopos `erp.*` e `assinatura` (nome da variável com o segredo HMAC). Na homologação, também `empresas` (as do piloto). Na produção, sem `empresas`: alcança só as empresas ligadas ao Interos, e a não vinculada responde `404 company_not_found` (`docs/interos/credenciais.md` §4). |
| Variável indicada em `assinatura` (por exemplo, `INTEROS_ASSINATURA_HML`) | Segredo HMAC das escritas, com 32 caracteres ou mais. Sem ele, as escritas v2 respondem 503. |
| `INTEROS_EVENTS_URL` e `INTEROS_OUTBOUND_SECRET` | Destino e segredo dos avisos do ERP para o Interos, entregues na hora (homologação de 27/11). Sem eles, os eventos ficam na fila como não enviados e aparecem em `GET /errors` (`event.undelivered`); o Interos só fica sabendo de uma transição quando ler a empresa (licença, sincronização, histórico ou módulos). |
| `INTEROS_LICENSE_URL` (com `{companyId}`) e `INTEROS_OUTBOUND_TOKEN` | Consulta diária do retrato no Interos (pull) |

Gere a credencial com `node scripts/interos/credencial.mjs interos-licencas-hml erp.license.read erp.license.write erp.modules.read erp.usage.read --empresas=<ids> --assinatura=INTEROS_ASSINATURA_HML`. Na produção, gere `interos-licencas-prd` com os mesmos escopos, `--assinatura=INTEROS_ASSINATURA_PRD` e sem `--empresas` (`docs/interos/credenciais.md` §4 e §7).

## 1. Papéis

| Fonte de verdade | Sobre o quê |
|---|---|
| **Interos** | O que a empresa **contratou**: produto, módulos, submódulos, recursos, filiais autorizadas, limites, vigência, teste, estado comercial |
| **ERP Intercert** | O que **existe e funciona**: catálogo, dependências, disponibilidade técnica. Também o **estado operacional** efetivamente aplicado e a utilização. |

Regras:
- O ERP nunca libera algo que o Interos não contratou.
- O Interos nunca consegue liberar algo que o ERP marca como indisponível tecnicamente.
- O administrador de uma empresa não altera a própria licença.

## 2. Modelo de licença (por empresa)

O Interos envia sempre o **retrato completo** da licença (snapshot), nunca diferenças soltas.

O retrato é versionado por `licenseVersion`, um inteiro que só cresce e é emitido pelo Interos. Isso resolve repetição e eventos fora de ordem:
- versão menor ou igual à aplicada é ignorada, e o ERP responde com a versão vigente;
- versão maior é validada e aplicada.

```json
{
  "licenseVersion": 42,
  "companyId": "c0ffee00000000000000000000000001",
  "product": "erp-intercert",
  "commercialStatus": "active",
  "activationAt": "2026-12-01T03:00:00Z",
  "validUntil": "2027-11-30T23:59:59-03:00",
  "trial": { "until": null },
  "branches": { "mode": "list", "branchIds": ["b1", "b2"] },
  "limits": { "users": 15, "devices": 6, "branches": 2, "fiscalDocumentsPerMonth": 3000 },
  "items": [
    { "code": "07", "state": "active" },
    { "code": "07.12", "state": "trial", "until": "2026-12-15T23:59:59-03:00" },
    { "code": "12", "state": "suspension_scheduled", "effectiveAt": "2027-01-10T00:00:00-03:00", "reason": "inadimplência" },
    { "code": "22.02", "state": "read_only" }
  ],
  "display": "hidden",
  "displays": [{ "code": "05.02", "display": "upsell" }, { "code": "18.02", "display": "locked" }],
  "issuedAt": "2026-11-26T15:00:00Z"
}
```

- `display` é o padrão da empresa para o que está desligado (`hidden`, `locked` ou `upsell`). Sem ele, vale o último
  enviado; sem nenhum, `hidden` para clientes atuais e `upsell` para empresa criada pelo provisionamento.
- `displays` (fase A, opcional) é a exibição de cada unidade quando ela está desligada, e vence o padrão só para ela.
  Independe de `items`: serve também para unidade nunca contratada (por exemplo, mostrar com "contratar"), sem item
  `inactive`, que encerraria direito preservado. Unidade e alias valem para a unidade. Módulo `NN` vale para as
  unidades principais dele, e a escolha da unidade vence a do módulo. Função incluída (ex.: `07.03`), ou alias de
  uma, ainda não tem exibição própria: aviso `display_not_supported`, e vale a da unidade. Código inexistente ou não
  contratável volta em `rejectedItems`, sem recusar o retrato. Mudar só a exibição não liga nem desliga nada no runtime.
- Campo `displays` **ausente** mantém as escolhas vigentes (Interos sem a fase A, ou de volta a uma versão anterior).
  Só as escolhas que valiam seguem; código recusado ou função incluída não voltam a cada retrato. Para limpar, envie
  `displays: []` (ou `null`) **explicitamente**: um serializador que omite listas vazias manteria as escolhas. Cada
  unidade volta então ao padrão da empresa. Já o `display` ausente ou nulo mantém o último padrão enviado.

- `items[].code` é o código estável do catálogo v2 (módulo `NN`, submódulo `NN.SS` ou recurso `NN.SS.RR`).
- Contratar o módulo (`"07"`) inclui só as unidades com `includedInParent: true` no catálogo (as principais, por
  exemplo `07.01` e `07.02`). As adicionais (`includedInParent: false`, por exemplo `07.27`) exigem item próprio, o que
  evita ligar e cobrar adicional sem querer. O aviso `module_expanded` diz quais entraram e quais ficaram de fora.
- **Referência do contrato:** as unidades v2. O módulo amplo do provisionamento e a chave v1 são traduções delas,
  publicadas no catálogo em `translations.provisioningModules` e `translations.v1Keys`.
- Os aliases do catálogo (por exemplo, `07.13` é alias de `36.04`) são resolvidos para o proprietário antes de aplicar. Licenciar alias e proprietário ao mesmo tempo gera aviso `duplicate_entitlement`, nunca cobrança dupla.

### Estados de item e de empresa

| Estado (Interos) | Efeito no ERP (runtime v1 existente) |
|---|---|
| `active` | `enabled`: operação completa |
| `inactive` | `disabled`, histórico em consulta conforme a política do módulo (contrato encerrado) |
| `trial` | `enabled` até `until`; mais **7 dias** de carência (com aviso); depois `suspended`, **localmente**, sem depender do Interos. |
| `activation_scheduled` | Nada até `effectiveAt`; então `enabled`. Unidade **já ligada** continua ligada: agendar nunca desliga. |
| `suspension_scheduled` | `enabled` até `effectiveAt`; então `suspended` |
| `suspended` | Bloqueia novas operações. Obrigações em curso continuam (política `drain`). Consulta histórica mantida. Reversível sem perda. |
| `expired` | Somente consulta histórica (igual a `read_only`). A carência de 7 dias vale para `validUntil` e para o teste, não para um item já enviado como `expired`. |
| `read_only` | Só consulta histórica e ações de correção de histórico (`historyActions`) |
| (técnico, do ERP) | Unidade com `sellable: false` no catálogo (depende de integração externa ainda não homologada, ou está em desenvolvimento). O ERP recusa ativá-la para quem não tinha (`rejectedItems`, motivo `not_homologated`). Quem já tinha mantém (`warnings`, `preserved_access`). Não é um estado que o Interos envie. |

`commercialStatus` da empresa aceita os mesmos valores. Ele **limita** todos os itens, inclusive as unidades não
vendáveis preservadas (NF-e, NFC-e, NFS-e, Banco Intercert, Canais):
- empresa `suspended` deixa todos os itens, no máximo, em `suspended`;
- empresa `read_only`, ou com a vigência vencida depois da carência, deixa todos, no máximo, em `read_only`;
- o direito preservado continua registrado (`preservedAccess`) e volta quando o teto sai. Só um item `inactive`
  explícito, ou a saída de uma dependência dele do contrato, encerra o direito.

**Quando vale.** Transições de teste, carência, agendamento e vigência valem **no instante devido**, sem esperar a
rotina diária. A primeira requisição da empresa, ou leitura do Interos (licença, sincronização, histórico, módulos),
depois do instante aplica. O histórico mostra a transição (`kind: "transition"`), com `changes`, `units` e
`companyNotice`, como no evento `license.transition`.

**Filiais (`branches`).** `{ "mode": "all" }` (ou ausente) libera todas. `{ "mode": "list", "branchIds": [...] }`
libera só essas (ids ERP das unidades). As outras continuam acessíveis **só em consulta**: nenhuma gravação a partir
delas, com o motivo na tela. Id que não existe na empresa gera o aviso `unknown_branch`.

**Controle `enforced` e revisão.** Passar a `controlMode: "enforced"` com divergência aberta da linha de base exige uma
revisão real: envie `baselineReview: { "reviewedBy": "<pessoa>", "notes": "…" }` no mesmo retrato. Sem ela, as unidades
valem, o controle não muda e a resposta traz o aviso `review_required`. O modo sozinho nunca marca divergências como
revisadas.

Funções da plataforma (CORE) continuam sempre ativas: login, administração essencial, auditoria, backup, isolamento e cumprimento de obrigações fiscais.

## 3. Operações (API v2, servidor a servidor)

| Operação | Método e caminho |
|---|---|
| Catálogo completo (módulos, submódulos, recursos, dependências, disponibilidade) | `GET /api/interos/v2/catalog` |
| Um item do catálogo | `GET /api/interos/v2/catalog/{code}` |
| Empresas vinculadas | `GET /api/interos/v2/companies` |
| Licença aplicada e estado operacional | `GET /api/interos/v2/companies/{id}/license` |
| Simular retrato de licença (impacto, dependências, pendências) | `POST /api/interos/v2/companies/{id}/license/simulate` |
| Aplicar retrato de licença | `PUT /api/interos/v2/companies/{id}/license` |
| Status de sincronização | `GET /api/interos/v2/companies/{id}/sync` |
| Utilização (telemetria agregada) | `GET /api/interos/v2/companies/{id}/usage?from&to` |
| Erros de integração | `GET /api/interos/v2/errors?since` |
| Histórico | `GET /api/interos/v2/companies/{id}/license/history` |
| Solicitações de contratação vindas do ERP (quem pediu vai como identificador pseudônimo `requestedBy: "usr_…"` e `requesterRole`, nunca o nome) | `GET /api/interos/v2/upsell-requests?since` |

Ativar, desativar, suspender, reativar, programar e atualizar limites são todos feitos por `PUT .../license` com um novo retrato. Não existem verbos separados: o retrato é a única verdade e a idempotência fica trivial.

### Segurança das chamadas

- **Autenticação.** Token servidor a servidor com escopos, como na v1: `erp.license.read`, `erp.license.write`, `erp.usage.read`.
  - Decisão 6: mantido o token com hash; mTLS ou OAuth2 ficam para uma versão futura, se o Interos exigir.
- **Escritas** (`PUT .../license`) exigem os cabeçalhos `X-Interos-Signature` e `X-Interos-Event-Id`. `X-Interos-Actor` é opcional. A resposta de repetição traz `Idempotent-Replayed: true`.
- **Assinatura.** Cabeçalho `X-Interos-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + body)>`, com segredo por cliente e diferente do token.
- **Proteção contra repetição.** O ERP recusa a requisição quando:
  - `t` está fora de uma janela de ±5 minutos;
  - o `X-Interos-Event-Id` já foi visto (guardado por 7 dias).

  O mesmo `Event-Id` com o mesmo corpo devolve a resposta anterior (idempotência). Com corpo diferente, devolve 409.
- **Ordem.** O `licenseVersion` monotônico garante que um retrato antigo, chegando atrasado, nunca sobrescreve um mais novo.
- **Concorrência.** Dois `PUT` com a mesma versão: o primeiro aplica e o segundo recebe a mesma resposta (`status: "duplicate"`). Duas versões diferentes ao mesmo tempo: aplica a maior; a menor recebe `200` com `status: "stale"` e a `appliedVersion` vigente. Duas aplicações simultâneas da mesma empresa: a segunda recebe `409 license_busy` e pode repetir. Uma leitura (`GET .../license`, `.../sync` ou `.../license/history`) que chega enquanto outra requisição aplica uma transição automática espera essa aplicação por até 2 s e responde já com o estado novo; a transição entra uma vez só. Se não terminar a tempo, a leitura responde com o estado gravado e a próxima aplica (desde 14/12).
- **Event-Id só depois da validação.** Corpo inválido (`400`) não consome o `X-Interos-Event-Id`: corrija e reenvie com o mesmo id. O mesmo evento ainda em processamento responde `409 event_in_progress`.
- **Isolamento.** A credencial de um cliente Interos pode ser restrita a uma lista de empresas (fora dela, `403 company_not_allowed`). Sem lista, ela só alcança as empresas ligadas ao Interos: uma não vinculada responde `404 company_not_found`, igual a uma inexistente, e fica fora das listas (`docs/interos/credenciais.md` §4). Uma empresa nunca altera outra, porque o `companyId` vem da rota e é conferido contra o retrato.
- **Confirmação.** A resposta do `PUT` traz:
  - `status` (`applied`, `rejected`, `stale` ou `duplicate`), `appliedVersion` e `runtimeVersion`;
  - `effective`: o estado por chave v1 (`unit`, `on`, `state`, `notice` e `display`, a exibição dela quando desligada).
    Só traz as unidades do retrato e as que ele liga ou desliga agora (unidade que já estava desligada e não está no
    retrato não aparece). A lista completa das escolhas de exibição vem em `displays` do `GET .../license`;
  - `rejectedItems`, com motivo `unknown_code`, `not_contractable`, `not_homologated`, `dependency_missing` ou `kind_not_supported`;
  - `warnings`, com motivo `preserved_access`, `module_expanded`, `alias_resolved`, `included_item`, `duplicate_entitlement`, `review_required`, `unknown_branch`, `no_branch_allowed` ou `display_not_supported`;
  - `nextTransitionAt`: o próximo instante em que o estado muda sozinho, sempre em UTC (`…Z`). Até 14/12 ele vinha
    no fuso do retrato (`…-03:00`); a leitura já devolve em UTC também os valores gravados antes.
- **Pendências antes de desligar.** `POST .../license/simulate` devolve o plano completo. Em `simulation.impacts[]` estão, por unidade desligada:
  - `to` (`disabled`, `draining` ou `scheduled_off`) e `policy`;
  - `blockers[]`, as pendências em andamento com contagem (por exemplo, vendas no prazo de devolução do CDC);
  - `obligations[]`, as obrigações que continuam.

  Os nomes das unidades no plano (`impacts[].name`), nos avisos e nas recusas são os do catálogo 2.0.0, os que o
  Interos mostra (por exemplo, "Importação de CT-e recebido" para a 03.13). Até 14/12 vinham os do catálogo interno.

### Eventos do ERP para o Interos (saída)

Usa o mecanismo de tarefas duráveis já existente (`jobs`, tipo `interos.event`), com retentativa exponencial e assinatura HMAC no mesmo formato.
- **Destino.** `INTEROS_EVENTS_URL`. Na homologação, desde 27/11: `https://interos-two.vercel.app/api/webhooks/erp`.
- **Assinatura.** Segredo `INTEROS_OUTBOUND_SECRET`, o mesmo valor que o Interos guarda em `ERP_INTERCERT_SEGREDO_EVENTOS`, trocado por cofre de senhas.
- **Cabeçalhos:** `X-ERP-Signature: t=<unix>,v1=<hex>` e `X-ERP-Event-Type`.
- **Corpo:** `eventId`, `type`, `companyId`, `at` e `data`.
- **Entrega na hora.** Logo depois de enfileirar, o ERP tenta entregar aquele aviso, fora do tempo da resposta da
  operação que o gerou. Se falhar, ele fica na fila e é tentado de novo:
  - a cada consulta do Interos à API v2 (no máximo a cada 30 segundos por instância);
  - depois de cada ação de usuário no ERP;
  - na rotina diária, como rede de segurança.
- Respostas 4xx (exceto 408 e 429) não são repetidas.
- **Sem destino ou segredo configurado**, os eventos **ficam na fila**, nunca dados como entregues, e aparecem em
  `GET /errors` como `event.undelivered`, com `reason: "not_configured"`. Configurado o destino, os guardados são
  enviados. Depois de 30 dias sem destino, passam a `dead` e continuam listados.

| Evento | Quando |
|---|---|
| `license.applied` / `license.rejected` | Depois de cada `PUT` (ou retrato aplicado pela consulta diária) |
| `license.transition` | Transição local no instante devido: teste ou carência vencidos, agendamento executado, fim de vigência. `data` traz `licenseVersion`, `companyState`, `companyNotice` (aviso da empresa, ou `null`), `changes` e `units`. Cada item de `changes` é uma unidade que ligou ou desligou: `code` (unidade comercial, por exemplo `07.01`), `module` (chave interna, por exemplo `vendas.pdv`) e `action`. Cada item de `units` é uma unidade que mudou de estado, de aviso ou de acesso, já com o estado novo: `code`, `module`, `on`, `state` e `notice` (o aviso que o cliente vê, ou `null`). `changes` pode vir vazio: o teste que vence e entra na carência continua ligado e só ganha o aviso (em `units`); a vigência vencida, na carência, só muda `companyNotice`. Sem nada vencido, nada é enviado. |
| `upsell.requested` | Usuário clicou em "Solicitar contratação" numa função bloqueada |
| `limit.reached` | Um limite contratado foi atingido |
| `sync.stale` | Sem **confirmação** do Interos há mais de 3 dias. Contam como confirmação: retrato recebido (novo ou repetido), consulta do Interos à licença, sincronização ou histórico, e consulta diária que responde. Uma empresa estável não fica "atrasada" só porque não recebeu licença nova. **Só é enviado com a consulta diária (`INTEROS_LICENSE_URL`) configurada**; sem ela, fica só o registro local. No máximo um por empresa e dia. |

## 4. Resiliência e contingência

- O ERP **nunca** consulta o Interos durante uma ação do usuário. A decisão usa a cópia local já aplicada (`company_modules`, lida a cada requisição: uma revogação vale na hora).
- **Reconciliação** em duas vias:
  - o Interos chama `GET .../sync` periodicamente e reenvia o retrato quando a versão diverge;
  - opcionalmente, o ERP chama `GET {INTEROS_BASE_URL}/licenses/{companyId}` uma vez por dia.
- **Com o Interos indisponível:**
  - mantém a última licença válida;
  - aplica localmente o que tem data: fim de teste, agendamentos, vigência;
  - **não** libera nada novo;
  - registra `sync.stale`.
- **Revogação com o Interos indisponível:** suspensões já recebidas (inclusive programadas) são executadas na data, sem precisar do Interos.
- **Vigência vencida sem renovação recebida:**
  - carência de **7 dias** com operação normal e aviso ao administrador;
  - depois disso, `read_only`;
  - obrigações fiscais em curso continuam sempre (motor fiscal, `drain`).

## 5. Limites contratados

| Limite | Ponto de controle | Ao atingir |
|---|---|---|
| Usuários ativos | Criação ou reativação de usuário | Recusa a criação com mensagem; não inativa ninguém |
| Dispositivos (terminais de PDV e equipamentos) | Cadastro ou ativação de terminal | Recusa o novo; os existentes continuam |
| Filiais | Criação de filial e filtro de filiais autorizadas | Filial não autorizada: só consulta |
| Documentos fiscais por mês | Emissão | **Nunca** bloqueia a emissão legal. Avisa e gera o evento `limit.reached` para cobrança de excedente. |

## 6. Telemetria (`GET .../usage`)

Só indicadores agregados, por empresa, módulo e submódulo:
- última utilização;
- operações por dia;
- usuários ativos (só a contagem);
- documentos fiscais emitidos por modelo;
- vendas e pedidos on-line (quantidade e valor total);
- caixas abertos;
- filiais;
- integrações ativas;
- erros operacionais por tipo;
- consumo dos limites.

**Nunca são enviados:** nomes, CPF/CNPJ de terceiros, XML, itens de venda, credenciais ou valores individuais.

Fonte dos dados: `audit_logs`, contadores e tabelas de documentos, agregados por consulta com `companyId` explícito.

## 7. Interface do ERP

O Interos define o padrão da empresa (`display`: `hidden` | `locked` | `upsell`; sugerido `hidden` para clientes
atuais e `upsell` para planos novos) e, desde a fase A (27/11/2026), a exibição de cada unidade (`displays`), que
vence o padrão só para ela. O `GET .../license` devolve os dois: `display` e `displays` (as escolhas por unidade
aplicadas, em código comercial).

- **`hidden`:** o item some do menu.
- **`locked`:** o item aparece no menu com cadeado e "(bloqueado)", e leva à página "módulo indisponível", sem oferta.
- **`upsell`:** o item aparece com cadeado e "(contratar)"; a página mostra a descrição comercial e o botão
  "Solicitar contratação", que dispara o evento `upsell.requested`. O pedido só é aceito para unidade em `upsell`,
  desligada, do tipo da empresa e já vendável. Unidade em `upsell` que não pode ser oferecida (de outro tipo de
  empresa, ou que ainda depende de homologação, como NF-e, NFC-e, NFS-e e banco digital) aparece com cadeado, sem
  botão. A mesma regra vale no menu, na página, ao abrir a tela pela URL e no pedido.
- Tela que mais de uma unidade libera (basta uma ligada) segue a mais visível entre elas.
- Em todos os casos, **nenhum dado nem operação** fica acessível (o bloqueio de servidor não muda).

## 8. Compatibilidade com a v1

- Os códigos v2 mapeiam as chaves v1 como aliases. Exemplo: `caixa.operacao` corresponde a `07.02`, `07.03`, `07.04`, `07.05`, `07.15`, `07.25` e `07.26`.
- O runtime de habilitação (`company_modules`, regra de acesso, desligamento) é **reaproveitado**. A v2 acrescenta a camada de licença, que se traduz em estados do runtime.
- O que a v2 acrescenta:
  - estados comerciais;
  - vigência e teste;
  - limites;
  - eventos assinados;
  - telemetria;
  - modo de exibição.
