# Arquitetura e convenções — Intercert ERP

## Stack (decisão de implementação)

| Camada | Escolha | Motivo |
|---|---|---|
| Aplicação | Next.js 15 (App Router) + TypeScript + Tailwind 4 | SSR/Server Actions, deploy nativo na Vercel |
| Banco | **Postgres** conectado ao projeto na Vercel (Storage) | Tudo na conta Vercel do cliente; transações reais, índices únicos e incrementos atômicos com limite; sem pausa por inatividade nem cobrança por linha lida (`docs/regras-assumidas.md` §48) |
| Login | Próprio do ERP (senha com hash scrypt e sessões no banco) | Sem serviço externo de autenticação |
| Arquivos | **O próprio banco**; **Vercel Blob privado** quando conectado ao projeto | A instalação funciona só com o banco; com o Blob, os arquivos novos vão para ele e, se ele recusar, para o banco. XML, anexos e cópias de segurança saem só pelo servidor, com conferência de empresa e permissão (`docs/regras-assumidas.md` §48) |
| Hospedagem | **Vercel** (app + Cron em `/api/jobs`) | Infra do cliente |
| Repositório | **GitHub** | Infra do cliente |
| Dev/testes | Armazenamento local (arquivo/memória) com a **mesma interface**; a suíte também roda inteira sobre o Postgres (`TEST_STORE=postgres`) | Testes rápidos e determinísticos, com conferência no banco de produção |

Monólito modular: um modelo de dados (`src/lib/db/schema.ts`), serviços de domínio compartilhados (`src/domain`), telas em `src/app/(app)`.

## Camada de dados (`src/lib/db`)

- `Store` (interface) — `get`, `list`, `create`, `update`, `delete`, `increment(min/max)`, `transaction`.
- `PostgresStore` (produção, `src/lib/db/postgres`), `MemoryStore` (dev/testes; `.data/local` quando `DATA_BACKEND=local`). O `AppwriteStore` foi retirado em 26/11/2026.
- **Esquema único** em `schema.ts` → no Postgres, uma tabela por coleção, criada e atualizada sozinha na primeira consulta de cada versão (só acrescenta; `npm run db:setup` faz o mesmo sob demanda).
- Tipos: dinheiro em **centavos** (`money`), quantidade em **milésimos** (`qty`, 1 un = 1000), percentuais em **pontos-base** (`…Bps`, 1% = 100), datas de calendário `AAAA-MM-DD`, instantes ISO UTC, JSON serializado.
- Filtros: `["eq", campo, valor|valores]`, `["contains", "searchText", termo]`, `["between", …]`, `["or", [...]]` etc. Campos `id/createdAt/updatedAt` são colunas de sistema; a ordem padrão é a de inserção (`_seq`).
- **Uma cópia dos módulos por camada do Next.js.** A página roda na camada `rsc`, e as ações chamadas da tela rodam em `action-browser`. Cada camada tem a sua cópia dos módulos do servidor. O Store e os arquivos ficam em `globalThis` e passam de uma camada para a outra, junto com os erros que lançam. Por isso as classes que cruzam camadas (`PostgresStore`, `ConflictError`, `NotFoundError`, `BusinessError` e `PermissionError`) levam a marca de `brandClass` (`src/lib/core/brand.ts`), e o `instanceof` delas vale entre cópias. Uma classe nova guardada em `globalThis`, ou lançada por algo guardado lá, também precisa da marca. Origem: o erro de 11/12 em /produtos/novo, em que a ação não reconheceu o banco criado pela página e recusou a imagem do produto (teste em `tests/copias-de-modulo.test.ts`).

## Consistência e concorrência

- **Idempotência por chave**: cada efeito recebe id determinístico `detId(...)`. Repetir uma operação (duplo clique, retentativa) encontra o registro existente em vez de duplicar. Formulários enviam `_idem` estável (`ActionForm`).
- **Sequência por agregado**: movimentos de estoque `(balanceId, seq)`, lançamentos em conta `(accountId, seq)` e baixas `(installmentId, seq)` têm índice único. Duas operações concorrentes sobre o mesmo saldo geram conflito → `retryOnConflict` relê e reaplica. Nenhuma baixa dupla do mesmo saldo nem consumo duplo de estoque.
- **Limites atômicos**: `increment(..., {min/max})` impede devolução acima do vendido e saldo negativo de vale/título.
- **Transações**: venda, baixa, estorno, transferência etc. gravam documento + efeitos juntos. No Postgres são transações reais (BEGIN … COMMIT, READ COMMITTED) e toda operação feita durante a transação entra nela. 100 operações — limite que o código continua respeitando). Efeitos volumosos (estoque da venda) vão por tarefa durável idempotente.
- **Outbox** (`jobs`): emissão/consulta fiscal, efeitos da venda, notificações e rotinas. Executor em `/api/jobs` (Vercel Cron diário) e em segundo plano após cada ação de usuário (`after()`, a cada 30 s no máximo por instância), com reivindicação única por tentativa, recuo exponencial e limite geral de reagendamentos.

## Serviços de domínio (`src/domain`)

