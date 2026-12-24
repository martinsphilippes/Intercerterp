# Registro de progresso

Arquivo para retomar a execução do ponto exato em outra sessão.

## Concluído
- [x] Base: esquema único (~75 tabelas), `Store` Appwrite/memória (modo `deferred` com semântica do Appwrite), provisionamento idempotente (`npm run appwrite:setup` e `/primeiro-acesso`), testado em Appwrite 1.8 local.
- [x] Todos os módulos do PDF: acesso, vendas e caixa (PDV), produtos e estoque, clientes, financeiro e conciliação, compras/cotação/reposição/aprovação, fiscal (NF-e, NFC-e, NFS-e), administração, suporte, notificações, backup, painel, gerenciais, curva ABC e metas.
- [x] Seed de demonstração repetível e identificada (empresa DEMO, duas filiais, terminais, perfis, histórico e cenários do dia).
- [x] Isolamento por empresa no acesso a dados (`ScopedStore`), contexto consolidado restrito, rotas `/api` com contexto completo.
- [x] Revisão adversarial (93 confirmados + 21 baixos) → correções → verificação independente (44 itens) → 2ª rodada de correções → revisão final.
- [x] Testes: suíte completa nos modos imediato e `deferred`; tsc, lint e build limpos.
- [x] Varredura de navegação (230 páginas, 0 problemas) e 62 evidências (48 telas + 14 visões).
- [x] Documentação: README, arquitetura, matriz de cobertura (gerada), regras assumidas, integrações, validação, pendências externas.

- [x] Publicado: https://intercerterp.vercel.app (Vercel, região fra1, acesso público) com Appwrite Cloud (fra) provisionado — 83 tabelas, bucket único, demonstração carregada e administrador geral criado pela instalação em etapas (`/api/setup/run`, encerrada com `step=finish`).
- [x] PWA: manifesto, ícones (inclusive maskable e Apple), service worker (estáticos em cache, dados sempre pela rede, página offline), botão “Instalar app” e atalhos (PDV, Painel, Produtos, Receber).

## Gestão contábil — Fase 0 (fundação) · 06/10/2026
- [x] Decisões do dono: produto para vários escritórios; cliente contábil é cadastro próprio do escritório, com vínculo opcional à empresa que usa o ERP (XMLs e situação fiscal chegam sozinhos); infraestrutura paga depois.
- [x] Núcleo: `companies.kind` (retail | accounting), 9 tabelas novas, módulo `accounting` + ações, perfis do escritório, parametrização enxuta, menu e painel por tipo de empresa.
- [x] Domínio (`src/domain/accounting`): clientes PF/PJ com consulta de CNPJ ampliada (CNAEs, natureza, porte, QSA), situação com transições, regime com vigência, pessoas, estabelecimentos, grupos, departamentos/membros/responsáveis, carteira restrita por responsável, código de vínculo + aceite pela empresa (consentimento), leitura somente-consulta da empresa vinculada, entrega automática do pacote mensal na caixa de entrada, download por entrega.
- [x] Testes: `tests/accounting.test.ts` (12 cenários: parametrização, unicidade por escritório, isolamento entre escritórios, regime com vigência, transições, sócios ≤100%, raiz do CNPJ, carteira restrita, código/aceite/revogação, somente leitura, entrega idempotente e obrigação concluída).
- [x] Produção: 92 tabelas provisionadas; escritório de demonstração carregado (`step=demo-update`), usuários `contador`/`analista` no acesso rápido. Telas publicadas em `0f02b4e` (deploy READY); `demo-update` reaplicado entregou o pacote parcial do mês corrente (58 XML) na caixa de entrada; sem erros nos logs de execução. A varredura autenticada em produção não roda do ambiente de build (política de rede bloqueia o domínio da Vercel): verificação final pelo acesso rápido como `contador`/`analista`.
- [x] Telas `/contabil` (painel, clientes com filtros/exportação, cadastro com consulta de CNPJ, 360° em abas, grupos, departamentos e equipe, caixa de entrada com conferência/exportação) e cartão de vínculo em Integrações → Contabilidade (lado da empresa). Cinco frentes paralelas + revisores independentes no navegador; correções transversais: `isConflict`/`isNotFound` por nome, filtros "sem responsável"/"sem grupo", responsável com atribuições, consulta de CNPJ na edição, mensagens com rótulos, página não encontrado em português.
- [x] tsc, lint, suíte completa (392 testes × 2 modos), build de produção e varredura com build de produção em memória: admin 230 páginas/140 padrões, contador 138/95, analista 74/64 — 0 problemas, 0 erros de console, 14 rotas `/contabil` por perfil. Matriz: `docs/matriz-gestao-contabil.md`.
- Próximas fases (ver `docs/analise-gestao-contabil.md`): 1 obrigações da carteira, trabalhos recorrentes, revisão, documentos; 2 contratos, honorários, NFS-e, cobrança; 3 portal do cliente e atendimento com SLA; 4 horas, rentabilidade, comercial; 5 BPO, regularidade, migração, IA.

## Tela 67 — Certificados digitais · 13/10/2026
- [x] Leitura do guia visual comentado (13 p.); plano de correções aprovado no chat ("Vai"). Decisões: equipe de certificação = administradores da plataforma (operação delegável); cobrança da Intercert, separada da mensalidade; catálogo configurável (e-CNPJ A1 padrão).
- [x] Núcleo e domínio: `certificate_requests`, `accounting_certificates`; operações `accounting.certificates` e `certification.operate`; `src/domain/accounting/certificates.ts` (solicitação, cobrança real/manual, pagamento com referência, validação, emissão com .pfx, falha/nova tentativa, autorizações, download com confirmação de senha, cancelamento, certificados conhecidos, indicadores, fila, parâmetros); rotina diária; rota `POST /api/certificados/[id]`; componente de download protegido.
- [x] Testes `tests/certificates.test.ts` (11 cenários) e demonstração (usuário `certificacao`, catálogo, 4 protocolos com .pfx de demonstração emitido de verdade).
- [x] Telas (4 frentes paralelas + 4 revisores no navegador): `/contabil/certificados` (acompanhamento, validades/renovações, registrar certificado existente), `/contabil/certificados/nova`, protocolo `/contabil/certificados/[id]` (próxima ação por etapa, cobrança com prévia, cancelamento, autorização com evidência, download protegido, histórico), fila `/administracao/certificacao` (+ protocolo e parâmetros/catálogo), cartão "Certificados digitais" em Integrações → Contabilidade (titular), aba Certificados no 360°, indicadores no painel. Correções após revisão: perfis de loja sem `certification.operate`; valor ilegível vira mensagem de regra; "Limpar" preserva a aba; indicador "Concluídas" coerente com o link; mensagem adicional registrada nos envios manuais; 5º cliente na demonstração (Oficina Nordeste) com certificado a vencer para mostrar a renovação.
- [x] 403 testes × 2 modos, build e varredura do build (admin 230, contador 144, analista 78, certificacao 111 páginas — 0 problemas, 0 erros de console); publicado em `a21ff56`; produção com 94 tabelas e demonstração (`demo-update`: 4 protocolos, 5 clientes, usuário `certificacao`).

## Acesso bloqueado pelo banco pausado · 12/11/2026
- [x] Diagnóstico: ninguém entrava e o acesso rápido tinha sumido porque o projeto do Appwrite (gratuito) estava pausado por inatividade (`403 project_paused`, confirmado nos logs da Vercel e direto no serviço). A rota diária `/api/keepalive` não evita a pausa (o Appwrite só conta atividade no console) — passou a ser tratada como monitor.
- [x] Tela de login: aviso com o motivo e como liberar; acessos da demonstração sempre visíveis (lista de reserva quando o banco não responde, botões desligados); login, segunda etapa e recuperação de senha devolvem mensagem em vez de exceção (`docs/regras-assumidas.md` §47). `vendedora` ganhou setor no acesso rápido.
- [x] Segundo bloqueio encontrado nos avisos do Appwrite: cota de leituras do plano gratuito estourada em 11/11 (675,63 mil de 500 mil; leitura contada por linha). A tela de login passou a reconhecer também o limite do plano; reativar o projeto pode não bastar enquanto a cota não zerar.
- [x] Testes `tests/login-screen.test.ts` (12 cenários); tsc, lint e build limpos; conferência no navegador com o banco no ar, pausado, com acesso recusado e fora do ar.
- [ ] **Ação do titular:** reativar o projeto no console do Appwrite, conferir o uso da organização (cota de leituras) e decidir o plano (`docs/pendencias-externas.md`, item 1).
- [ ] Próximo passo técnico: medir e reduzir as leituras por tela (§47, pendências).

