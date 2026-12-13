# Credenciais do Interos no ERP: um esquema para as três APIs

> **Situação:** implementado em 26/11/2026 (pendência 2 da integração).
> - Código: `src/lib/service/credentials.ts` (registro), `src/lib/service/signature.ts` (assinatura),
>   `src/lib/service/http.ts` (provisionamento e Torre) e `src/lib/integrations/interos-auth.ts` (licenças e módulos).
> - Testes: `tests/interos-credenciais.test.ts`.
> - Substitui `INTEROS_CLIENTS` (registro separado das licenças, retirado) e o gerador `new-interos-token.ts`.

## 1. Uma credencial, três APIs

Todas as APIs ficam no mesmo endereço do ERP (`ERP_INTERCERT_URL`). As variáveis temporárias
`ERP_INTERCERT_URL_PROVISIONAMENTO` e `ERP_INTERCERT_URL_TORRE` deixam de ser necessárias.

| API | Caminhos | Família de escopos | Variável no Interos |
|---|---|---|---|
| Provisionamento | `/api/interos/v1/status`, `/api/interos/v1/empresas/...` | `provisionamento:leitura`, `provisionamento:escrita` | `ERP_INTERCERT_CREDENCIAL_PROVISIONAMENTO` |
| Torre de Controle | `/api/interos/v1/empresas/{id}/torre/...` | `torre:resumo`, `torre:detalhe`, `torre:transacoes` | `ERP_INTERCERT_CREDENCIAL_TORRE` |
| Licenças e módulos | `/api/interos/v2/...`; v1 de módulos: `/api/interos/v1/catalog`, `/companies/...`, `/operations/...` | `erp.license.read`, `erp.license.write`, `erp.modules.read`, `erp.modules.write`, `erp.usage.read` | `ERP_INTERCERT_TOKEN_LICENCAS` e `ERP_INTERCERT_SEGREDO_ASSINATURA` |

- **Formato único do token:** `Authorization: Bearer <id>.<segredo>`.
  - `id`: 3 a 64 caracteres (`A–Z a–z 0–9 . _ -`);
  - `segredo`: 43 caracteres base64url (256 bits).
- **Escopos separados:** cada credencial tem escopos de uma só família. Uma credencial que misture famílias é
  recusada inteira (`401`). Quem consulta indicadores não cria empresas; quem aplica licença não suspende conta.
- `GET /api/interos/v1/status` aceita qualquer família. Ele devolve `cliente.familia`, `escopos`, `empresas` e
  `assinaturaExigida`: serve para conferir a credencial sem efeito nenhum.

## 2. Registro no ERP (`INTEROS_CREDENCIAIS`)

O ERP guarda **só o hash SHA-256 do segredo**, numa lista JSON:

```json
[
  { "id": "interos-prov-hml", "nome": "Interos — provisionamento (homologação)",
    "escopos": ["provisionamento:leitura", "provisionamento:escrita"], "hash": "sha256:<hex>" },
  { "id": "interos-torre-hml", "nome": "Interos — Torre (homologação)",
    "escopos": ["torre:resumo", "torre:detalhe", "torre:transacoes"], "hash": "sha256:<hex>" },
  { "id": "interos-licencas-hml", "nome": "Interos — licenças (homologação)",
    "escopos": ["erp.license.read", "erp.license.write", "erp.modules.read", "erp.usage.read"], "hash": "sha256:<hex>",
    "empresas": ["<id ERP da empresa do piloto>", "…"], "assinatura": "INTEROS_ASSINATURA_HML" }
]
```

| Campo | Obrigatório | Uso |
|---|---|---|
| `id` | sim | Primeira parte do token. Fica na trilha de toda chamada do provisionamento e da Torre, das gravações de licença (histórico de licença e `interos_events`) e das operações de módulos. |
| `nome` | não | Descrição legível. |
| `escopos` | sim | Uma família só (§1). |
| `hash` | sim | `sha256:` + hex do SHA-256 do segredo. |
| `empresas` | não | As únicas empresas (id ERP) que a credencial alcança (§4): na API de licenças e módulos, vinculadas ou não; no provisionamento e na Torre, só as vinculadas. Ausente: só as empresas ligadas ao Interos. Lista vazia (`[]`) invalida a credencial: para ficar sem lista, omita o campo. |
| `assinatura` | só para gravar licença | **Nome** da variável do ERP com o segredo HMAC (§3). Durante a troca do segredo, uma lista com os dois nomes. |
| `ativo` | não | `false` desliga a credencial sem apagá-la. |