| Arquivo | Responsabilidade |
|---|---|
| `stock.ts` | movimentos, saldo físico/reservado/trânsito, custo médio ponderado |
| `finance.ts` | títulos, parcelas, baixa, estorno, lançamentos em conta, transferências |
| `cash.ts` | sessões de caixa, suprimento/sangria, fechamento, reabertura |
| `sales.ts` | venda (PDV), cancelamento, devolução/troca, vale-crédito |
| `pricing.ts` / `pricing-calc.ts` | resolução de preço (tabela/filial/vigência/atacado) e cálculo puro de totais e rateio |
| `payments/*` | contrato de Pix (Mercado Pago + simulação) e intenções |
| `fiscal/*` | documentos NF-e/NFC-e/NFS-e, provedor Focus NFe + simulação, eventos |
| `integrations.ts` | central de integrações (estados medidos, segredos por referência) |
| `customers.ts` | clientes (identidade única por CPF/CNPJ) |

Toda função de domínio recebe `ctx: Ctx` (`store`, `user`, `companyId`, `branchId`). Operações transacionais exigem filial (`requireBranch`); o contexto consolidado é somente consulta.

## Padrão de tela (referência: `src/app/(app)/clientes`)

- `page.tsx` (Server Component): `requireSession(módulo)`, lê `searchParams`, chama a consulta de `queries.ts`, renderiza `PageHeader` + `FilterBar` + `DataTable` (+ `Stat`).
- `queries.ts`: consulta única reutilizada pela tela **e** pela exportação (`src/exports/<área>.ts` com `defineExport`).
- `actions.ts` (`"use server"`): `runAction({ module, op, revalidate }, async (s) => …)` + funções de domínio. Retorne `{ ok: true, message, redirect }` quando quiser mensagem/redirecionamento.
- Formulários: `ActionForm` (client) — idempotência, bloqueio de duplo envio, mensagens de erro de regra.
- Detalhes: abas por URL (`LinkTabs`), `DefinitionList`, `Timeline` (eventos reais de `audit_logs`, incluindo relacionados via `related: ["tipo:id"]`).
- Estados: `StatusBadge kind=… status=…` (dicionário central em `components/ui/badge.tsx`); documentos/cobranças simuladas exibem `SimBadge`.
- Valores: `formatMoney`, `formatQty`, `formatDate`, `formatDateTime`; entradas `MoneyInput`/`QtyInput` enviam centavos/milésimos.

## Auditoria e notificações

- `audit(ctx, {...})` em toda alteração relevante (antes/depois saneados, sem segredos).
- `notify(store, {..., occurrenceKey, audience})` cria notificações por destinatário; `resolveOccurrence` marca a origem resolvida. Ler a notificação **não** resolve a ocorrência.

## Extensões por módulo

- Demonstração: `src/domain/seed/modules/<área>.ts` (idempotente).
- Rotinas diárias: `src/domain/routines/<área>.ts` (`registerRoutine`).
- Tarefas duráveis: `src/domain/jobs/<área>.ts` (`registerJob`).
- Exportações: `src/exports/<área>.ts` (`defineExport`).

## Gestão contábil (`src/domain/accounting`)

| Arquivo | Conteúdo |
|---|---|
| `common.ts` | conceitos, catálogos (situação, serviços, tipos de pessoa/departamento/grupo), `requireFirm` |
| `clients.ts` | clientes contábeis (PF/PJ), código sequencial, situação, regime com vigência, consulta de CNPJ (BrasilAPI: CNAEs, natureza, porte, QSA) |
| `people.ts` | sócios/representantes/contatos e estabelecimentos |
| `team.ts` | departamentos, membros, responsáveis por cliente, grupos; `visibleClientIds` (carteira restrita) |
| `link.ts` | código de vínculo, aceite/revogação, `linkedCompanyReader` (Store restrito à empresa vinculada e somente leitura), `linkedSnapshot` |
| `deliveries.ts` | caixa de entrada: `deliverPackageToFirm` (chamado por `fiscal/export.ts`), conferência, autorização de download por entrega |

Pontos de integração: `companies.kind` decide parametrização (`setup.ts`), perfis (`roleTemplatesFor`), menu (`navFor`) e painel; a rota `/api/files/[id]` aceita arquivos de outra empresa somente quando existe uma entrega para o escritório; `src/lib/db/read-only.ts` é a única forma de ler outra empresa sem poder gravar.

## Habilitação de módulos (`src/lib/modules`, `src/domain/modules`)

| Arquivo | Conteúdo |
|---|---|
| `lib/modules/catalog.ts` | Catálogo versionado: chaves, classes, dependências, superfícies e políticas de desligamento |
| `lib/modules/graph.ts` | Validação (ciclos, referências), dependências transitivas, dependentes, componentes ativos |
| `lib/modules/access.ts` | Regra de acesso pura sobre o estado da empresa (`full`, `drain`, `read`, `none`; modos `legacy`, `shadow`, `enforced`) |
| `lib/modules/surfaces.ts` | Superfície → módulo (rotas, exportações, rotinas, tarefas, recursos) |
| `lib/server/modules.ts` | Conferência no servidor (telas, ações, APIs) e registro do modo shadow |
| `domain/modules/changes.ts` | Simulação, aplicação atômica com versão, conclusão de desligamentos e situação da empresa |
| `domain/modules/baseline.ts` | Linha de base da migração, divergências e provisionamento |
| `domain/modules/operations.ts` | Operações do Interos (idempotência e agendamento) e a rotina `modules.maintenance` |
| `app/api/interos/v1/*` | API servidor a servidor (`docs/modulos/contrato-interos-erp-v1.md`) |
