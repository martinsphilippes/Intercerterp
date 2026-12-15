# PDV sem internet (unidade 07.18)

O caixa continua vendendo quando a internet cai, por até **24 horas**. As vendas ficam guardadas no próprio aparelho e
são enviadas sozinhas quando a internet volta. O PDV on-line continua exatamente como era: o modo sem internet é uma
tela à parte (`/pdv-offline`).

## Como usar

1. **Ligar na filial** (gerente/administrador, permissão `pdv.offline_manage`): **Vendas e caixa → PDV sem internet →
   Ligar nesta filial**. Vem desligado.
2. **Dar a permissão ao caixa**: em Administração → Usuários e permissões, marcar no perfil do operador “PDV sem internet: baixar o pacote do caixa, vender
   sem internet e sincronizar” (`pdv.offline`). O perfil Administrador já tem as duas permissões; os perfis padrão de
   operador e gerente **não** foram alterados.
3. **Preparar o caixa** (com internet, com o próprio caixa aberto): em **PDV sem internet**, clique em **Preparar este
   caixa**. O aparelho baixa o **pacote** do terminal e guarda a tela para abrir sem internet.
4. **Caiu a internet**: abra `/pdv-offline` no mesmo aparelho (a página “sem conexão” do ERP tem o link). Leia os
   códigos, receba em dinheiro ou cartão na maquininha avulsa e conclua. A venda fica guardada no aparelho.
5. **Voltou a internet**: o aparelho envia as vendas sozinho (a cada 30 segundos, ou no botão **Enviar agora**). Se a
   sessão do ERP tiver vencido, entre de novo no ERP e as vendas seguem.

## O pacote do caixa

Baixado com internet, preso ao terminal e ao caixa aberto pelo próprio operador. Vale **24 horas**; vencido, o
aparelho não vende mais até baixar outro. Leva:

- itens ativos e disponíveis no PDV com **preço vigente** da tabela padrão da filial (preço da filial, vigência e
  atacado); item sem preço fica de fora (o PDV também não venderia);
- **promoções** vigentes hoje e amanhã (o relógio do aparelho aplica dia da semana, horário e validade);
- **balança**: formato da etiqueta e PLU de cada produto;
- **meios de pagamento aceitos sem internet**: dinheiro e cartão de débito/crédito em maquininha avulsa (sem TEF
  integrado). Pix, crediário, boleto, vale-crédito e meios que exigem cliente ficam **bloqueados**.

Nunca leva custo, margem, fornecedor ou estoque.

## Venda sem internet

- Cliente não identificado (CPF/CNPJ na nota opcional), sem desconto manual, sem troca e sem recebimento de parcelas.
- A conta é a **mesma do PDV on-line** (`cartTotals`, com atacado e promoções); a leitura de código segue a mesma
  ordem do PDV (código de barras, código do item, códigos extras, GTIN, etiqueta de balança).
- Cada venda recebe uma **chave aleatória** gerada no aparelho: enviar duas vezes nunca cria duas vendas. Se dois envios chegarem juntos, o registro sempre acompanha a venda que existe (nunca fica pendente ou descartado com a venda gravada).
- O valor pago e o horário da venda são fixados no momento em que se clica em **Receber** (uma promoção que vence durante o recebimento não muda o valor); o servidor recusa venda cujos pagamentos não somam o total cobrado.

## Sincronização e pendências

O servidor conclui cada venda pela regra do PDV on-line (`prepareSale`/`finalizeSale`) com o **horário original**. A
venda vira **pendência de sincronização** — nunca é gravada em silêncio — quando:

| Situação | O que o gerente pode fazer |
|---|---|
| O total pela regra atual é diferente do que o caixa cobrou (preço mudou depois do pacote) | **Aceitar valor cobrado** (a diferença entra como desconto ou acréscimo no total, com motivo e a autorização do gerente) ou descartar |
| Caixa fechado, estoque insuficiente ou outra regra do PDV | **Tentar de novo** depois de acertar (ex.: reabrir o caixa) ou aceitar/descartar |
| Venda fora da janela de 24 horas do pacote | Aceitar valor cobrado (com motivo) ou descartar |
| O caixa em que a venda foi feita já foi fechado e outro foi aberto no terminal | Conferir o dinheiro e então aceitar (a venda entra no caixa atual) ou descartar |
| Forma de pagamento que não vale sem internet | Descartar (com motivo) e registrar a venda no PDV on-line, se for o caso |

**Descartar** exige motivo e não registra a venda: o dinheiro recebido precisa ser tratado à parte (sangria/suprimento
ou venda nova no PDV on-line). Tudo fica na auditoria: pacote baixado, venda sincronizada, pendência, aceite, nova
tentativa e descarte.

## Bloqueios

- **Filial que emite NFC-e de verdade** (provedor diferente da simulação): a venda sem internet fica **bloqueada** até
  a fase 3 (contingência off-line da NFC-e no caixa). Na demonstração e em filiais sem NFC-e, funciona.
- Módulo `vendas.pdv_offline` desligado na empresa: a tela e as APIs recusam.
- Fechar o caixa: o ERP não sabe o que ficou guardado num aparelho sem internet. **Sincronize antes de fechar o
  caixa** (a tela mostra quantas vendas aguardam envio).

## Dados pessoais (LGPD)

- O CPF na nota fica no aparelho só até a venda ser enviada; no servidor, só até a venda ser concluída ou descartada
  (depois é apagado do registro de sincronização). Nunca vai para log ou auditoria.
- **Apagar dados do aparelho** limpa pacote e vendas guardadas (pede confirmação forte se houver venda não enviada).

## Peças

| Peça | Arquivo |
|---|---|
| Regras do servidor (pacote, sincronização, pendências, bloqueios) | `src/domain/pdv-offline.ts` |
| Cálculo no aparelho (leitura de código, totais, validade) | `src/domain/pdv-offline-calc.ts` |
| Tela sem internet (estática; dados só no IndexedDB) | `src/app/pdv-offline/` |
| APIs | `src/app/api/pdv-offline/pacote` (GET) e `src/app/api/pdv-offline/sincronizar` (POST, até 20 vendas) |
| Tela do ERP (preparar, ligar, pendências) | `src/app/(app)/pdv/sem-internet/` |
| Service worker: `/pdv-offline` abre sem internet | `public/sw.js` (regra nova, só para essa página) |
| Tabelas | `pdv_offline_packages`, `pdv_offline_sales` |
| Testes | `tests/pdv-offline.test.ts` |

## Catálogo de módulos

- v1: `vendas.pdv_offline` passa de planejado a disponível (função opcional do PDV).
- v2 `2.2.0-proposta`: **07.18** PLAN → **EXT**, ADD_ON, requer 07.01, só varejo, **não vendável** até o teste num
  caixa real. A mensagem de licenciamento passa a listar só os adicionais vendáveis do módulo.

## Teste num caixa real (pendente)

Roteiro em `docs/validacao.md` §6.