**Gerador:** `node scripts/interos/credencial.mjs <id> <escopo...> [--empresas=a,b] [--assinatura=VARIAVEL]`.
- Mostra o token e, com `--assinatura`, o segredo HMAC **uma única vez**.
- Imprime a entrada pronta para `INTEROS_CREDENCIAIS`.
- Recusa misturar famílias e recusa uma credencial de licenças com escrita sem `--assinatura`.

**Variável adicional (`INTEROS_CREDENCIAIS_EXTRA`, opcional):**
- Mesmo formato da principal. O ERP aceita as credenciais das duas.
- Serve para cadastrar uma credencial nova sem reescrever a principal. O valor de uma variável sensível não volta para leitura; acrescentar na principal exigiria conhecer todos os hashes já cadastrados.
- Usos: a rotação com sobreposição (§5) e uma credencial temporária, sempre restrita por `empresas` e retirada logo depois do uso.
- Um `id` repetido vale só na primeira variável: a adicional não redefine uma credencial da principal. O ERP registra um aviso.
- JSON inválido em uma das variáveis invalida só as credenciais daquela variável.

## 3. Assinatura das gravações (`X-Interos-Signature`)

**Formato:** `X-Interos-Signature: t=<unix>,v1=<hex>`, em que `v1 = HMAC-SHA256(segredo, "<t>.<corpo bruto>")`.
- A janela é de ±5 minutos, contra repetição.
- A comparação é feita em tempo constante.
- Os eventos do ERP para o Interos usam o mesmo formato, em `X-ERP-Signature`.

| Quando | Regra |
|---|---|
| Gravação de licença (`PUT /api/interos/v2/companies/{id}/license`) | Sempre assinada, mais `X-Interos-Event-Id` único (8 a 200 caracteres). Sem segredo configurado no ERP, responde `503 signing_not_configured`: nunca aceita sem assinatura. |
| Qualquer gravação de uma credencial com `assinatura` (provisionamento, v1 de módulos) | Assinada. Sem o cabeçalho: `401 assinatura_obrigatoria` / `signature_required`. Com assinatura errada: `401 assinatura_invalida` / `signature_invalid`. |
| Leituras | Nunca exigem assinatura. |

O segredo tem 32 caracteres ou mais e fica só nas variáveis do servidor, dos dois lados. O mesmo valor vai na variável
indicada em `assinatura` (ERP) e em `ERP_INTERCERT_SEGREDO_ASSINATURA` (Interos).

## 4. Alcance por empresa (`empresas`)

| Credencial | Alcança |
|---|---|
| Com `empresas` (homologação: a de licenças, com as empresas do piloto) | Só as empresas da lista: na API de licenças e módulos, vinculadas ao Interos ou não; no provisionamento e na Torre, só as vinculadas |
| Sem `empresas` (produção: as três) | Só as empresas **ligadas ao Interos** (`interosAccountId` preenchido): as criadas pelo provisionamento e as vinculadas com o código do administrador |

**Decisão de 27/11/2026:** na produção, as três credenciais do Interos ficam sem `empresas`, e a de licenças alcança só
as empresas ligadas ao Interos, a mesma regra do provisionamento e da Torre.
- A empresa criada pelo Interos recebe a licença inicial na hora: não há lista para manter nem nova publicação do ERP.
- Uma empresa que já usa o ERP só passa a existir para o Interos com o código de vínculo do administrador dela
  (contrato v1, §10). Antes da vinculação, a API de licenças responde como se ela não existisse.

**Na homologação**, a de licenças continua restrita às empresas do piloto. Cada empresa que o Interos cria ou vincula lá
precisa entrar na lista, com nova publicação do ERP. Por isso a primeira tentativa da licença inicial de uma empresa nova
sempre falha com `403 company_not_allowed` (o id só existe depois da criação). O Interos envia de novo pelo "Tentar de
novo" depois que o id entra na lista (homologação de 27/11, `pendencias-integracao.md` §10).