## Saída do Appwrite: Postgres, login próprio e Vercel Blob · 12/11/2026
- [x] Decisão do dono: levar banco, login e arquivos para a Vercel e encerrar o Appwrite (`docs/regras-assumidas.md` §48).
- [x] `PostgresStore` (`src/lib/db/postgres`): uma tabela por coleção gerada do esquema único (121 tabelas, 2.352 colunas, índices únicos que ignoram vazio), criação/atualização automática na primeira consulta de cada versão, transações reais, cliente `pg`.
- [x] Paridade com a referência dos testes: comparação operação por operação (`tests/postgres-store.test.ts`, 51 cenários) e **suíte inteira sobre o Postgres** (`TEST_STORE=postgres`): 930 de 931, igual à memória (a mesma falha nos dois: teste do SPED que depende do dia do mês). Paridade também contra PostgreSQL 16 de verdade pelo cliente de produção (`TEST_PG_URL`).
- [x] Ligação: `DATABASE_URL` tem prioridade sobre o Appwrite; login próprio em produção; arquivos no Vercel Blob privado; instalação (`/api/setup/run`, `/primeiro-acesso`, `npm run db:setup`); tela “configuração pendente”; avisos de banco indisponível para o Postgres (`tests/postgres-wiring.test.ts`).
- [x] Ponta a ponta em PostgreSQL 16 local com build de produção: instalação do zero (122 tabelas e 495 índices criados no primeiro acesso), demonstração de 7 dias carregada em 14,8 s numa chamada, login conferido, varredura como administrador — 287 páginas, 173 padrões de rota, todas com resposta 200 e nenhuma tela de erro (mediana 0,6 s por página).
- [x] **Erro intermitente de montagem da moldura, achado pela varredura e corrigido:** com banco de verdade a resposta chega em partes e, em ~2% das cargas, o navegador registrava erro de hidratação do React (418) e refazia a página inteira. Causa: o React embutido no Next 15.5 (19.2 canary de 08/2025) falha quando um elemento HTML tem um filho que chega numa linha posterior do fluxo de dados — o servidor adia elementos depois de ~3,2 KB na linha, e o menu passava disso. Não reproduz com o armazenamento em memória (por isso as varreduras anteriores não mostravam) e acontece com qualquer banco real. Correção: a moldura virou o componente de cliente `AppShell`, que recebe só dados (`src/components/shell/app-shell.tsx`). Depois: 300 visitas à tela mais pesada e nova varredura de 287 páginas, **0 erro**. Atualizar o Next para uma versão com o React corrigido fica como melhoria.
- [x] **Banco criado pelo titular (12/11):** Neon em São Paulo (PostgreSQL 18.7), conectado ao projeto. Endereço de teste da branch no banco novo: 121 tabelas criadas pela rota de instalação em 3,8 s; instalação vazia leva o login para o primeiro acesso, protegido pelo token.
- [x] **Diagnóstico da instalação** (`/api/setup/run?step=diagnostico`, sem expor credenciais) e três achados corrigidos **antes** de carregar dados (`docs/regras-assumidas.md` §48): (1) funções em Frankfurt e banco em São Paulo — 203 ms por consulta só de viagem; com `"regions": ["gru1"]` no `vercel.json`, **2 ms** (no Appwrite eram ~70 ms); (2) a chave que cifra a autenticação em duas etapas vinha da chave do Appwrite e cairia, em silêncio, numa chave fixa do código quando as variáveis fossem removidas — `AUTH_ENCRYPTION_KEY` própria criada na Vercel e chave fixa proibida em publicação; (3) banco fora de UTF-8 quebrava a busca sem acento sem nenhum erro — a criação das tabelas recusa e confere.
- [x] **Mesma versão do banco de produção:** paridade (55 cenários) e suíte inteira num PostgreSQL 18.7 de verdade, pelo cliente de produção e com conexões concorrentes reais — **949 de 949**, igual à memória e ao Postgres embutido. A concorrência real mostrou uma suposição de dois testes (metas e fechamento de comissão): a segunda de duas confirmações simultâneas pode ser recusada como duplicada em vez de receber o mesmo registro; o invariante — um único registro — vale nos dois casos, e os testes passaram a conferir o invariante (o produto não mudou).
- [x] **Transações no Postgres blindadas** (apareceu no servidor de verdade, pelo aviso do cliente `pg` sobre comandos simultâneos na mesma conexão): operações disparadas em paralelo dentro de uma transação passam uma por vez — antes, um conflito de índice único no meio derrubava a transação inteira; transação que o banco abortou não é mais confirmada — antes, um erro do banco tratado lá dentro devolvia “feito” com nada gravado; e operação que esperava na fila de uma transação desfeita não roda depois, fora dela. Tudo com teste e contraprova.
- [x] Teste do SPED que falhava nos primeiros 12 dias de cada mês (a nota a confirmar da demonstração entra 12 dias antes de hoje) passou a conferir a pendência no arquivo do mês em que ela entrou.
- [x] Limites dos planos gratuitos lidos na documentação dos provedores e registrados (§48); carga da demonstração medida: 13,8 mil idas ao banco e 63 arquivos (0,25 MB).
- [x] **Decisões do titular (13/11):** não há dado do Appwrite a preservar — pode ser desligado, e o roteiro de cópia não será feito; começar nos planos gratuitos e contratar os pagos depois.
- [x] **Arquivos no próprio banco; Blob opcional (13/11):** o titular fica nos planos gratuitos por enquanto, e criar o Blob era o passo manual que segurava a instalação. Sem Blob conectado, XML, anexos, certificados e cópias de segurança ficam numa tabela do banco, gravados dentro da mesma transação da operação; com Blob conectado vão para ele e, se ele recusar (fora do ar ou bloqueado pelo plano — 30 dias no gratuito), para o banco. O identificador diz onde cada arquivo está, então os dois destinos convivem. A demonstração inteira carrega só com o banco (`tests/postgres-files.test.ts`; `docs/regras-assumidas.md` §48).
- [x] **Demonstração no banco novo e acesso conferido (13/11):** carregada pela rota de instalação em 67 s numa chamada (9 empresas, 23 usuários, 49 vendas, 55 documentos fiscais, 63 arquivos no banco; banco em 24 MB). No endereço de teste da branch: tela de login com os 21 acessos rápidos (computador e celular), entrada pelo acesso rápido, XML baixado do banco e varredura como administrador — 287 páginas, 173 padrões de rota, todas 200, sem erro de console nem de hidratação. Suíte: 955 de 955 em memória, Postgres embutido e PostgreSQL 18.7 de verdade. O rastreador (`scripts/dev/crawl.mjs`) passou a entrar pelo acesso rápido e a sair pelo proxy, para varrer uma publicação.
- [x] **Acesso rápido fixo na tela de login (13/11):** decisão do titular — os logins de acesso ficam na tela inicial até ele mandar tirar. Registrada no código, nas regras (§47), no README e na variável `SHOW_DEMO_LOGIN` da Vercel. Como a senha está na tela e qualquer visitante entra como Administração, os usuários da lista ficam protegidos enquanto o acesso rápido estiver ligado: não são inativados nem suspensos, não trocam senha, e-mail ou login, não viram administrador geral, não usam autenticação em duas etapas, não recebem link de “Esqueci minha senha” e não são bloqueados por tentativas erradas — nem pelo administrador geral (`tests/quick-access-pin.test.ts`, com contraprova de cada trava).
- [x] **Publicado em produção (13/11, PR #1, autorizado pelo titular):** endereço oficial no banco novo, em São Paulo. A produção tem banco próprio (a integração do Neon separa a publicação de teste em outra ramificação): começou vazio e a demonstração foi carregada nele em 65 s. Conferido no endereço oficial: 21 acessos rápidos na tela inicial (computador e celular), entrada pelos botões, XML baixado do banco, sete senhas erradas sem travar o botão, varredura — 287 páginas, todas 200, sem erro.
- [ ] **Depende do titular:** (a) ~~informar o e-mail do administrador geral~~ feito em 26/11 (conta criada na produção pelo passo `owner`, com troca de senha no primeiro acesso); (b) ~~autorizar a publicação em produção~~ feito; (c) ~~remover as variáveis `APPWRITE_*` na Vercel e apagar o projeto no console do Appwrite~~ feito pelo titular em 26/11 (o código do Appwrite saiu no PR #5). Ainda recomendado: renovar o `SETUP_TOKEN`. Opcional nos planos pagos: conectar o Blob privado.
- [x] **Appwrite retirado do código (26/11/2026; o titular desligou o serviço):** saíram banco, login, arquivos, e-mail pelo Appwrite Messaging, provisionamento, restauração em “nova base Appwrite”, `npm run appwrite:setup` e a dependência `node-appwrite`; Postgres, memória, login próprio, arquivos (banco/Blob) e e-mail (Resend) sem mudança. As variáveis `APPWRITE_*` que restam na Vercel são ignoradas — falta o titular apagá-las (`docs/pendencias-externas.md`, item 1; §48). Suíte: 1698 de 1698 em memória e 1692 no Postgres (mais 6 só de memória); tsc, lint e build limpos.

## Pendente (depende de terceiros)
- Credenciais dos provedores (Focus NFe, Mercado Pago, e-mail, TEF, banco).

## Como retomar
1. `npm install` · `npm test` · `MEMORY_TX_MODE=deferred npm test` · `npx tsc --noEmit` · `npx next lint`.
2. Postgres local (opcional): `DATABASE_URL` em `.env.local`, `npm run db:setup`, `npm run seed`.
3. `npm run build && npm start` · `node scripts/dev/crawl.mjs` · `node scripts/dev/evidence.mjs` · `node scripts/docs/build-matrix.mjs`.

## Comércio digital — Telas 49–64 (guia v2.0) · 18/11/2026
- [x] Guia de 64 telas (v2.0) adotado como referência oficial (`docs/referencia/Intercert_ERP_64_Telas_Comentadas.pdf`); decisões do titular: loja própria por empresa com domínio próprio, Gateway e Banco Intercert depois (ambiente pronto), quatro modalidades de entrega.
- [x] Domínio `src/domain/ecommerce/` (loja, modelos, domínios, catálogo, carrinho, cupons, frete, checkout, pedidos, NF-e do pedido, banco, monitor, canais, imagens, provedores) + 11 tabelas, 6 operações de permissão, recurso `comercioDigital`, 4 integrações na Central, rotina diária de expiração.
- [x] Gestão no ERP (Telas 49–60) em `/comercio-digital/*` e vitrine pública (Telas 61–64) em `/loja/<endereço>` ou domínio próprio (middleware + verificação por TXT); avisos do gateway em `/api/loja/gateway/<provedor>/<loja>`.
- [x] Testes: `tests/ecommerce.test.ts` (12 cenários, memória e PostgreSQL) e `tests/ecommerce-demo.test.ts` (demonstração e reexecução sem duplicar). Demonstração “Loja Modelo” com 7 pedidos pelo fluxo real.
- [x] Documentação: especificação e lacunas (`docs/referencia/telas/comercio-digital.md`), matriz (Telas 49–64), regras §49, pendências 13–17.
- [x] Verificação: suíte completa 979/979 (memória) e testes do comércio digital no PostgreSQL; build de produção limpo; compra de ponta a ponta no navegador (produto → carrinho com cupom → checkout → Pix → pagamento simulado), simulador de retorno (evento repetido sem nova baixa), NF-e, expedição, conciliação, monitor e prévia; varredura do ERP com o build de produção: 333 páginas, 208 padrões de rota, 0 problemas. Achados corrigidos na verificação: demonstração com 30 dias de histórico sem saldo (reposição rastreável e cenários isolados), parâmetros de URL vazios (banco, simulador, expedição), uma linha do monitor por produto, código IBGE completado pelo CEP no servidor.
- [x] **Publicado em produção (18/11, PR #2, autorizado pelo titular):** publicação pronta em 3 min, em São Paulo; as 11 tabelas novas foram criadas sozinhas no primeiro acesso (diagnóstico: esquema aplicado, consultas de 4 ms, banco com 29 MB). Demonstração atualizada pela rota de instalação (`step=demo-update`, uma chamada, 11,8 s): Loja Modelo publicada, 11 produtos no catálogo (10 na vitrine — o Cinto fica de fora por falta de peso, de propósito), 7 pedidos IC-1041 a IC-1047 nos estados previstos, 3 carrinhos abandonados. Conferência no endereço oficial **só de leitura** (sem compra nem aprovação de teste, para não sujar a demonstração; o fluxo de escrita foi conferido na publicação de teste com banco real): 21 acessos rápidos na tela inicial (computador e celular); vitrine, produto, carrinho, 5 páginas institucionais, `robots.txt` e `sitemap.xml` com resposta 200, loja inexistente 404, celular em 2 colunas sem rolagem lateral, sem service worker do ERP na vitrine; 14 telas de gestão com resposta 200 (mediana ~1 s medida daqui), 7 pedidos na lista, monitor com 1 falha (Cinto), banco com 4 transações, “Ver loja” levando à vitrine. Varredura completa do ERP em produção como Administração: 337 páginas, 209 padrões de rota (42 do comércio digital e da vitrine), todas com resposta 200, sem tela de erro, erro de página ou de console (mediana 1,0 s e 95% abaixo de 1,4 s, medidos daqui). Erros de execução na Vercel: só o aviso já conhecido do modo SSL do cliente `pg`.
- [x] **Duas melhorias pedidas pelo titular, publicadas em produção (18/11, PR #3):** (1) a miniatura da loja na Central, no editor e nos modelos mostra os produtos, preços, categorias e a ordem da vitrine (antes: produtos ilustrativos que não existiam no catálogo), com o produto da oferta no modelo Campanha, exemplos rotulados só para loja sem produto à venda e foto que não abre voltando para a ilustração da categoria; (2) a conexão do banco escreve `sslmode=verify-full` — mesma conexão de hoje, sem o aviso que aparecia como erro no painel da Vercel e sem afrouxar na próxima versão do cliente `pg` (§48, §49). Verificação: suíte 983/983, testes do comércio digital e do SSL também no PostgreSQL, build limpo, varredura local de 333 páginas sem problema; foto real e foto com erro simulado conferidas no navegador; na publicação de teste e na produção (só leitura): miniatura com os produtos reais nas três telas (computador e celular), vitrine, 21 acessos rápidos e telas de gestão sem erro. Nos registros da Vercel, a última ocorrência do aviso de SSL é de antes da publicação; depois dela, nenhum aviso nem erro.

## Multiempresa e Interos · 26/11/2026
- [x] **Mapeamento antes de alterar** (`docs/multiempresa/mapeamento/01..06`):
  - 132 coleções;
  - 297 portas sem escopo classificadas;
  - identidade e permissões, rotinas, arquivos e APIs;
  - hierarquias entre empresas (escritório contábil, rede, certificação);
  - indicadores para a Torre;
  - inventário de telas e APIs, com os achados corrigidos.
- [x] **Isolamento no servidor** (`docs/multiempresa/arquitetura.md`):
  - Store restrito à empresa em todo contexto, com condição de dono dentro do SQL;
  - tabelas da plataforma fora do alcance das empresas;
  - modos estrito, observar e legado;
  - plataforma explícita (`isPlatform`) e vínculos explícitos entre empresas (`company_relations`);
  - módulos por contrato e suspensão em dois modos;
  - credenciais de demonstração só no ambiente de teste (`ERP_AMBIENTE`).
- [x] **Administração pelo cliente** (`docs/multiempresa/administracao.md`):
  - convites, perfis por módulo, tela, ação e escopo;
  - cargo e filiais por empresa;
  - encerrar sessões e recuperação iniciada pelo administrador;
  - último administrador por empresa;
  - impacto antes de salvar perfil compartilhado;
  - ninguém concede nem assume acesso maior que o próprio.
- [x] **Interface de serviço do Interos v1** (`docs/interos/contrato-interos-erp-v1.md`):
  - provisionamento retomável e idempotente: criar, vincular por código, unidade, módulos, administradores, convites,
    suspender, reativar, retomar;
  - Torre de Controle só de leitura, com 13 rotas e os números das telas;
  - 46 exemplos reais conferidos a cada execução da suíte.
- [x] **Migração verificável** (`docs/multiempresa/migracao.md`): simular e aplicar, retrato antes e depois, fila de
  revisão para o ambíguo, rollback em três níveis.
- [x] **Homologação** (`docs/multiempresa/homologacao.md` e `homologacao-previa.md`):
  - **automatizada:** 620 verificações com duas contratantes criadas pelo Interos, passando em memória e no Postgres:
    - regressão de 10 fluxos por empresa: PDV, venda, devolução, pedido com NF-e, compra, financeiro, fiscal,
      notificação, cópia de segurança e loja;
    - matriz de 291 tentativas de acesso cruzado por sentido;
    - com o isolamento desligado, ela falha.
  - **na prévia publicada:** 80 de 80 verificações, com migração, convites pela tela, administração pelo cliente
    (filial e login da própria empresa, sem criar empresa), acesso cruzado por telas, APIs, arquivos, exportações,
    busca, Torre e provisionamento, e suspensão. A varredura abriu 336 páginas sem problema e
    os 21 acessos rápidos continuam na tela de login.
  - **achados corrigidos:**
    - suspensão valendo só depois de até 15 s em outras instâncias;
    - numeração de RPS aceitando filial de outra empresa;
    - referências de filial, arquivo e destinatário não conferidas;
    - assumir a conta de quem tem mais acesso.
  - **suíte inteira:** 1696 testes em memória e 1690 no Postgres (mais 6 só de memória), build de produção limpo.
- [x] **Publicado em produção (26/11/2026, autorizado pelo titular):**
  - **PR #4:** multiempresa. A migração foi aplicada na produção com conferência idêntica antes e depois
    (`docs/multiempresa/migracao.md` §7).
  - **PR #5:** retirada do Appwrite.
  - **PR #6:** correção da tela Ajuda, achada na verificação da própria publicação.
  - **Conferência final:** 21 acessos rápidos, interface do Interos em `503` (sem credenciais até o aceite),
    varredura de 336 páginas e 208 padrões de rota sem problema, nenhum erro de execução.
  - **Credenciais da equipe do Interos** entregues ao titular; valem só na homologação.
- [x] **Administrador geral (26/11/2026):** conta do e-mail informado pelo titular criada na produção pelo passo
  `owner` da instalação, com senha inicial entregue ao titular por arquivo. A troca da própria senha no primeiro acesso
  foi publicada no PR #7 (Minha conta › Segurança).
- [ ] **Depende do titular e do Interos:** aceite da homologação e próximas versões do contrato
  (`docs/pendencias-externas.md`, itens 18–21). Credenciais de produção registradas em 29/11 e em uso pelo Interos desde
  01/12; `ERP_AMBIENTE=producao` desde 29/11.


## Modularização por empresa contratante e integração Interos (26/11)

- [x] Catálogo `catalogo-modulos-erp-v1` (1.0.0): 81 entradas.
  - 36 módulos comerciais, 31 funções opcionais, 5 componentes técnicos e 6 recursos da plataforma.
  - 3 lacunas e 60 permissões mapeadas.
  - Grafo validado, sem ciclos.
  - Inventário e matriz gerados do código (`npm run modules:inventory`).
- [x] Regra de acesso aplicada em: telas (pelo caminho real), menu, recursos, 392 server actions, APIs, exportações, rotinas e vitrine pública. Avisos do gateway e fila de tarefas são preservados como obrigações.
- [x] Desligamento com simulação de impacto, cascata, pendências em andamento, conclusão automática e reativação com configuração preservada.
- [x] API `/api/interos/v1`:
  - catálogo, empresas, módulos, simulação, aplicação, histórico, linha de base e operações;
  - token servidor a servidor com escopos, Idempotency-Key, If-Match e operação agendada.
- [x] Migração: linha de base em `legacy` (rotina diária, `?step=modules-baseline` ou `npm run modules:baseline`); provisionamento seletivo de empresa nova; Administração › Módulos contratados.
- [x] Verificação:
  - 1033/1033 testes (memória), dos quais 50 são novos;
  - 1033/1033 também na suíte inteira sobre o Postgres;
  - typecheck, lint e build limpos.
- [ ] Pendente: tabela de catálogo inicial do titular (não recebida), homologação com Postgres no ambiente de homologação (a local, em memória, foi feita) e credencial `INTEROS_CLIENTS` em produção (superado: o registro passou a ser `INTEROS_CREDENCIAIS`, homologado em 27/11; ver "Integração Interos unificada").

## Modularização integral — Fases 6 a 10 (26/11)

- [x] Decisões do titular registradas: homologação antes da venda, carências de 7 dias, emissão fiscal nunca bloqueada, 67 unidades, oculto/oportunidade, token+HMAC, pull diário + reenvio, perfil por atributos.
- [x] Licença versionada (`src/domain/licensing`).
  - Estados, carências e agendamentos locais.
  - Trava por empresa.
  - Homologação e preservação de acesso.
  - Limites.
  - Eventos assinados.
  - Reconciliação.
  - Telemetria.
  - Solicitação de contratação.
- [x] API `/api/interos/v2`: catálogo, empresas, licença, simulação, histórico, sync, usage, errors, upsell-requests.
- [x] Menu bloqueado/oportunidade. Cargo, departamento e função no usuário.
- [x] Verificação: suíte completa verde em memória; testes de licença, habilitação e catálogo v2 também no Postgres; typecheck e lint limpos.
- [ ] Pendente:
  - ~~tela da regra "perfil por cargo"~~ (feita em 11/12: Parâmetros + opção no cadastro de usuário);
  - ~~configurar `INTEROS_*` e homologar com o Interos real~~ (feito na integração unificada, 27/11: `INTEROS_CREDENCIAIS`, `INTEROS_EVENTS_URL` e `INTEROS_OUTBOUND_SECRET`);
  - homologar Focus/SEFAZ e Banco Intercert.

## Integração Interos unificada — pendências do Interos (26/11)

- [x] Uma versão com as quatro APIs (merge da modularização sobre o multiempresa; 12 conflitos resolvidos).
- [x] Um esquema de credencial: registro único, famílias de escopo, empresas do piloto, assinatura e rotação (`docs/interos/credenciais.md`).
- [x] v1 de módulos respeita as empresas da credencial (403 `company_not_allowed`, com teste).
- [x] As 15 correções de comportamento, cada uma com teste de regressão (`docs/interos/pendencias-integracao.md` §2).
- [x] Vocabulário único: unidades v2 como referência, com a tradução publicada no catálogo; o provisionamento nasce com a habilitação traduzida.
- [x] Catálogo v2 com `companyKinds` por unidade e dependências "basta um".
- [x] Homologação com o Interos real (27/11): o Interos criou a empresa e a licença inicial foi aplicada na mesma
  versão; alteração de módulo aplicada, avisos entregues na hora, Torre pelo mesmo endereço; suíte 1812/1812 e build
  limpos (`docs/interos/pendencias-integracao.md` §9).
- [x] Validação do catálogo v2 pelo titular: 67 de 67 unidades aprovadas sem ajustes (11/12); publicada a versão `2.0.0`.
- [x] Publicação na homologação (26/11) e credenciais de homologação (27/11; a de licenças restrita às empresas do
  piloto); homologação com empresas de teste (`docs/interos/pendencias-integracao.md` §10).
- [x] Credencial de licenças sem lista alcança só as empresas ligadas ao Interos; a não vinculada responde 404, como
  inexistente (correção 16, com teste).
- [x] Exibição por unidade (fase A, 27/11): `displays` no retrato vence o padrão da empresa só para a unidade; menu,
  "módulo indisponível" e "Solicitar contratação" seguem a unidade (correção 17, com teste).
- [ ] Fase B: tirar e esconder funções de dentro das unidades (prioridade marcada pelos validadores na planilha).
- [x] Credenciais de produção: registradas no ERP em 29/11, as três sem lista de empresas, e em uso pelo Interos desde
  01/12, antes da aprovação da homologação.

## Emissão sem custo de provedor — SEFAZ direto, fase 1 (11/12)

- [x] Decisões do titular: segredos cifrados por empresa (cofre fiscal), UF piloto SP, um PR por fase.
- [x] Provedor `sefaz` (NF-e 55): XML 4.00 a partir do payload da Focus, chave com DV, assinatura XMLDSig, SOAP 1.2 com
  TLS mútuo e cadeia ICP-Brasil, autorização/recibo/consulta/status, idempotência por chave, nfeProc guardado.
- [x] Cofre fiscal (`fiscal_secrets`) e opção "guardar a senha cifrada" no envio do certificado.
- [x] Registro só aditivo (provedores, catálogo de integrações, tela); Focus e Simulação inalterados; nenhum teste
  existente alterado.
- [x] Testes: 13 unitários e 7 de contrato com servidor SOAP falso (TLS mútuo), também no Postgres; suíte inteira verde.
- [x] Fase 2: cancelamento (110111), CC-e (110110) e inutilização da NF-e direto na SEFAZ, com consulta antes de
  qualquer reenvio; DANFE do ERP com tarja de homologação; fim da cópia dupla do XML (`docs/fiscal/sefaz-direto.md` §11).
- [x] Fase 3: NFC-e direto na SEFAZ com QR Code v2/v3 conforme a UF, CSC no cofre, cancelamento, inutilização e
  contingência off-line segura (só quando é certo que a SEFAZ não recebeu o pedido) (`docs/fiscal/sefaz-direto.md` §12).
- [x] Fase 4: NFS-e Padrão Nacional direto na Sefin Nacional (provedor `nfse_nacional`, ou a NFS-e do próprio SEFAZ
  direto): DPS v1.01 assinada e validada no XSD oficial, consulta pela DPS antes de reenviar, cancelamento e101101,
  DANFSe do ERP (`docs/fiscal/sefaz-direto.md` §13).
- [ ] Homologação real (SEFAZ-SP e produção restrita da NFS-e) e liberação do catálogo — fase 5 (`docs/fiscal/sefaz-direto.md` §10).

## Demonstração: carga padrão de 45 dias (11/12)

- [x] A carga do `npm run seed` vai até o fim. Antes parava em "Estoque insuficiente — CADERNO", achado na homologação
  do Interos (`docs/interos/pendencias-integracao.md` §9).
  - O pedido da Escola, a venda do kit e as transferências completam o saldo que falta antes de usar o estoque
    (`src/domain/seed/demo-stock.ts`).
  - A venda do kit e a transferência com avaria agora saem na primeira carga, não só na segunda.
  - Teste da carga padrão em `tests/seed.test.ts`. A carga simulada passou em 65 datas.

## Catálogo de módulos v2: versão 2.0.0 (11/12)

- [x] Conferência das 67 unidades comerciais numa página de validação, com decisão por unidade, autor e horário.
  Resultado: 67 certas, nenhum ajuste (`docs/regras-assumidas.md` §55).
- [x] Catálogo publicado como `2.0.0`: no JSON, no Markdown e no módulo de runtime (`units-v2.generated.ts`) mudaram só a
  versão e o status. O conteúdo comercial é idêntico ao validado.
- [x] Teste "versão publicada" (`tests/modules-catalog-v2.test.ts`): o conteúdo comercial de cada versão publicada é
  fixo. Conteúdo novo exige versão nova, porque o Interos usa a versão como ETag do catálogo.
- [x] Em produção pelo PR #20 (11/12).
- [x] O Interos importou o catálogo `2.0.0` pela produção em 12/12 (a conferência anterior, de 11/12 às 22:07 UTC, foi
  antes da publicação). Ele não tem homologação desde 01/12. A instância de teste da rodada final importa a `2.0.0` da
  homologação do ERP na primeira conferência.
- [ ] Fase 5 da SEFAZ: ao liberar NF-e, NFC-e e NFS-e no catálogo, subir a versão (o teste avisa).

## Envio de arquivo na produção: imagem do produto (14/12)

- [x] Causa do erro de 11/12 em /produtos/novo ("Arquivos no banco exigem o armazenamento Postgres."): o Next.js
  carrega uma cópia dos módulos do servidor por camada. A página roda em `rsc`, e a ação do botão Salvar roda em
  `action-browser`. O banco e os arquivos ficam em `globalThis`, e a ação não reconheceu, pela classe, o banco criado
  pela página. O build de produção leva duas cópias dos módulos de arquivos e de tipos na página de produto novo.
- [x] Reproduzido com o build de produção num Postgres local. Com o servidor recém-ligado, abrir a tela e salvar com
  imagem dava o mesmo erro, e o produto ficava gravado sem a imagem atrás da mensagem "Erro inesperado".
- [x] Correção: marca nas classes que cruzam camadas (`brandClass`, `src/lib/core/brand.ts`). O `instanceof` passa a
  valer entre cópias para o banco, os erros do banco e os erros de regra. Também volta a funcionar a nova tentativa
  automática quando duas gravações se cruzam, e a mensagem de regra aparece no lugar de "Erro inesperado".
- [x] A imagem é conferida (tipo e tamanho) antes de gravar o produto: imagem recusada não deixa produto gravado sem
  ela.
- [x] Conferido no build de produção corrigido: a imagem é salva e aparece na página do produto, e um arquivo que não é
  imagem recebe a mensagem certa, sem produto gravado. Testes em `tests/copias-de-modulo.test.ts`: falham sem a
  correção e passam com ela. A bateria toda passa (107 arquivos, 1936 testes).
- [x] Conferido na prévia da Vercel (`70b9d6f`), às 22:35 UTC: um produto de teste foi salvo com imagem, e a imagem
  apareceu na página dele. Depois ele foi excluído. Nenhum erro ou aviso nos logs.
- [ ] Publicar em produção, com o OK do titular.

## Três entregas novas: Consulta de preços, PDV híbrido e Transporte (pedido de 15/12/2026)

Pedido do titular, em 7 fases, **um PR por fase**, nesta ordem: 1 Consulta de preços; 2 PDV híbrido (vender sem
internet e sincronizar); 3 NFC-e em contingência off-line no caixa; 4 Transporte — cadastros mínimos e MDF-e; 5 CT-e;
6 CIOT; 7 homologação real e liberação no catálogo. Regras que valem para todas as fases:

- **Nada do que existe muda**: tudo aditivo; PDV online, emissão fiscal atual (Focus, SEFAZ direto, Simulação),
  importação de CT-e recebido, conector de periféricos e telas atuais continuam iguais. Nenhum teste existente é
  alterado ou removido. Não mexer no Interos; não criar tipo de empresa (tudo vale para `retail`).
- Toda tela/ação nova com permissão própria e auditoria (criar, alterar, revogar, emitir). Segredos só no cofre
  fiscal ou pelo nome da variável; nunca em log: chave privada, senha, CSC, token de aparelho, XML completo.
- Catálogo: unidades novas entram como EXT, **não vendáveis**; OP e vendável só depois do teste real (fase 7). A
  versão do catálogo v2 sobe com sufixo `-proposta` (o teste de impressões validadas pula versões `-proposta`).
- Conversa com o titular só em português simples; pedidos ao titular no fim de cada fase; nunca pedir senha/chave.
- Verificação de cada fase: `npx tsc --noEmit`, `npx next lint`, `npx vitest run`, `MEMORY_TX_MODE=deferred npx
  vitest run`, `TEST_STORE=postgres npx vitest run`, `npx tsx scripts/modules/build-catalog-v2.ts --check`,
  `npm run build`.

### Fase 1 — Consulta de preços (15/12)

- [x] Unidade 46.11: terminal web de consulta (`/consulta-precos`), pareamento por código de uso único (10 min, só
  hash), token do aparelho em cookie httpOnly (só hash no banco), revogação, “visto por último”, contador e limite de
  60 consultas/min, configuração da tela por filial, disponibilidade opcional sem quantidade. Detalhes:
  `docs/consulta-precos.md`.
- [x] Regra consulta = PDV com o mesmo código: `pdvPriceBasis` (novo, em `sale-pricing.ts`, usado também por
  `prepareSale` — comportamento igual) e `findSkusByCode` (leitura de código extraída da rota do PDV, comportamento
  igual).
- [x] Permissão `pricecheck.manage`; tabelas `price_check_devices` e `price_check_rate` (mapeadas em
  `docs/MODULE_CATALOG/tabelas.tsv`); rotina `pricecheck.maintenance`; módulo v1 `vendas.consulta_precos`.
- [x] Catálogo v2 `2.1.0-proposta`: 46.11 PLAN → EXT, ADD_ON, requer 01.04, retail, não vendável.
- [x] Testes: `tests/price-check.test.ts` (22). Bateria: 108 arquivos, 1.958 testes no modo imediato; Postgres verde
  (os pulos são os previstos nos próprios testes existentes, só para memória). No modo `deferred`, 3 testes de `tests/postgres-store.test.ts` falham **também
  sem esta mudança** (conferido no commit anterior): são de paridade com o Postgres e não valem para esse modo.
  tsc, lint e build limpos.
- [ ] Teste em aparelho real (`docs/validacao.md` §6) — depende do titular (tablet/celular + leitor,
  `docs/pendencias-externas.md` item 22).

Fase 1 publicada (PR #25, merge em 15/12/2026).

### Fase 2 — PDV sem internet (15/12)

- [x] Unidade 07.18 / módulo v1 `vendas.pdv_offline`: tela `/pdv-offline` (estática, dados só no IndexedDB do aparelho,
  abre sem internet pelo service worker), pacote do terminal por 24 h preso ao caixa aberto, fila com chave de
  idempotência, envio automático, pendências de sincronização para o gerente (tentar de novo, aceitar o valor cobrado
  com motivo, descartar com motivo), bloqueio em filial com NFC-e real, só dinheiro e cartão avulso, CPF apagado depois
  de concluir/descartar, botão para apagar os dados do aparelho. Detalhes: `docs/pdv-sem-internet.md`.
- [x] Permissões `pdv.offline` e `pdv.offline_manage` (só o Administrador recebe automaticamente; perfis padrão de
  operador/gerente não mudaram). Tabelas `pdv_offline_packages` e `pdv_offline_sales`. Menu “PDV sem internet”.
- [x] Catálogo v2 `2.2.0-proposta`: 07.18 PLAN → EXT, ADD_ON, requer 07.01, não vendável. A mensagem de licenciamento
  “adicionais exigem item próprio” passa a listar só adicionais vendáveis (o teste existente do licenciamento continua
  igual e passando).
- [x] Revisão independente: 3 achados corrigidos (instante único do recebimento; caixa trocado no terminal vira
  pendência; corrida entre dois envios nunca deixa registro pendente/descartado com a venda gravada).
- [x] Testes: `tests/pdv-offline.test.ts` (14). Bateria: 109 arquivos, 1.972 testes; Postgres verde; `deferred` só com
  as 3 falhas antigas de `tests/postgres-store.test.ts`; tsc, lint (6 avisos, 1 a menos que antes) e build limpos.
  Teste no navegador (Chromium, build de produção): página recarregada sem internet, venda guardada e enviada ao
  voltar a internet.
- [ ] Teste num caixa real (`docs/validacao.md` §6; `docs/pendencias-externas.md` item 23).

Fase 2 publicada (PR #26, merge em 15/12/2026).

### Fase 3 — NFC-e off-line no caixa: parada para decisão do titular (15/12)

- [x] Avaliado assinar a NFC-e no navegador do caixa (WebCrypto, chave não exportável): **não é seguro** — a chave do
  e-CNPJ precisaria sair do cofre fiscal e, mesmo “não exportável”, poderia ser usada por qualquer script da página
  (XSS, extensão, dependência) para assinar qualquer documento em nome da empresa. Decisão registrada em
  `docs/fiscal/adr-001-nfce-offline-no-caixa.md`, com a proposta do **conector local do caixa** (certificado no
  repositório do sistema operacional, só assina NFC-e numa faixa de números reservada, o ERP transmite pelo SEFAZ
  direto já existente).
- [x] Como pedido, a fase parou aqui: **nenhum código mudou**. Filiais com NFC-e real continuam fora do PDV sem
  internet; a contingência off-line do servidor continua valendo no PDV on-line.
- [ ] Decisão do titular (`docs/pendencias-externas.md` item 24).

Fase 3 publicada (PR #27, merge em 15/12/2026).

### Fase 4 — Transporte: cadastros mínimos e MDF-e da carga própria (15/12)

- [x] Unidade 04.05 (incluídas 04.23, 40.01 e 40.02), chave nova `fiscal.mdfe_carga_propria` (a antiga
  `fiscal.mdfe` continua “planejada”, porque testes existentes dependem disso). Catálogo `2.3.0-proposta`: EXT, módulo
  comercial, requer 04.01, retail, **não vendável**.
- [x] Veículos (tração/reboque, placa única, RENAVAM, tara, capacidade, rodado, carroceria, UF) e motoristas (nome,
  CPF validado). Telas `/transporte/veiculos` e `/transporte/motoristas`.
- [x] MDF-e 3.00b rodoviário, carga própria (tpEmit 2): rascunho a partir das NF-e autorizadas (destino, valor e peso
  automáticos; uma UF de destino; nota em um só manifesto), emissão com número e chave estáveis, “sem resposta” →
  consulta pela chave antes de reenviar, encerramento, cancelamento (24 h), inclusão de motorista, DAMDFE com QR Code,
  XML (`mdfeProc`/`procEventoMDFe`) guardado no documento. Provedores: Simulação (padrão) e SEFAZ direto SVRS
  **só homologação** (`MDFE_PRODUCTION_RELEASED = false`), com o mesmo certificado/cofre da NF-e. Cada manifesto
  guarda o provedor que o emitiu.
- [x] Alerta de MDF-e sem encerramento há 5+ dias: no topo da lista e na rotina diária `mdfe.open_alert`
  (notificação resolvida ao encerrar/cancelar).
- [x] Permissões `transport.manage`, `mdfe.issue`, `mdfe.cancel`, `mdfe.configure`; auditoria de tudo, sem CPF e sem
  XML. Fontes oficiais e decisões: `docs/fiscal/mdfe.md`; esquemas em `tests/fixtures/mdfe`.
- [x] Ajuste mínimo em `src/domain/licensing/license.ts`: reativação das unidades preservadas repete a passagem até
  estabilizar (MDF-e depende da NF-e, ambas preservadas). Resultado igual para o que já existia.
- [x] Testes: `tests/mdfe.test.ts` (16), XML validado com `xmllint` nos XSD oficiais.
- Ficou para depois (documentado): MDF-e de transportadora a partir de CT-e e eventos de inclusão de DF-e e de
  pagamento da operação (fase 5/6, só fazem sentido para prestador de serviço); veículo de terceiro (proprietário e
  RNTRC) e RNTRC da empresa (exigidos com CT-e/CIOT); seguro fica como dado do manifesto (opcional na carga própria).
- [ ] Homologação real na SVRS (`docs/validacao.md` §6; `docs/pendencias-externas.md` item 25).

Fase 4 publicada (PR #28, merge em 15/12/2026).

### Fase 5 — CT-e: emissão do frete (15/12)

- [x] Unidade 04.04, chave `fiscal.cte_emissao`, requer 04.05. Catálogo `2.4.0-proposta`: EXT, módulo comercial,
  retail, **não vendável**. Importação de CT-e recebido (`compras.cte`) não mudou.
- [x] CT-e 4.00 rodoviário normal: remetente e destinatário do cadastro de clientes, tomador remetente (CIF) ou
  destinatário (FOB), componentes do frete, NF-e da carga (uma NF-e em um CT-e vivo por vez), CFOP automático
  (5353/6353), ICMS 00/20/40/41/51/90/Simples Nacional, IBS/CBS com a reforma ligada, cobrança, QR Code, DACTE,
  cancelamento em 168 h (bloqueado por MDF-e não cancelado — regra Q15). Provedores: Simulação (padrão) e SEFAZ direto
  **só homologação** (`CTE_PRODUCTION_RELEASED = false`), autorizador pela UF da filial; endereços em
  `src/domain/transport/data/cte-webservices.json` (origem e data no arquivo; gerador em `scripts/transport/`).
- [x] Título a receber do frete (com Contas a receber ligado) só em produção; cancelado junto com o CT-e; falha não
  desfaz a autorização e pode ser repetida pela tela.
- [x] Proteções de transmissão iguais às do MDF-e, agora num módulo comum (`src/domain/transport/claims.ts`), mais:
  539 resolvido pela chave devolvida, `cteProc` com o XML que casa com o protocolo, consulta/descarte esperam o envio
  em andamento (aplicado também ao MDF-e), numeração por CNPJ + série.
- [x] Permissões `cte.issue`, `cte.cancel`, `cte.configure`; auditoria `cte.*` sem XML. Telas `/transporte/cte`
  (lista e configuração, novo, detalhe, DACTE); menu “CT-e (frete)”. Fontes e decisões: `docs/fiscal/cte.md`;
  esquemas em `tests/fixtures/cte`.
- [x] Revisão independente: 9 achados, todos tratados (o mais grave: em homologação o nome de remetente e
  destinatário precisa ser a literal oficial — sem isso, todo CT-e seria rejeitado no teste real; também 539 em
  laço, chaves de NF-e com espaços descartadas em silêncio, MDF-e encerrado não bloqueava o cancelamento, peso no
  formato brasileiro, indicador de IE do cadastro, título em homologação, vencimento vencido).
- [x] Testes: `tests/cte.test.ts` (24), XML validado com `xmllint` nos XSD oficiais 4.00. Bateria: 2.018 testes no modo
  imediato; Postgres 2.011 + 7 pulos previstos; `deferred` só com as 3 falhas antigas de `tests/postgres-store.test.ts`;
  tsc, lint (6 avisos, os de antes) e build limpos. Observação: `tests/ajustes-telas.test.ts` (“segredo cifrado…
  recusa texto adulterado”) falhou uma vez no Postgres e passou nas 3 repetições — teste antigo intermitente (troca o
  fim do texto por “AA”; se já terminar em “AA”, nada muda), sem relação com esta fase.
- Ficou para depois: MDF-e de transportadora a partir de CT-e (fase 6, com o CIOT); expedidor/recebedor, redespacho,
  CT-e complementar/anulação/substituto, carta de correção, partilha do ICMS (`ICMSUFFim`), outros modais.
- [ ] Homologação real (`docs/validacao.md` §6; `docs/pendencias-externas.md` item 25).

**Seguiu na fase 6 (abaixo):** CIOT (ANTT direto, DCS v1.2; interface de IPEF; Simulação; lotação,
fracionado, TAC agregado) como ADD_ON “Geração de CIOT” que requer 04.05, e o MDF-e de transportadora (tpEmit 1) a
partir dos CT-e, com CIOT, contratante, pagamento do frete, produto predominante e seguro; bloquear MDF-e sem CIOT
quando obrigatório (regra 684). Mesmo desenho: `src/domain/transport/`, fontes oficiais em `docs/fiscal/`.

### Fase 6 — CIOT e MDF-e do transporte contratado (15/12)

- [x] Unidade 04.27 “Geração de CIOT”, chave `fiscal.ciot`, requer 04.05. Catálogo `2.5.0-proposta`: EXT, função
  opcional, retail, **não vendável**.
- [x] CIOT pelo DCS PEF v1.2 da ANTT: carga lotação, fracionada e TAC-agregado; consulta do transportador, declaração,
  consulta, cancelamento (24 h após o início, bloqueado se um MDF-e vivo usar o CIOT), retificação e encerramento;
  contingência. Provedores: Simulação (padrão, código `9999…`), ANTT direto **só homologação**
  (`CIOT_PRODUCTION_RELEASED = false`; endereços em `src/domain/transport/data/ciot-endpoints.json` com fonte e data)
  e o contrato para IPEF (recusado até o titular escolher uma). Cada CIOT guarda seu modo e ambiente.
- [x] MDF-e com CIOT (aditivo): carga própria com veículo de terceiro (`tpTransp`, proprietário, `infANTT` com CIOT,
  contratante e pagamento, `prodPred`) e MDF-e de transportadora (`tpEmit 1`) a partir de CT-e autorizados, com CIOT
  obrigatório (regra 684 da NT 2026.001), RNTRC e seguro completo; regras do MOC (F14–F20, F54–F66, F91, F101,
  F108). O aviso da ANTT ao transportador entra nas informações complementares. Sem CIOT, o MDF-e de antes não muda.
- [x] Permissões `ciot.issue`, `ciot.cancel`, `ciot.configure`; auditoria `ciot.*` sem Pix, conta nem CPF aberto.
  Telas `/transporte/ciot` (lista e configuração, novo, detalhe com declarar/consultar/retificar/encerrar/cancelar);
  menu “CIOT (ANTT)”; no novo MDF-e, escolha do CIOT e dos CT-e. Fontes e decisões: `docs/fiscal/ciot.md`.
- [x] Revisão independente: 11 achados, todos tratados. Os mais graves: uma consulta recusada por outro motivo (ou
  erro 5xx com JSON) marcava como “recusada” uma operação que podia estar declarada — agora fica “sem resposta”;
  descarte durante a consulta do transportador; datas do TAC-agregado em UTC (agora Brasília); hora da contingência
  no fuso do servidor; eventos com uma trava só e gravados antes de soltá-la; TAC-agregado no MDF-e sem tipo de carga;
  chave Pix cortada em 60 caracteres; CIOT e CT-e no MDF-e sem conferir o módulo na ação; CIOT encerrado no MDF-e.
- [x] Testes: `tests/ciot.test.ts` (24) e `tests/mdfe-ciot.test.ts` (8, XML validado nos XSD oficiais, inclusive o
  modal). Bateria: 2.050 testes no modo imediato; Postgres 2.043 + 7 pulos previstos; `deferred` só com as 3 falhas
  antigas de `tests/postgres-store.test.ts`; tsc, lint (6 avisos, os de antes), catálogo e build limpos.
- Ficou para depois: IPEF (depende da escolha), cartão pré-pago, parcelas pela tela, vale-pedágio, MDF-e `tpEmit 3`.
- [ ] Homologação real (`docs/validacao.md` §6; `docs/pendencias-externas.md` item 26).

**Seguiu na fase 7 (abaixo):** homologação real e liberação no catálogo. Depende do titular
(`docs/pendencias-externas.md` itens 22 a 26): empresa piloto com IE e RNTRC, certificado A1 (no cofre fiscal e
cadastrado na ANTT), veículo, motorista e seguro reais, host/contexto e gerador do código da operação da ANTT,
escolha de uma IPEF, aparelhos para a Consulta de preços e o PDV sem internet. Seguir os roteiros de
`docs/validacao.md` §6, registrar os resultados lá e só então marcar as unidades como OP/vendáveis no catálogo
(nunca antes do teste real) e subir a versão do catálogo.

### Fase 7 — Teste real e liberação no catálogo (iniciada em 15/12)

- [x] Preparação: tela **Administração → Teste real (o que falta)** (`/administracao/teste-real`, permissão própria
  `homologacao.view`, só leitura, por filial) — confere cadastro, certificado, módulo, configurações e cadastros de
  46.11, 07.18, 04.05, 04.04 e 04.27 e lista o que depende de fora; teste garante que nenhuma delas está OP/vendável.
  Guia do titular com modelo de e-mail para a ANTT: `docs/teste-real-guia.md`. Catálogo `2.6.0-proposta` (só a tela
  nova; nenhuma unidade liberada).
- [x] Conferido daqui (15/12): o host de homologação da ANTT publicado no DCS responde (`appservices-hml.antt.gov.br`,
  HTTP 405 a um GET — o serviço espera POST). Os endereços da SEFAZ não respondem a partir do ambiente de
  desenvolvimento: o teste real roda no sistema publicado, com o certificado do titular.
- [x] **Modo piloto** (16/12, decisão do titular): achado no primeiro passo do teste — a unidade não vendável não pode
  ser ligada em nenhuma empresa (regra do titular), e o teste real precisa dela ligada; a própria NF-e (04.01) ainda
  é EXT, então o fiscal inteiro ficava “Não contratado” na empresa piloto. Solução, sem mexer no Interos nem no
  catálogo: **Administração → Modo piloto (plataforma)** (`/administracao/piloto`, permissão `homologacao.pilot`, só
  o administrador da plataforma — fora dos perfis das empresas clientes). Liga numa empresa, com motivo e auditoria,
  só unidades ainda não vendáveis (dependência em teste entra junto; vendável fora do contrato recusa); recusa com
  fiscal em produção e recusa ir para produção durante o piloto; a licença do Interos não desliga a unidade piloto
  (nem com item `inactive`); encerrar desliga o que continua em teste, com os dependentes, tira a área do contrato
  amplo que só o piloto abria e o direito preservado que ele criou (a licença seguinte não religa). Tabela
  `homologation_pilots`; `src/domain/release/pilot.ts`; testes em `tests/pilot.test.ts`. Catálogo `2.7.0-proposta`
  (nenhuma unidade liberada). Revisão independente (7 achados, todos corrigidos com teste): só o que o piloto LIGA é
  dele (unidade que a empresa já tinha fica fora e não é desligada no fim); ligar e encerrar usam a trava da licença
  do Interos; encerrar recusa enquanto uma unidade vendável do contrato depender do piloto (o Interos tira antes);
  registro do piloto só pela plataforma (fora do armazenamento da empresa e da cópia de segurança); a produção é
  conferida de novo depois de gravar, dos dois lados; contrato amplo recalculado da licença no fim.
  Também corrigido: o CT-e conta o prazo do vencimento a partir do dia do rascunho pelo mesmo relógio da emissão
  (`draftDay`; o teste falhava a partir de 16/12 só pela data do servidor).
- [ ] Teste real de cada entrega (roteiros em `docs/validacao.md` §6) — **aguardando o titular**
  (`docs/pendencias-externas.md` itens 22 a 26).
- [ ] Liberação no catálogo (OP e vendável) — só depois de cada teste aprovado e registrado.

**Para continuar (próxima sessão):** a empresa piloto do titular é a Quantso (varejo). Primeiro o titular entra com a
conta de **administrador da plataforma**, escolhe a Quantso no topo e liga o modo piloto (NF-e e as unidades novas).
No ERP, o fiscal aparecia “Não contratado” embora o Interos mostrasse SPED, Livros e Sintegra ligados: conferir na
tela Módulos contratados a versão da licença recebida e o histórico (pode ser retrato recusado ou não recebido).
Depois, quando o titular avisar o que ficou pronto, conferir a tela “Teste real” na
filial piloto, seguir o roteiro da entrega em `docs/validacao.md` §6 no sistema publicado (homologação), registrar o
resultado na tabela, corrigir o que falhar (sem mudar o que existe) e, com o teste aprovado, marcar a unidade como OP
e vendável em `scripts/modules/build-catalog-v2.ts`/`docs/MODULE_CATALOG`, subir a versão do catálogo e liberar a
produção do provedor (`*_PRODUCTION_RELEASED`) só para o que foi homologado.

**Andamento do teste real (16/12):** o titular entrou como administrador da plataforma (Hércules), ligou o modo piloto
na Quantso (NF-e, CT-e, MDF-e, CIOT, PDV sem internet e Consulta de preços) e salvou os dados fiscais do emitente
(cadastro validado). O SPED/Sintegra/Livro de entradas já aparecem liberados (a licença do Interos chegou). Próximo
passo do titular: aba Certificado digital (A1 no cofre fiscal), depois Conexão e ambiente em homologação. Lembrar o
titular de trocar a senha da conta Hércules (foi copiada da conta grupoquantso para ele conseguir entrar). Observação de
uso: no iPad, o botão colado na borda de baixo da tela não recebeu o toque; rolando a página funcionou.

## Menu lateral recolhível (pedido de 16/12/2026)

Pedido do titular: recolher o menu para a esquerda e abrir/fechar cada tópico, inclusive o da tela aberta.
- Botão **Recolher menu** no pé do menu (computador): o menu fica estreito, só com os ícones (o nome aparece ao parar
  o mouse); **Abrir o menu** volta ao normal. A área da página acompanha (`lg:pl-16`/`lg:pl-64`).
- Cada tópico (Gestão, Vendas e caixa, Fiscal…) abre e fecha pelo título; fechar vale mesmo quando a tela atual está
  dentro dele (um ponto laranja mostra onde ela está). **Fechar todos / Abrir todos** no alto do menu.
- A escolha fica guardada no navegador de cada pessoa (`localStorage`, chave `ic.sidebar.v1`); nenhum dado vai ao
  servidor. O servidor sempre desenha o menu aberto (sem diferença de hidratação); a preferência é aplicada ao montar.
- No celular, a gaveta do menu também tem os tópicos recolhíveis (o modo só-ícones é do computador).
- Impressão: a classe `app-content` zera o recuo do menu em qualquer modo (as regras antigas por `lg:pl-64` continuam).
- Código: `src/components/shell/sidebar-state.ts` (regras puras), `sidebar.tsx`, `app-shell.tsx`; testes em
  `tests/sidebar-state.test.ts`. Nada existente mudou de comportamento com o menu no padrão.
- "Cada item de cada tópico": os itens são telas (não têm subitens), então o que abre e fecha são os tópicos. Se o
  titular quiser subníveis, é uma mudança no `nav.ts` (agrupar itens) — perguntar antes.
- 16/12 (segundo ajuste): no **primeiro acesso** (nada guardado no navegador) o menu entra largo e com **todos os
  tópicos fechados**, como pediu o titular; o servidor já desenha assim. Depois vale o que a pessoa abrir ou fechar
  (`firstAccessPrefs`/`resolveSidebarPrefs` em `sidebar-state.ts`; testes novos no mesmo arquivo de teste).

## Varredura geral e correção do IPI (17/12/2026)

Varredura pedida pelo titular: robô abriu 283 telas (loja, escritório contábil e rede de certificação) sem nenhum erro;
2.075 testes verdes (fora as 3 falhas antigas do modo adiado); 1 erro em produção na semana (foto no cadastro de
produto, 11/12, "Arquivos no banco exigem o armazenamento Postgres" — investigar). Catálogo: 322 prontas, 219 parciais.

- **IPI (02.07)**: CST/alíquota/cEnq do grupo tributário agora vão para a NF-e do regime normal (regra §57),
  `src/domain/fiscal/ipi.ts`, testes em `tests/fiscal-ipi.test.ts`. Status no catálogo: EXT (falta teste real). Catálogo 2.7.1-proposta.
- Próximo pedido do titular: completar os itens que faltam em PDV (07), Estoque (10), Financeiro (18), Compras (05),
  Trocas (08) e Notas de entrada (03) — um PR por área, com triagem (o que depende de terceiros fica como EXT).

### Área PDV (07) — 17/12/2026

- **07.20 consulta rápida de preço (OP)**: tecla **F3** (ou botão "Consultar preço" no topo do PDV) abre um quadro
  que lê o código ou a descrição e mostra preço da tabela do atendimento, atacado e disponível — o item NÃO entra na
  venda. Usa a mesma busca do PDV (`/api/pdv/products`), mesma permissão. `src/app/(app)/pdv/price-check-dialog.tsx`.
- **07.19 fechamento consolidado (OP)**: tela `/caixa/consolidado` (menu Vendas e caixa) junta todos os caixas fechados
  do período por filial e forma de pagamento (esperado, informado e a diferença gravada no fechamento de cada caixa —
  na conferência cega vale a da apuração). Caixas abertos ficam fora das somas e bloqueiam o registro. "Registrar
  fechamento consolidado" grava um retrato (`cash_day_closings`) com auditoria (`day_closing.create`); revogar exige
  motivo (`day_closing.revoke`). Se um caixa for reaberto depois, o registro aparece como "Desatualizado". Permissão
  nova `cash.consolidated` (administrador e gerente nos perfis padrão; empresas já existentes: o administrador concede
  em Usuários e permissões). Regras: `src/domain/cash-consolidated-calc.ts` e `cash-consolidated.ts`; testes em
  `tests/cash-consolidated.test.ts`. Nada do fechamento de cada caixa mudou.
- **07.24 PDV no celular (continua PARC)**: no celular os itens viram cartões (preço, total, +/−, editar e remover
  visíveis; antes a tabela larga escondia isso). Falta o smart POS (depende do SDK da maquininha escolhida).
- Fica para serviço externo: 07.12 TEF e 07.13 Pix. Sugerido adiar: 07.23 autoatendimento.
- Catálogo 2.7.2-proposta.

### Área Financeiro (18) — parte 1 — 17/12/2026

- **18.07 cobranças recorrentes**: `/financeiro/recorrentes` — modelo mensal (a receber ou a pagar, dia 1 a 28,
  vigência); botão "Gerar títulos" do mês. Id do título = modelo + mês: gerar de novo nunca duplica. Encerrar exige motivo.
- **18.32 empréstimos**: `/financeiro/emprestimos` — tabela Price ou SAC (até 120 parcelas); por parcela, um título a
  pagar de amortização e outro de juros, com competência no vencimento (DRE mostra os juros mês a mês). Principal em
  categoria do grupo Investimentos (fora do resultado), obrigatória. Nasce autorizado só para quem tem
  `finance.approve_payable`; senão, pendente. Entrada do valor na conta escolhida.
- **18.30 orçamento**: `/financeiro/orcamento` — 12 valores por categoria e ano × realizado (competência, base do DRE).
- **18.36 tesouraria**: `/financeiro/tesouraria` — saldo por conta e posição projetada (7/30/60/90 dias).
- **18.28 rateio** e **18.38 resultado por unidade de negócio**: `/financeiro/rateio/[id]` (link no título, campo
  Centro de custo) e `/financeiro/resultado-centros` (centro de custo = unidade de negócio; sem CMV, que fica no DRE).
- Permissões novas: `finance.recurring`, `finance.loans`, `finance.budget`, `finance.treasury`, `finance.allocation`
  (perfil Financeiro e perfis com fechamento de período; também em `ACTIONS_ADDED_TO_TEMPLATES`, para perfis já
  gravados). Tabelas novas: `recurring_titles`, `loans`, `finance_budgets`; campo novo `titles.allocations`; item da
  competência ganhou `titleId` (só leitura).
- Código: `src/domain/finance-plus-calc.ts` (regras puras) e `finance-plus.ts`; testes em `tests/finance-plus.test.ts`.
- **Catálogo**: status (devStatus/vendável) e versão NÃO mudaram nesta entrega, por decisão do titular — entram na
  reorganização do catálogo (próxima etapa). Só as listas técnicas de rotas e permissões do catálogo foram regeneradas
  (exigido pelos testes de consistência).
- Achado para a próxima etapa: `cash.consolidated` (PDV), `stock.analysis` e `stock.locations` (Estoque) não estão em
  `ACTIONS_ADDED_TO_TEMPLATES` — perfis antigos não recebem essas permissões sozinhos.
- Falta (parte 2): 18.09, 18.22, 18.26, 18.27, 18.33, 18.34, 18.35.

### Área Estoque (10) — parte 1 — 17/12/2026

- **10.18 giro (OP)** e **10.30 disponibilidade futura (OP)**: tela `/estoque/giro` (menu Produtos e estoque). Giro =
  custo das vendas (menos cancelamentos e devoluções) ÷ estoque médio a custo, com o saldo reconstruído dia a dia
  pelos movimentos; giro ao ano, dias de estoque, itens parados. Disponível futuro = disponível + pedidos de compra
  confirmados a receber, com próxima chegada e a data em que o item acaba (da reposição).
- **10.26 rastreio de lote (OP)**: `/estoque/rastreio-lote` — fornecedor de origem, vendas por cliente, devoluções e
  saldo atual do lote. Cada consulta é auditada (`lot.trace`), pois lista clientes.
- **10.25 contagem cíclica (OP)**: `/estoque/contagem-ciclica` — dias entre contagens por classe ABC (padrão 30/60/90,
  regra auditada) e botão que abre o inventário existente só com os itens vencidos (escopo novo "skus" no inventário;
  os escopos antigos não mudaram).
- **10.19 endereçamento (OP)**: `/estoque/enderecos` — endereço rua-módulo-nível-posição por item e depósito
  (validado e auditado, `location.set`); o inventário "por localização" já usa esse campo.
- Permissões novas: `stock.analysis` e `stock.locations` (administrador, gerente e estoquista nos perfis padrão).
- Código: `src/domain/stock-analysis-calc.ts` (regras puras) e `stock-analysis.ts`; testes em `tests/stock-analysis.test.ts`.
- **10.24 quarentena (OP)**: tipo de depósito novo "Quarentena / bloqueado" (kind `blocked`) no cadastro da filial;
  recebe mercadoria, mas não entra no disponível para venda nem pode ser o depósito padrão.
- **10.29 FIFO (OP)**: em `/estoque/rastreio-lote`, cartão "Saída automática dos lotes": FEFO (padrão, como antes) ou
  FIFO (sai o lote que chegou primeiro). Ajuste `stock.lotPolicy`, auditado (`lot.policy`). Só muda saídas sem lote
  escolhido; lote informado na mão continua valendo.
- Falta: 10.12 número de série, 10.22 estoque de terceiros, 10.23 consignado (maiores; ficam para depois).
- Catálogo 2.7.4-proposta.

## Etapa 4 — correções que afetam as empresas reais (17/12/2026)

- Testes de banco no modo `deferred`: a causa era a referência da comparação com o Postgres virar a simulação do
  Appwrite (desligado). Agora o modo vale só para o armazenamento global; os 3 testes passam sem mudança neles.
- Permissões novas chegam aos perfis já gravados só por equivalência (§61): consolidado do caixa ← reabrir caixa;
  análises e endereço de estoque ← ajustar estoque; as 5 do Financeiro ← autorizar contas a pagar. Perfil de caixa não
  passa a ver empréstimos.
- Empréstimo: grupo "Financiamento" (fora do resultado); valor recebido e amortização como financiamento, juros como
  despesa financeira; cartão "Por atividade" no fluxo de caixa. Empréstimos antigos (Investimentos) aparecem como
  financiamento, sem alterar dado.
- Tesouraria: vencidos a pagar entram na posição de hoje; vencidos a receber à parte.
- Testes: `tests/etapa4-correcoes.test.ts`. Catálogo: sem mudança (versão e conteúdo iguais).

## Etapa 5 — catálogo 2.8.0-proposta (17/12/2026)

- **11.01 Catálogo público** vira unidade própria, vendável e de varejo (chave v1 nova `ecommerce.catalogo`), exige o
  01.04 (opcional 10.01), entra na área `comercio_digital` (menu do ERP e `translations.provisioningModules`).
- Vitrine **só catálogo** (11.01 sem a 12.01): sem carrinho nem checkout (as rotas respondem "não encontrado" e as
  ações recusam com `catalog_only`); botão **Pedir pelo WhatsApp** (11.12, OP) com produto, variação, código,
  quantidade, preço e link; **Compartilhar** (11.07, OP) no produto e na Central (WhatsApp, compartilhamento do
  aparelho, copiar link). Publicar exige WhatsApp, mas não recebimentos, entrega nem NF-e.
- **12.01 exige 11.01** no catálogo v2. No ERP a Loja **inclui** o Catálogo (`impliedBy`): quem já tem a 12.01 continua
  com a vitrine no modo loja, sem registro novo, sem ação manual e sem recusa de retrato que traga só a 12.01.
- Telas da vitrine (Central, modelos, editor, catálogo, ver loja, `/loja`) ganharam o segundo dono; pedidos,
  pagamentos, frete, expedição e monitor continuam só da Loja. Nenhuma tela perdeu dono.
- Reorganização aprovada na etapa 4: 12.14 → 12.01; 20.01, 20.02, 20.10, 20.18 e 21.22 → 20.03; 14 itens fora de
  unidade (`docs/MODULE_CATALOG/sem-unidade.tsv`, com as chaves v1 mantidas só como rastreabilidade); 18.36 → OP;
  rotas e permissões do 18.03 e 18.18 oficiais.
- Catálogo: 72 → 73 unidades, 62 → 63 vendáveis; 0 itens novos, 33 alterados, 0 removidos.
- Pendente (fora desta etapa): o perfil precisa da área Vendas para abrir as telas do comércio digital; empresa com
  contrato só de comércio digital depende do administrador até essa regra mudar.
- Testes: `tests/etapa5-catalogo.test.ts`.

## Etapa 7, grupo 1 — produtos e recebimento, catálogo 2.8.1-proposta (17/12/2026)

- **09.21/46.08 Embalagem com código de barras** (09.07 vira alias do 46.08: é o mesmo recurso, "vender fracionado o
  que se compra fechado"): a conversão do produto "1 CX = N UN" ganha um código de barras opcional. Com ele, o PDV, o
  PDV sem internet (pacote do caixa) e a consulta de preços leem a caixa e lançam N unidades; estoque, preço e nota
  continuam na unidade do produto. Código único na empresa (8 a 14 dígitos), só para produto sem variação.
- **15.13 Unidade da nota na entrada**: quando a unidade da nota (uCom) é diferente da do produto, a conferência
  mostra o aviso. A conversão só é aplicada sozinha quando a empresa marca "usar na entrada de nota" na conversão (ou
  quando a nota traz o código da embalagem); sem isso a quantidade fica como antes e o aviso traz o fator sugerido.
  Vale também na associação manual do item.
- **03.15 Conferência fiscal da nota**: NCM, CEST e origem da nota comparados ao cadastro, item a item, na conferência.
  Quem pode editar produto copia NCM/CEST da nota para o produto (auditado com antes/depois).
- **09.19/09.20/09.23 Ficha complementar** (painel próprio no produto): características livres, altura × largura ×
  comprimento em mm e ciclo de vida. "Saindo de linha" e "Fora de linha" saem da sugestão de compra; o frete da loja
  usa as medidas do produto quando o anúncio não tem.
- **41.02 Mapa de endereços** (`/estoque/enderecos/mapa`): rua → módulo → nível → posição com produtos e saldos;
  marca posição com mais de um produto. Só leitura, mesma permissão dos endereços.
- Nada muda para quem não configurar: campos novos só acrescentados (`unit_conversions.barcode/onReceipt`,
  `products.characteristics/heightMm/widthMm/lengthMm/lifecycle`).
- Catálogo: 2.8.0 → 2.8.1-proposta; 0 novos, 9 alterados (03.15, 09.07, 09.19, 09.20, 09.21, 09.23, 15.13, 41.02,
  46.08), 0 removidos; 73 unidades, vendáveis sem mudança.
- Testes: `tests/etapa7-grupo1.test.ts`.

## Etapa 7, grupo 2 — PDV, catálogo 2.8.2-proposta (17/12/2026)

Tudo atrás de um recurso novo **desligado** em Administração › Parâmetros › Recursos (ou de uma opção do terminal):
as lojas que já usam o PDV continuam exatamente como antes até alguém ligar.

- **47.05 Venda por grade** (recurso "Venda por grade"): no PDV, produto com variações ganha o botão **Grade**
  (linha = 1ª característica, coluna = as demais, ex.: cor × tamanho); digita as quantidades e lança tudo de uma vez.
  Célula sem preço ou sem saldo (quando o terminal não vende sem saldo) fica bloqueada.
- **14.04 Balcão** (recurso "Balcão", permissão `pdv.counter`): `/pdv/balcao` registra pré-venda **sem caixa aberto**
  (busca por código ou nome, quantidade, cliente e observação). A pré-venda entra em **vendas em espera** da filial e o
  caixa recebe pelo PDV normal. Auditoria `cart.counter`.
- **06.23 Políticas comerciais** (recurso "Políticas comerciais", permissão `sales.policies`): `/vendas/politicas`
  cadastra desconto manual máximo, formas de pagamento aceitas e pedido mínimo; o cliente recebe a política no cartão
  "Política comercial" da ficha. Ao finalizar a venda, o sistema confere; quem tem "desconto acima do limite" (ou a
  autorização do gerente) passa do desconto, mas forma de pagamento e mínimo valem sempre. Promoções automáticas não
  contam como desconto manual. Auditoria `policy.create/update` e `customer.policy_set/policy_revoke`.
- **13.07 Confirmação de pedido** (recurso "Confirmação de pedido"): no pedido on-line, botão **Confirmar pelo
  WhatsApp** com itens, total, pagamento, entrega e link de acompanhamento (wa.me, sem API paga). Registra na linha do
  tempo do pedido e na auditoria (`order.confirm_whatsapp`, só os 4 últimos dígitos do telefone).
- **13.09 Envio da nota** (recurso "Envio de documentos fiscais"): na conclusão da venda com nota autorizada, **Enviar
  nota (link)** abre o WhatsApp com um link `/nota/<token>` que mostra o DANFCE/DANFE e baixa o XML por 30 dias. O
  e-mail do comprovante também leva o link. O banco guarda só o hash do token; a loja vê os links, quantas vezes foram
  abertos e pode **revogar**. Auditoria de criar, abrir, baixar XML e revogar, sem token e sem XML. Desligar o
  recurso derruba todos os links.
- **23.16 Monitoramento de equipamentos**: `/administracao/terminais/monitor` (botão "Monitoramento" em Terminais):
  situação de cada caixa (aberto há quanto tempo, última venda, teste do conector, vendas sem internet pendentes) e de
  cada aparelho de consulta de preços (último contato). Só leitura.
- **23.01 Impressora térmica** (EXT): opção do terminal "Imprimir o recibo direto na impressora térmica pelo
  conector". Ligada, o recibo vai em texto (48 colunas em 80 mm, 32 em 58 mm) para `POST /print` do conector, com
  `jobId` fixo por venda (não imprime duas vezes); se o conector não responder, o navegador assume. Desligada (padrão),
  nada muda. Depende do teste com a impressora real.
- **07.24 PDV móvel**: não feito nesta etapa — o que falta é a integração com a maquininha inteligente (smart POS), que
  exige escolher o fornecedor e usar o kit dele. O PDV já funciona no celular (PWA) e sem internet.
- Banco (só acréscimos): `carts.origin`, `customers.policyId`, `terminals.connectorPrint`, tabelas
  `commercial_policies` e `fiscal_doc_links`.
- Catálogo: 2.8.1 → 2.8.2-proposta; 0 novos, 8 alterados (06.23, 13.07, 13.09, 14.04, 23.16, 47.05 → OP; 23.01 → EXT;
  07.01 ganha as permissões `pdv.counter` e `sales.policies`), 0 removidos; 73 unidades, vendáveis sem mudança.
- Testes: `tests/etapa7-grupo2.test.ts`.

## Conferência de permissões sem equivalência, catálogo 2.8.3-proposta (17/12/2026)

- Pedido do titular (segurança): entre 11h33 e 14h48 de 17/12 (PR #38 no ar, até o PR #39), a sincronização do
  modelo padrão gravou as 5 permissões do Financeiro parte 1 nos perfis de sistema cujo modelo as tinha (Financeiro,
  Sócio/Administrador e Financeiro do escritório, Administrador e Financeiro do parceiro, Administrador), a cada acesso
  de usuário (`toCtxUser`), na tela de perfis e na rotina `admin.roles`. O PR #39 trocou a regra pela equivalência,
  mas não retirou o que já tinha sido gravado.
- Tela só de leitura `/administracao/conferencia-permissoes` (só o administrador da plataforma, permissão própria
  `platform.permission_audit`, fora de todos os modelos de perfil): empresa, perfil, permissões sem "Autorizar
  contas a pagar", quantos usuários usam o perfil e quando a auditoria registrou a gravação. Nada é alterado.
- Catálogo 2.8.2 → 2.8.3-proposta: só a permissão nova; nenhum item com situação mudada.
- Testes: `tests/conferencia-permissoes.test.ts`.

## Limpeza autorizada do Financeiro parte 1 e catálogo 2.8.4-proposta (18/12/2026)

- Autorização do titular (17/12): rotina `admin.finance_p1_cleanup` (`src/domain/maintenance/finance-p1-cleanup.ts`)
  retira as 5 permissões do Financeiro parte 1 só dos perfis que as receberam pela sincronização automática
  (`role.template_sync`) entre 11h33 e 14h48 de 17/12 e que não têm "Autorizar contas a pagar". Não mexe em perfil
  editado por uma pessoa depois da sincronização nem em permissão dada à mão. Cada retirada vai para a auditoria
  (`role.finance_p1_cleanup`, antes e depois). Roda uma vez por empresa (marca `maintenance.financeP1Cleanup`); rodar
  de novo não retira nada. O registro do servidor recebe só contagens (`[finance_p1_cleanup]`: perfis, usuários e uso
  das 5 funções desde 11h33 por tipo de ação), sem nomes.
- Catálogo 2.8.3 → 2.8.4-proposta: as 4 permissões de plataforma saem da lista servida ao INTEROS; 09.07 fica OP
  como o 46.08 (é alias dele); a rotina entra no módulo de administração da plataforma.
- Testes: `tests/limpeza-financeiro.test.ts`.

## Etapa 7, grupo 3 — clientes, fornecedores e contas a receber, catálogo 2.8.5-proposta (18/12/2026)

Tudo atrás de recurso desligado (Administração › Parâmetros › Recursos); sem ligar, nada muda. Cada ação nova tem
permissão própria (fora da sincronização automática de perfis já gravados) e auditoria.

- 01.17 Contatos: Clientes › Contatos (`feature.cadastroContatos`, permissão `contacts.manage`). Lista única de contatos
  de clientes e fornecedores, gravando na mesma lista do cadastro; "contato de cobrança".
- 01.18 Endereços: botão "Buscar" no CEP do cadastro de cliente e fornecedor (`feature.buscaCep`; consulta ViaCEP
  pelo navegador, só o CEP é enviado).
- 06.22 Carteira: Clientes › Carteira (`feature.carteiraClientes`, permissão `customers.wallet`). Resumo por vendedor
  e transferência com motivo.
- 24.22 Consentimentos: card na ficha do cliente (`feature.consentimentos`, permissão `customers.consent`). Aceite ou
  recusa por finalidade e canal, origem e histórico (tabela `customer_consents`).
- 01.10 Transportadoras: Fornecedores › Transportadoras (`feature.cadastroTransportadoras`, permissão
  `carriers.manage`). RNTRC e veículos (`suppliers.carrierVehicles`).
- 19.15 Alteração de vencimento: no título a receber, "Prorrogar vencimento" (`feature.alteracaoVencimento`,
  permissão `finance.due_change`). Muda todas as parcelas em aberto, com motivo, histórico e aviso por e-mail só com
  consentimento.
- 38.01 Régua de cobrança: Financeiro › Contas a receber › Régua (`feature.reguaCobranca`, permissão
  `finance.collection_rule`, rotina `finance.collection_rule`).
  - Canais sem custo: e-mail (só com consentimento) e aviso na tela.
  - WhatsApp só com o 18.41, como lista para envio manual; o envio automático fica EXT (provedor).
  - Nada sai sem ligar o recurso e a régua.
- Testes: `tests/etapa7-grupo3.test.ts`.

## Empresa da plataforma e contagem de empresas (18/12/2026)

- Autorização do titular: rotina única `admin.platform_setup` (`src/domain/maintenance/platform-setup.ts`). Cria a
  empresa nova "Intercert (plataforma)" (sem CNPJ, sem dados de cliente), marcada como empresa da plataforma, só se
  ainda não existir uma. Nenhuma empresa existente é marcada ou alterada; nenhum usuário recebe vínculo (só o
  administrador da plataforma a enxerga).
- Escreve no registro do servidor uma linha só com números (`[platform_setup]`):
  - empresas cadastradas;
  - empresas com acesso nos últimos 30 dias;
  - empresas que a limpeza do Financeiro processou;
  - número de administradores da plataforma;
  - e-mail do primeiro deles mascarado.
- Roda uma vez no sistema inteiro (tabela `maintenance_markers`, só da plataforma).
- O catálogo servido (2.8.5) não muda.
- Testes: `tests/empresa-plataforma.test.ts`.

## Etapa 7, grupo 4 — Fiscal (18/12/2026, catálogo 2.8.6-proposta)

- 04.15 NF-e complementar e 04.16 NF-e de ajuste: botões na NF-e autorizada (`feature.notasDerivadas`, permissão
  `fiscal.derived_nfe`). Criam um rascunho com a chave referenciada e abrem o assistente de hoje.
- 04.08 Remessas: Fiscal › Remessas (`feature.controleRemessas`, permissão `fiscal.shipments`). Atalhos para o
  assistente com a natureza da remessa e controle do retorno (tabela `shipment_returns`).
- 03.03 Notas recebidas e 03.04 Manifestação, dentro do 05.06: Compras › Notas recebidas (`feature.consultaDfe`,
  permissões `fiscal.dfe` e `fiscal.dfe_manifest`, tabela `dfe_documents`).
- 04.13 Contingência, dentro do 04.02: monitor na tela de NFC-e (`feature.monitorContingencia`, permissão
  `fiscal.contingency_monitor`). Não há contingência de NF-e (EPEC).
- 04.06 e 04.07 já prontas. Todos os itens do grupo ficam EXT até o teste final com certificado e provedor.
- Testes: `tests/etapa7-grupo4.test.ts`.
- Testes complementares (pedido do titular, PR próprio): `tests/etapa7-grupo4-regras.test.ts`, uma regra principal
  por item (04.15, 04.16, 04.08, 03.03, 03.04, 04.06, 04.07, 04.13), com emissão pelo provedor de simulação. Reforço
  no servidor: rascunho de complementar/ajuste nunca aceita efeitos de estoque/financeiro.

## Etapa 7, grupo 5 — Composição (18/12/2026, catálogo 2.8.7-proposta)

- Tela nova: Produto › Componentes › Composição avançada (`/produtos/[id]/composicao`).
- 09.09 Combos na nota em componentes (EXT até a emissão real), 15.03 ficha técnica, 15.04 multinível, 15.16
  simulação de custos e 15.19 composição por variação (OP). Tudo dentro de `produtos.kits`.
- Recursos novos, todos desligados: `combos`, `fichaTecnica`, `composicaoMultinivel`, `simulacaoCustos`,
  `composicaoVariavel`. Permissões novas fora da sincronização por tipo de perfil.
- Regras: regras-assumidas §68. Testes: `tests/etapa7-grupo5.test.ts` (8).

## Etapa 7, grupo 6 — Pix (18/12/2026, catálogo 2.8.8-proposta)

- 36.04 Pix integrado passa a incluir 07.13, 18.06, 18.12 e 19.10. Todos EXT até o teste final; 36.04 ainda não é
  unidade.
- Telas: Financeiro › Pix (credencial, endereço de aviso e conciliação) e painel Pix na parcela do título a receber;
  no PDV, pedido de autorização do gerente para Pix manual.
- Rota nova: `/api/pix/notificacao/[key]`. Tabelas novas: `pix_endpoints`, `pix_charges`, `pix_events`.
- Recursos novos, todos desligados: `pixIntegrado`, `cobrancaPix`, `conciliacaoPix`. Permissões novas:
  `pix.configure`, `pix.manual_confirm`, `pix.charge`, `pix.reconcile`.
- Regras: regras-assumidas §69. Testes: `tests/etapa7-grupo6.test.ts` (7).

## Etapa 7, grupo 7 — App do gestor no celular (18/12/2026, catálogo 2.8.9-proposta)

- 37.05 sai de PARC para EXT (fica EXT até o teste final num celular real; ainda não é unidade).
- Telas: `/celular` (painel do dia), `/celular/aprovacoes`, `/celular/avisos`, `/celular/aparelho` e
  Administração › Celulares (`/administracao/celulares`). Avisos pelo service worker (`public/sw.js`).
- Tabela nova: `mobile_devices`. Tarefa durável nova: `mobile.push`. Chave dos avisos no cofre (`fiscal_secrets`,
  tipo `push_vapid`), gerada pelo sistema.
- Recursos novos, desligados: `appGestor`, `avisosCelular`. Permissões novas, fora da sincronização por tipo de
  perfil: `mobile.use`, `mobile.devices`.
- Regras: regras-assumidas §70. Testes: `tests/etapa7-grupo7.test.ts` (7), inclusive o exemplo oficial da RFC 8291.

## Pix de venda sem internet e empresa da plataforma (18/12/2026, catálogo 2.8.10-proposta)

- 18.12 (dentro do 36.04, EXT): Pix de venda feita sem internet que não casa com um recebimento em 24 h avisa o
  gerente no Painel do gestor, nas notificações e no celular, sem dado de cliente. Financeiro › Pix ganha a lista
  “Pix de venda feita sem internet” com “Marcar como conferido”.
- Tabela nova: `pix_offline_checks`. Tarefa durável nova: `pix.offline_check`; conferência diária nova:
  `pix.offline_recheck`. Tipo de notificação novo: `pix_offline`. Só com `feature.pixIntegrado` ligado.
- Empresa da plataforma: criação e linha dos números logo depois da publicação, uma vez só
  (`src/lib/server/post-deploy.ts`), com a conferência da empresa nova na mesma linha.
- Regras: regras-assumidas §71. Testes: `tests/pix-sem-internet.test.ts` (6) e
  `tests/empresa-plataforma-publicacao.test.ts` (3).

## Pix de venda sem internet casa também com o Mercado Pago (18/12/2026, catálogo 2.8.11-proposta)

- 18.12 (dentro do 36.04, EXT): o Pix da venda feita sem internet passa a casar também com um Pix aprovado do mesmo
  valor no Mercado Pago da loja, até 2 horas antes ou depois da venda — antes casava só com o extrato conciliado (18.10).
  Um Pix do Mercado Pago casa com uma venda só; Pix do próprio ERP não conta; nada do pagador é gravado.
- Financeiro › Pix: botão “Procurar agora no Mercado Pago” (auditoria `pix.offline_recheck`) e “Recebido no Mercado
  Pago da loja” com o número do pagamento lá. Campo novo `providerPaymentId` em `pix_offline_checks`.
- Regras: regras-assumidas §72. Testes: `tests/pix-sem-internet-mercadopago.test.ts` (4).
- Achado ao montar a lista do teste final: o PDV sem internet só aceita dinheiro e cartão; venda sem internet com Pix
  ainda não acontece. O aviso (§71) e esta conferência ficam prontos, sem uso, até o titular decidir liberar o Pix no PDV
  sem internet (§72, “Hoje”).

## Etapa 8, item 5 — crediário vendido à parte (19/12/2026, catálogo 2.8.12-proposta)

- 18.25 sai do 07.01 e entra no 07.27, agora “Crediário: venda e recebimento de parcelas no PDV” (mesmo código e slug;
  exige 07.01 e 18.02). Sem o 07.27, o crediário não aparece no PDV; parcela já vendida segue recebível no Financeiro.
- Regras: regras-assumidas §73. Testes: `tests/etapa8-crediario.test.ts` (5).

## Etapa 8, item 4 — Pix no PDV sem internet com limite (19/12/2026, catálogo 2.8.13-proposta)

- 07.18 (EXT): o caixa sem internet passa a aceitar “Pix a conferir”, por filial, desligado em todas as empresas. Para
  ligar: valor máximo por venda (sem valor não liga) e Pix integrado ligado. Acima do valor, o caixa não registra.
- Quando a internet volta, a venda entra na conferência de 24 h e no casamento com o Mercado Pago ou o extrato (18.12).
  No fechamento do caixa, “Pix a conferir” sai em linha separada.
- Campos novos (só acrescenta): `pixMaxPerSale` em `pdv_offline_packages`; `toVerify` em `sale_payments`.
- Regras: regras-assumidas §74. Testes: `tests/etapa8-pix-sem-internet.test.ts` (7).

## Etapa 8, item 3 — notas recebidas e manifestação direto na SEFAZ (19/12/2026, catálogo 2.8.14-proposta)

- 03.03 e 03.04 (dentro do 05.06, EXT): consulta pelo serviço nacional de distribuição e manifestação assinada com o
  certificado A1 do cofre da loja, sem provedor. Último NSU por CNPJ (nunca volta ao zero); espera de 1 hora sem
  documento novo; parada de 1 hora no “consumo indevido”, com aviso na tela; busca diária opcional, desligada.
- Tela Compras › Recebimentos › Notas recebidas: “Dar ciência e baixar o XML”, “Baixar o XML”, “Abrir recebimento”,
  aviso de que a ciência é evento fiscal, lista das notas que pedem a manifestação final com o prazo, e configuração
  da filial (caminho, ambiente da consulta, busca diária).
- O caminho pela Focus continua existindo; o padrão passa a ser o direto.
- Tabela nova: `dfe_nsu_state`. Permissão nova: `fiscal.dfe_configure`. Rotina diária nova: `fiscal.dfe_daily`.
- Revisão independente antes de publicar, corrigida: prazo da manifestação final em 90 dias (NT 2020.001 v1.60);
  evento repetido (573) não troca manifestação final diferente; nota já manifestada fora do sistema (655) libera o
  XML sem inventar a ciência; filiais com o mesmo CNPJ têm uma dona das notas; filial inativa fora da busca diária;
  trava contra duas consultas ao mesmo tempo; UF da filial igual à da emissão.
- Regras: regras-assumidas §75. Testes: `tests/etapa8-dfe-sefaz.test.ts` (12).

## Etapa 8, itens 1, 2, 8 e 12 — catálogo, impressão direta e ajustes da revisão (19/12/2026, catálogo 2.8.15-proposta)

- 07.24 definido como PDV no celular ou tablet pelo navegador, com cartão em maquininha avulsa (PARC até o teste);
  07.29 (maquininha integrada), 18.47 (WhatsApp automático) e 23.17 (conector local de impressão) entram como PLAN,
  sem unidade. 38.01 definido como régua por e-mail e aviso na tela. 23.01 descrito como impressão pelo navegador.
- Ajuda com o passo a passo do Chrome com impressão direta (`--kiosk-printing`). Opção nova por terminal, desligada:
  o DANFE da NFC-e sai sozinho quando a nota é autorizada.
- Ajustes da revisão independente do Pix a conferir: o limite não se fura por “Aceitar o valor cobrado”; venda com
  Pix a conferir espera na pendência se o Pix integrado foi desligado.
- Como o 36.04 e o 37.05 entram no catálogo: regras-assumidas §76 (não viram unidade agora; seguem 73 unidades).
- Banco: só o campo novo `terminals.autoPrintDanfce`. Testes: `tests/etapa8-catalogo.test.ts`.

## Etapa 9, item 2.1 — caixa preparado × NFC-e (19/12/2026, catálogo 2.8.16-proposta)

- Ao habilitar a NFC-e numa filial, o preparo dos caixas dela para vender sem internet é revogado; o aparelho descarta
  no próximo contato com o servidor e avisa o operador.
- Venda sem internet que chega de filial que já emite NFC-e vira pendência para o gerente, com o motivo; só conclui
  com a decisão dele (“Concluir e emitir a NFC-e agora”, com motivo) ou é descartada.
- Regras: regras-assumidas §77. Banco: só campos novos. Testes: `tests/etapa9-caixa-nfce.test.ts`.

## Etapa 9, item 2.2 — PDV no celular (19/12/2026, catálogo 2.8.17-proposta)

- A tela de conclusão da venda cabe no celular: itens e pagamentos em lista no celular, tabela da tela média para cima.
  Prova no navegador (venda de verdade no ambiente de demonstração, cartão com NSU): largura da página = largura da tela
  em 390, 360 e 820 px (antes: 501 px numa tela de 390).
- O PDV em celular e tablet lê o código de barras pela câmera, com o mesmo leitor da consulta de preços. Prova no
  navegador, com câmera e leitor simulados: o botão aparece no celular (390) e no tablet (820) com leitor embutido e
  não aparece no iPhone nem no computador; o código lido entra na venda (1, 2, 3 unidades), a câmera fecha e desliga;
  código desconhecido avisa; “Fechar câmera” funciona; nenhum erro no navegador.
- A consulta de preços passou a usar o leitor compartilhado (mesma lógica; a tela de quiosque não foi aberta no
  navegador porque pede aparelho pareado).
- Regras: regras-assumidas §78. Banco: nada. Testes: `tests/etapa9-pdv-celular.test.ts`.

## Etapa 9, item 2.3 — regra por UF e liberação da produção (19/12/2026, catálogo 2.8.18-proposta)

- Produção do SEFAZ direto continua fechada por padrão; passa só com a liberação por filial e por modelo, feita pelo
  administrador da plataforma na tela Administração › Liberação da produção fiscal.
- O sistema confere sozinho: teste de conexão 107 na hora e, na primeira filial de cada UF, nota do modelo autorizada
  em homologação por aquela filial. Na NFC-e, contador e data do OK. Tudo registrado e auditado.
- Santa Catarina: NFC-e recusada com mensagem clara. Primeira nota de produção de cada UF avisa a plataforma.
- Regras: regras-assumidas §79. Banco: tabela nova `fiscal_production_releases` (só acréscimo).
  Testes: `tests/etapa9-liberacao-producao.test.ts`, contra uma SEFAZ falsa com TLS mútuo.

## Etapa 9, item 2.4 — QR Code versão 3 em produção (19/12/2026, catálogo 2.8.19-proposta)

- **O que mudou:** no SEFAZ direto, a NFC-e sai com o QR Code versão 3 (sem CSC) em homologação **e em produção**.
  A versão 2 (com CSC) continua no sistema como opção da filial, só em produção, desmarcada por padrão.
- **Onde:** `src/domain/fiscal/sefaz/qrcode.ts` (`nfceQr`), `src/domain/fiscal/sefaz/provider.ts`, campo novo
  `fiscal_configs.nfceQrV2`, Fiscal › Configurações fiscais › "Conexão e ambiente", Fiscal › NFC-e (não cobra CSC na
  versão 3).
- **Não mudou:** `nfceUrls` e a tabela de endereços; a Focus NFe; o CSC no cofre (um só, o de produção); nenhum
  teste existente.
- **Regras:** `docs/regras-assumidas.md` §80 (inclui até quando a versão 2 é aceita).
- **Testes:** `tests/etapa9-qr-v3.test.ts` (8).
- **Catálogo:** só a nota do 04.02; continuam 73 unidades e 63 vendáveis; 04.02 continua EXT.

## Etapa 9 — catálogo e textos: item 2.5, nota do 04.07 e frase do 38.01 (19/12/2026, catálogo 2.8.20-proposta)

- **Internet reserva:** regra escrita na ajuda, no aviso "Indisponível nesta filial" (PDV › Sem internet), na aba
  onde a loja habilita a NFC-e e nas notas do 07.18 e do 04.02.
- **Item novo 07.30 — Programa de caixa** (PLAN, sem unidade). Notas do 23.17 e do 07.29: o mesmo programa vai
  servir aos três. O programa não foi começado.
- **04.07:** nota com a decisão do titular (aprovada junto com o A1, com a ressalva). Continua EXT até o A1 passar.
- **38.01:** nota limpa. Linha de teste antigo ajustada com autorização do titular: `tests/etapa7-grupo3.test.ts:229`.
- **Regras:** `docs/regras-assumidas.md` §81. **Testes:** `tests/etapa9-catalogo-textos.test.ts`.
- **Catálogo:** nenhuma situação mudou; continuam 73 unidades e 63 vendáveis.

## Etapa 10 — conferência da Focus em produção, só leitura (20/12/2026)

- Pedido do titular antes da trava de produção da Focus: saber se existe empresa ou filial com a Focus em "produção".
- `src/domain/maintenance/focus-production-census.ts`: logo depois da publicação, cada servidor escreve no registro
  UMA linha `[focus_producao]` só com números (configurações, filiais efetivas, notas autorizadas em produção pela Focus).
  Não grava nada no banco (testado: o banco fica idêntico antes e depois).
- Testes: `tests/etapa10-focus-censo.test.ts`. Catálogo não muda.

## Etapa 10 — lista de teste na tela "Teste real" (20/12/2026)

- `src/domain/release/test-list.ts`: a lista inteira e corrigida (blocos A a G, com F6 e as linhas novas da etapa 9,
  sem o A6), na ordem recomendada: C2 antes da NFC-e e A13 a A17 por último. Cada teste diz o que fazer, o que deve
  aparecer e qual item do catálogo ele libera.
- `src/app/(app)/administracao/teste-real/test-list.tsx`: mostra a lista na tela "Teste real", em blocos que abrem e
  fecham. Só texto e leitura: não tem botão, não grava nada e não marca nada como aprovado.
- Testes: `tests/etapa10-lista-teste.test.ts` (ordem, sem A6, códigos existem no catálogo, sem formulário). Catálogo não muda.

## Etapa 10 — trava de produção na Focus NFe (20/12/2026)

- Antes de programar: a conferência só de leitura (linha `[focus_producao]` do servidor) mostrou zero empresa, filial,
  configuração ou nota da Focus em produção.
- A mesma regra de liberação do SEFAZ direto vale para a Focus: NF-e e NFC-e em produção pela Focus só com a liberação
  da filial e do modelo; sem ela, o envio e a inutilização são recusados antes de chamar a Focus, com auditoria.
- A prova vale por filial e modelo, qualquer que seja o provedor (nota de homologação do SEFAZ direto ou da Focus).
  Na Focus, o teste de conexão confere a credencial (a Focus não devolve o 107).
- Homologação, cancelamento, carta de correção e consulta não mudam. NFS-e fora. Textos do SEFAZ direto iguais.
- Campos novos (só acréscimo): `provider` na tabela de liberações e `sentEnvironment` nos documentos fiscais.
  Revisão independente feita; os riscos apontados foram corrigidos. Regras: `docs/regras-assumidas.md` §82.
  Testes: `tests/etapa10-focus-trava.test.ts`. Catálogo não muda.

## Etapa 11 — liberação pela Focus testa a chave de produção (20/12/2026)

- Ao liberar produção pela Focus, o sistema testa a chave de homologação e a de produção da filial (só a conferência,
  nenhuma nota é emitida). Faltou ou foi recusada a de produção: não libera e a tela diz o motivo.
- Campo novo e opcional "variável da chave de produção" na configuração fiscal (vazio = como antes).
- O resultado dos testes fica gravado na liberação (`focusKeyTests`, sem a chave) e na auditoria.
- Só acréscimo no banco (2 campos). Regras: `docs/regras-assumidas.md` §83.
  Testes: `tests/etapa11-focus-chave-producao.test.ts`. Catálogo não muda.

## Food, fase 0 — pagamento simulado só em demonstração (22/12/2026)

- Decisão do titular: Food e Loja virtual serão dois módulos com uma base só; primeiro público do Food: delivery e
  retirada. Antes do Food, a fase 0 fecha a brecha do pagamento simulado na Loja virtual.
- Loja real sem gateway de verdade: o pedido não fecha no checkout nem é marcado como pago por simulação; o carrinho
  termina no WhatsApp da loja. A vitrine continua no ar e a publicação não muda.
- Nenhum campo novo no banco, nenhum dado alterado. Regras: `docs/regras-assumidas.md` §84.
  Testes: `tests/fase0-pagamento-simulado.test.ts`. Catálogo não muda.

## Food, fase 1 — cardápio, horários, pausa e prévia (22/12/2026, catálogo 2.8.21-proposta)

- Telas novas em "Cardápio (Food)": itens, adicionais e sabores, categorias e tamanhos, horários e feriados, pausar item
  e prévia no celular. Tudo desligado até a empresa ligar o recurso `cardapioFood`.
- Só tabelas novas (13, `food_*`). Nenhum dado de empresa alterado.
- Duas permissões novas: "Montar cardápio" e "Pausar item". Nenhum perfil existente muda.
- Catálogo: 14.01, 14.36 e 14.09 entram como previstas (`plannedUnits`), não vendáveis. As 73 unidades e o pacote Varejo
  não mudam. Regras: `docs/regras-assumidas.md` §85. Testes: `tests/food-fase1.test.ts`.

## Food, fase 2 — decisões aprovadas, ainda sem programar (22/12/2026, catálogo 2.8.22-proposta)

- Aprovado pelo titular: o pedido do Food vai pronto para o caixa ("Enviar para o caixa"), com preço calculado pelo
  sistema. Só será programado depois dos testes reais do Varejo e de nova aprovação. Regras: `docs/regras-assumidas.md` §86.
- Catálogo: a unidade prevista 14.36 passa a depender de 14.01, 07.01 (que já traz 07.02 e a pré-venda) e 04.02.
  Continua não vendável. Nenhuma unidade existente mudou.

## Contagem de módulos e contrato, só de leitura (22/12/2026)

- Autorizada pelo titular: quantas empresas estão com e sem o controle de módulos, com e sem contrato registrado, e, por
  módulo pago, quantas têm ligado e quantas usaram nos últimos 90 dias.
- Só lê o banco (nem marca de execução grava) e escreve no registro do servidor linhas só com números
  (`[modulos_contrato]`). Rodou na madrugada de 23/12/2026 e foi retirada do sistema, com os testes dela.
- Não aplicou controle, não ligou nem desligou nada.
- Resultado: 2 empresas, nenhuma de demonstração. Uma com controle (varejo). A outra, sem controle, é a empresa da
  plataforma. Nenhum cliente está sem controle.

## NFC-e e caixa prontos para os testes do Varejo (22/12/2026)

- Loja piloto no Ceará. Food parado até o fim dos testes reais do pacote Varejo.
- Entregue: hora da nota guardada na fila, contingência com QR Code escolhida na tela, aviso de cliente sem nota válida,
  pergunta "a mercadoria já saiu?" no cancelamento e aviso de inutilização na BA, em SP e no AC (regras-assumidas §87).
- Entrega de comida (2B), decisões aprovadas e ainda sem programar: cliente pagar direto o entregador fica fora da primeira
  versão; "Entrega inclusa no preço" no lugar de "entrega grátis"; retirada só com pagamento no balcão; estados não
  confirmados bloqueados; taxa cobrada pela loja sempre conta como receita; a nota só sai quando o motoboy vai sair;
  proposta de CPF e LGPD aprovada. As respostas A a E serão refeitas para o Ceará quando o Food voltar.
- Contagem extra na madrugada de 23/12/2026, só de leitura e só com números: quantas empresas já emitem em produção
  (`[notas_producao]`). Resultado: nenhuma emite em produção (NF-e, NFC-e e NFS-e em zero). Também retirada.

## CBS e IBS para 2027: alíquota por data, nota de serviço e PIS/COFINS (22/12/2026, catálogo 2.8.23-proposta)

- Alíquotas de 2027 em tabela por data, corrigível na tela da plataforma, com o ato oficial. Notas de 2026 não mudam.
- Nota de serviço leva a classificação do IBS/CBS (nacional e municipal). PIS/COFINS saem dos itens de 2027 que levam o IBS/CBS no lugar.
- Tudo continua desligado: só vale para empresa com o recurso ligado e a adesão marcada. Aviso às empresas pronto, desligado.
- Banco: duas colunas opcionais no produto (`nbsCode`, `serviceIndOp`). Nenhum dado alterado. Regras: regras-assumidas §88.
- Falta: teste em homologação com certificado, validação do contador e o grupo próprio do Simples (01/03/2027).

## Bloqueios de cancelamento e de NFC-e no Ceará (22/12/2026)

- Venda com a nota fora do prazo de cancelamento não é mais cancelada: o botão leva direto à devolução, com tudo marcado.
- No Ceará, venda acima de R$ 10.000,00 só recebe pagamento com a NF-e escolhida e o cliente completo. Artigo e casos em
  regras-assumidas §89.
- Banco: uma coluna opcional em `carts` e em `sales`. Nenhum dado alterado. Catálogo sem mudança.

## Prova da maquininha do Mercado Pago (23/12/2026, catálogo 2.8.24-proposta)

- Tela temporária, só da plataforma e desligada até a credencial ser cadastrada na Vercel. Regras em regras-assumidas §90.
- Falta: maquininha Point Smart, credencial e 3 pagamentos pequenos (crédito, débito e Pix). Depois a tela é retirada.
- Banco: nenhuma tabela ou coluna nova.

## CPF ou CNPJ a partir de R$ 10.000 e NFC-e com devoluções (23/12/2026, catálogo 2.8.25-proposta)

- Regras em regras-assumidas §91. Banco: nenhuma tabela ou coluna nova.
- Três testes antigos descreviam o comportamento anterior e foram ajustados com a aprovação do titular (PR 75).
- Empresas com NFC-e e sem devoluções hoje: nenhuma (contagem de 23/12/2026).

## Empresa nova sempre com controle de módulos (23/12/2026)

- Escolha obrigatória na tela, parceiro novo já com controle e criação interrompida que pode ser retomada. Regras em
  regras-assumidas §92. Banco: nenhuma tabela ou coluna nova. Catálogo não muda.
- Próximo, já aprovado: permissão, motivo e relatório para quem desmarca "Emitir NFC-e".

## Vender sem emitir a NFC-e: permissão, motivo e relatório (23/12/2026, catálogo 2.8.26-proposta)

- Desmarcar "Emitir NFC-e" pede motivo e permissão (ou um responsável no caixa) e aparece no relatório "Vendas sem nota". Regras em
  regras-assumidas §93. Banco: três colunas novas em `sales`.

## Liberação da venda sem NFC-e pelo administrador da empresa (24/12/2026)

- O administrador da empresa libera e retira essa permissão, e só essa, nos perfis da própria empresa. Fica no histórico quem, para
  quem e quando. Empresa nova não nasce mais com ela em nenhum perfil. Regras em regras-assumidas §94. Banco e catálogo não mudam.