| API | Com lista: empresa fora dela | Sem lista: empresa não vinculada |
|---|---|---|
| Licenças v2 | `403 company_not_allowed`. As listas (`/companies`, `/errors`, `/upsell-requests`) só trazem as empresas da lista. | `404 company_not_found`, a mesma resposta de uma empresa inexistente. As listas só trazem as empresas ligadas. |
| Módulos v1 (leitura, simulação, aplicação, linha de base, histórico) | `403 company_not_allowed`. A lista `/companies` só traz as empresas da lista. Uma operação dessa empresa responde `404 operation_not_found`. | `404 company_not_found`. A lista `/companies` só traz as empresas ligadas. Uma operação dessa empresa responde `404 operation_not_found`. |
| Provisionamento e Torre | `403 empresa_nao_permitida`. A lista `/empresas` só traz as empresas da lista. Uma credencial restrita também não cria nem vincula empresas (`POST /empresas` e `POST /empresas/vincular`). | `404 nao_encontrado` (contrato v1). Criar e vincular com o código continuam valendo. |

A recusa acontece **antes** de qualquer leitura ou gravação: nada muda na empresa recusada. As listas de empresas só
aplicam os prazos vencidos (teste, agendamentos, encerramentos) das empresas que a credencial alcança; os das outras
ficam para a rotina do ERP ou para a próxima requisição da própria empresa (testes em
`tests/modules-enablement.test.ts` e `tests/interos-credenciais.test.ts`).

## 5. Rotação sem parada

**Token:**
1. O ERP cadastra a credencial nova (outro `id`, mesmos escopos) **junto** com a antiga e publica.
   Se a principal não puder ser reescrita com as duas, a nova vai na variável adicional (§2).
2. O Interos troca o valor da variável e publica.
3. O ERP retira a antiga e publica. Daí em diante o token antigo responde `401`.

**Segredo de assinatura:**
1. O ERP cadastra a variável nova e põe os dois nomes em `assinatura` (`["INTEROS_ASSINATURA_HML_2", "INTEROS_ASSINATURA_HML"]`).
   Assinaturas com qualquer um dos dois valem.
2. O Interos troca `ERP_INTERCERT_SEGREDO_ASSINATURA`.
3. O ERP deixa só o nome novo e apaga a variável antiga.

**Revogação:** retirar a credencial (ou `"ativo": false`) e publicar derruba o acesso em seguida.

## 6. Respostas de autenticação

| Situação | Provisionamento e Torre (`{erro}`) | Licenças e módulos (`{error}`) |
|---|---|---|
| Nenhuma credencial configurada no ERP | `503 servico_nao_configurado` | `503 integration_not_configured` |
| Token ausente, malformado, desconhecido ou errado (mesma resposta: não revela se o `id` existe) | `401 nao_autenticado` | `401 unauthenticated` |
| Escopo de outra família ou insuficiente | `403 sem_permissao` | `403 insufficient_scope` |
| Empresa fora de `empresas` | `403 empresa_nao_permitida` | `403 company_not_allowed` |
| Sem `empresas`: empresa não vinculada ao Interos (mesma resposta de uma inexistente) | `404 nao_encontrado` | `404 company_not_found` |
| Gravação sem assinatura exigida / com assinatura errada | `401 assinatura_obrigatoria` / `assinatura_invalida` | `401 signature_required` / `signature_invalid` |

## 7. Entrega dos valores

**Passo a passo (homologação)**, feito por quem tem acesso às duas contas da Vercel, no próprio computador:
1. Gere tudo de uma vez (desde 12/12): `node scripts/interos/credenciais-homologacao.mjs --empresas=<ids do piloto>`.
   - Usa gerador criptográfico e mostra cada valor uma única vez, só no terminal, sem gravar em disco.
   - Saem dez valores numerados, cada um numa linha própria e sem espaço antes, com a variável e o projeto:
     - as três credenciais `interos-*-hml`. A de licenças sai com a lista `empresas` e com
       `assinatura: INTEROS_ASSINATURA_HML`;
     - o segredo de assinatura;
     - o segredo dos avisos;
     - o `INTEROS_CREDENCIAIS` pronto, com as três entradas.
   - Para uma credencial avulsa, o gerador de uma credencial (§2) continua valendo.
2. Cole os valores 1 a 7 na Vercel do **Interos**: projeto da instância de teste, ambiente **Production** (as prévias
   do Interos não têm banco).
   - `ERP_INTERCERT_URL`: o endereço da homologação do ERP;
   - `ERP_INTERCERT_AMBIENTE=homologacao`;
   - `ERP_INTERCERT_TOKEN_LICENCAS`, `ERP_INTERCERT_CREDENCIAL_PROVISIONAMENTO` e `ERP_INTERCERT_CREDENCIAL_TORRE`: os tokens;
   - `ERP_INTERCERT_SEGREDO_ASSINATURA`: o segredo de assinatura;
   - `ERP_INTERCERT_SEGREDO_EVENTOS`: o segredo dos avisos.

   Depois publique a instância de novo: a Vercel só aplica variável nova na próxima publicação.
3. Cole os valores 8 a 10 na Vercel do **ERP**, só nas linhas Preview da branch de homologação, nunca nas de
   Production:
   - `INTEROS_CREDENCIAIS`: a lista inteira, que substitui a anterior. São só hashes, não segredos. Substituída a lista,
     nenhuma credencial anterior vale mais na prévia;
   - `INTEROS_ASSINATURA_HML`: o mesmo segredo de assinatura;
   - `INTEROS_OUTBOUND_SECRET`: o mesmo segredo dos avisos.
4. Publique a prévia de novo e confira as três credenciais em `GET /api/interos/v1/status`, que não altera nada (§1).
   Na instância: Administração › Integrações › "Testar conexão", com "aceita" nas três linhas.
5. Por último, ligue o destino dos avisos e publique a prévia de novo:
   `INTEROS_EVENTS_URL=https://<instância>/api/webhooks/erp`, na mesma linha da prévia.
   - A ordem importa: a instância precisa estar publicada com o segredo novo antes.
   - O ERP repete um aviso que recebeu `503`, mas não repete um recusado com `4xx`, como uma assinatura que não confere.

**Passo a passo (produção)**, com o mesmo cuidado (cada valor direto na Vercel). **Feito:** registradas no ERP em
29/11 e em uso pelo Interos desde 01/12, antes da aprovação da homologação.
1. Gere as três credenciais de produção, **todas sem `--empresas`** (§4):
   - licenças: `node scripts/interos/credencial.mjs interos-licencas-prd erp.license.read erp.license.write erp.modules.read erp.usage.read --assinatura=INTEROS_ASSINATURA_PRD`;
   - provisionamento: `node scripts/interos/credencial.mjs interos-prov-prd provisionamento:leitura provisionamento:escrita`;
   - Torre: `node scripts/interos/credencial.mjs interos-torre-prd torre:resumo torre:detalhe torre:transacoes`.
2. Na Vercel do **Interos** (ambiente **Production**):
   - `ERP_INTERCERT_URL`: o endereço de produção do ERP;
   - `ERP_INTERCERT_AMBIENTE=producao`;
   - os três tokens e o segredo de assinatura, nas mesmas variáveis da homologação;
   - um segredo de avisos **novo** em `ERP_INTERCERT_SEGREDO_EVENTOS`.
3. Na Vercel do **ERP** (ambiente **Production**):
   - as três entradas em `INTEROS_CREDENCIAIS`;
   - o segredo de assinatura em `INTEROS_ASSINATURA_PRD`;
   - o segredo de avisos em `INTEROS_OUTBOUND_SECRET`;
   - `INTEROS_EVENTS_URL=https://<domínio do Interos>/api/webhooks/erp`.
4. Publique de novo os dois projetos.

- Cada valor vai **direto para as variáveis da Vercel**, colado por quem tem acesso a elas. Do lado do ERP, isso
  vale para `INTEROS_CREDENCIAIS` (só hashes) e para a variável do segredo de assinatura. Do lado do Interos, para o
  token e o segredo.
- Nunca por chat, e-mail ou documento.
- Primeiro os de homologação (a de licenças restrita às empresas do piloto); os de produção, sem lista (§4). Na
  prática, os de produção entraram em 29/11, antes da aprovação da homologação.
- Homologação e produção têm credenciais e segredos **diferentes** (ids com sufixo `-hml` e `-prd`).
