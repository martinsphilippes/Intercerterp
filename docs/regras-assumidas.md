# Regras assumidas, cálculos e estados

Classificação usada em todo o documento: **[PDF]** requisito explícito do PDF/prompt · **[Fluxo]** complemento necessário para o fluxo funcionar · **[Decisão]** melhoria ou regra assumida na implementação.

## 1. Unidades, precisão e arredondamento [Decisão]

| Grandeza | Armazenamento | Observação |
|---|---|---|
| Dinheiro | inteiro em **centavos** | nunca ponto flutuante para totais |
| Quantidade | inteiro em **milésimos** (1 un = 1000) | suporta frações (kg, m) com 3 casas |
| Percentual | inteiro em **pontos-base** (1% = 100) | ex.: alíquota 18% = 1800 |
| Data de calendário | `AAAA-MM-DD` | vencimento, competência |
| Instante | ISO-8601 UTC | exibido em America/Sao_Paulo (configurável) |

- Arredondamento: metade para longe de zero (`roundDiv`).
- Valor da linha = arredondar(preço unitário × quantidade).
- **Rateio** (desconto/acréscimo global, frete, parcelas): método do maior resto — a soma das partes é sempre igual ao total, centavo a centavo.
- Parcelas iguais: diferença de centavos na **primeira** parcela.
- Os totais são calculados no servidor pela mesma função (`calcSale`, `computeTotals`) usada na tela, no documento fiscal e nos relatórios.

## 2. Períodos e fuso [PDF]

Filtros por data usam o intervalo técnico `[00:00 do primeiro dia, 00:00 do dia seguinte ao último)` no fuso da empresa — o último dia é incluído integralmente. Datas exibidas em `dd/mm/aaaa`.

## 3. Venda (PDV) [PDF/Fluxo]

- Estados independentes: **comercial** (`completed`, `cancelled`), **pagamento** (`paid`, `pending`, `refunded`) e **fiscal** (`pending`, `queued`, `processing`, `authorized`, `rejected`, `error`, `cancelled`, `discarded`). Venda paga pode ter documento pendente; nota autorizada não prova recebimento.
- Preço: tabela informada → padrão da filial → padrão da empresa; preço da filial prevalece sobre o geral; vigência por data; **atacado** quando a quantidade ≥ quantidade mínima de atacado.
- Preço digitado menor que o de tabela vira desconto do item (sujeito a limites). Limites: desconto máximo do preço (tabela) e limite do perfil/usuário; acima disso só com a permissão “Aprovar desconto acima do limite”.
- Desconto global rateado entre os itens pelo valor líquido de cada item; desconto, acréscimo e **custo unitário (custo médio vigente)** ficam gravados no item.
- Sem saldo: bloqueia, salvo configuração explícita (`sales.allowNegativeStock` ou terminal). Concorrência rara após a validação é registrada como saldo negativo, nunca como venda perdida.
- Idempotência: a chave do atendimento gera o id da venda; repetir a confirmação devolve a mesma venda (sem nova cobrança, baixa ou movimento).
- Pagamentos:
  - **Dinheiro**: lançamento na conta Caixa da filial; troco = recebido − aplicado.
  - **Pix**: somente com cobrança **confirmada** pelo provedor, ou manual com identificador do comprovante (marcado como manual).
  - **Cartão**: venda bruta → **recebível** (título contra a adquirente, vencimento pelo prazo de liquidação; crédito parcelado mensalmente) → **liquidação** em conta bancária com **taxa** como lançamento separado.
  - **Crediário/boleto**: título do cliente com parcelas pela condição de pagamento. Crediário exige limite de crédito concedido no cadastro (sem concessão automática): em aberto + nova compra ≤ limite.
  - **Vale-crédito**: consome saldo do vale (limite atômico; nunca negativo).
- Pagamento imediato não gera título do cliente em aberto (o dinheiro/Pix já está na conta; cartão vira recebível da adquirente).

## 4. Cancelamento e devolução [PDF]

- Cancelamento gera efeitos inversos vinculados: estorno de caixa/conta, retorno ao estoque (`sale_cancel`), cancelamento dos títulos sem baixa (com baixa → exige estorno antes), devolução do vale, cancelamento fiscal enfileirado (autorizada) ou descarte (não transmitida). Cartão: estornar na maquininha/TEF.
- Devolução: quantidade devolvida acumulada ≤ vendida (limite atômico, seguro em concorrência). Valor proporcional ao líquido pago no item. Revenda → depósito disponível; avaria → depósito de avarias. Compensação: vale-crédito, reembolso (dinheiro/Pix/conta) ou troca (vale aplicado na nova venda vinculada; diferença paga com outros meios). Estorno em cartão fica “em processamento” como obrigação até a confirmação da adquirente. Documento fiscal de devolução criado como rascunho referenciando o documento original.
- Devoluções entram nos relatórios na **data do movimento**, com origem e custo revertido.

## 5. Caixa [PDF]

- **Dinheiro esperado** = fundo + recebimentos em espécie (valor aplicado à venda) + suprimentos − sangrias − devoluções em espécie. O troco não é deduzido novamente. **Alterado na Fase 4 (§26):** soma também os recebimentos de parcelas do crediário em espécie feitos no PDV (sem recebimento, o resultado é o mesmo).
- Fundo não é receita; suprimento não é venda; sangria não reduz faturamento (quando informada a conta de destino, é transferência entre contas).
- Uma sessão aberta por terminal (trava única). Fechamento grava previsto × informado por meio de pagamento e as diferenças, com justificativa obrigatória quando houver divergência — sem ajuste automático. Reabertura preserva o fechamento no histórico e cria nova versão de conferência.

## 6. Estoque [PDF]

- Saldo físico muda **somente** por movimento (com saldo anterior/posterior, custo, origem e motivo); sequência única por saldo garante que duas saídas simultâneas não consumam a mesma mercadoria.
- **Disponível = físico − reservado.** Trânsito é grandeza própria (não disponível em nenhuma filial).
- **Custo médio ponderado** por SKU e depósito: entradas com custo recalculam `(saldo × médio + qtd × custo) / (saldo + qtd)` (saldo negativo tratado como zero); saídas usam o médio vigente.

## 7. Financeiro [PDF]

- **Saldo da parcela** = valor − principal baixado; baixa: principal reduz o saldo; valor movimentado = principal − desconto + juros + multa; tarifa é lançamento separado.
- Estorno gera baixa inversa e lançamento inverso vinculados; recompõe o saldo sem nova obrigação. Baixa conciliada exige desconciliar antes.
- Lançamentos em conta formam o extrato interno (sequência única por conta). Transferências entre contas não são receita nem despesa.
- Contas a pagar: autorização (conferência) é etapa distinta do pagamento.

## 8. Fiscal [PDF]

- Estados medidos a partir do retorno do provedor; documentos do provedor de **simulação** ficam marcados (`isSimulated`) e exibem o selo “SIMULAÇÃO” — nunca são apresentados como emissão válida.
- Referência única por documento (`ref`): retransmissão e consulta usam a mesma referência — não duplicam documento, venda ou recebimento. Antes de reenviar após falha, consulta-se a referência.
- Pendência de cadastro (NCM, CFOP, CST/CSOSN, IE, configuração ou credencial ausentes) deixa o documento em `pending` sem transmitir, com notificação.
- NFS-e: base = serviços − desconto incondicionado − deduções; ISS = base × alíquota; ISS calculado ≠ ISS retido; líquido = serviços − desconto incondicionado − retenções marcadas.

## 9. Concorrência e idempotência [Decisão]

Ver `docs/arquitetura.md`. Resumo: ids determinísticos por efeito, sequência única por agregado, incrementos atômicos com limite, transações Appwrite (≤ 100 operações), tarefas duráveis com reivindicação única e recuo exponencial.

## 10. Acesso [PDF]

- Login por usuário ou e-mail; tentativas registradas no histórico; **bloqueio temporário de 15 min após 5 tentativas inválidas** [Decisão].
- Seleção de empresa → unidade (pula etapas com opção única). Consolidado é contexto explícito de consulta; operações exigem filial.


## 11. Isolamento por empresa e filial [Decisão]

- Toda requisição e toda tarefa em segundo plano usam um armazenamento **restrito à empresa ativa** (`ScopedStore`): registro de outra empresa é tratado como inexistente, consultas recebem o filtro da empresa e gravações com empresa diferente são recusadas. Operações multiempresa (criar empresa, administrar outra empresa autorizada) usam um contexto explícito e validado (`ctxForCompany`).
- O contexto **consolidado** (todas as filiais) é somente consulta e só aparece para quem tem acesso a todas as filiais da empresa (administrador ou usuário sem restrição de filial).
- Arquivos (XML, anexos, comprovantes, backups, certificado) só são baixados por usuários da mesma empresa e com permissão do módulo de origem; certificado exige “Configurar fiscal” e backup exige “Backup”. Tipos potencialmente executáveis são sempre baixados como anexo.
- Exportações CSV neutralizam células que começam com `= + - @` (injeção de fórmula).

## 12. Produtos, preços e estoque [PDF/Decisão]

- Situação fiscal do produto: **Configurado**, **Revisar** (classificação incompleta para algum regime) ou **Incompleto** (sem NCM etc.); produto pode ser salvo incompleto, mas não é vendido como “Configurado”.
- Produto em **rascunho** fica inativo e fora do PDV; produto inativo não pode ser vendido.
- Margem = (preço − custo) / preço; **markup** = (preço − custo) / custo — exibidos separadamente.
- Preço: preço da filial prevalece sobre o geral; vigência pelo início mais recente ≤ hoje; atacado a partir da quantidade mínima; tabela inativa → tabela padrão. Toda alteração grava histórico (anterior, novo, motivo, usuário).
- Saldo inicial é um movimento do tipo `initial` (nunca edição direta do saldo).
- Abaixo do mínimo: disponível ≤ mínimo (laranja); sem estoque: disponível ≤ 0 (vermelho).
- **Transferência**: rascunho → separada (reserva na origem) → em trânsito (sai da origem, entra no trânsito do destino) → recebida parcial/total; cancelada. Pendente = expedido − recebido − avariado − devolvido − perdido. Avaria vai para o depósito de avarias do destino; pendência volta à origem ou vira perda, com motivo.
- **Inventário**: código `INV-AAAA-NNN`; esperado = saldo-base + movimentos ocorridos entre a base e a contagem (exceto os do próprio inventário); diferença = contado (ou recontagem) − esperado; impacto = diferença × custo médio na conclusão; conclusão em duas fases (ajustes idempotentes).
- **Importação de produtos**: políticas “só criar”, “só atualizar” ou “criar e atualizar” por SKU/código; prévia por linha antes de gravar; lote idempotente.

## 13. Financeiro [PDF/Decisão]

- Multa sugerida = principal × multa% (padrão 2%); juros sugeridos = principal × juros% a.m. × dias de atraso / 30 (padrão 1%); tolerância em dias (parâmetro). Sugestão sempre editável.
- Valor movimentado na baixa = principal − desconto + juros + multa; tarifa é lançamento separado.
- Saldo inicial da conta: vale a partir da data informada, que deve ser ≤ primeiro lançamento; é um marcador na sequência da conta.
- **Fluxo de caixa**: realizado = lançamentos em conta (exceto transferências e marcadores); previsto = saldo das parcelas abertas com vencimento ≥ hoje; recebível de cartão entra pelo **líquido previsto**; vencidos aparecem separados (não somam no projetado, salvo opção “incluir vencidos”).
- Categoria efetiva: lançamento → tarifa → título → categoria padrão.
- **Competência**: pela data de competência do título; tarifa de baixa estornada não conta.
- **Conciliação**: pontuação de sugestão = valor (60) + data exata (25) / ±1 dia (20) / ±3 dias (12) / janela (5) + documento (20), normalizada; somas de 2–3 lançamentos; 1:1, 1:N e N:1 (N:N não suportado). Diferença = Σ extrato − Σ ERP. Identidade do arquivo = SHA-256 + conta (reimportação não duplica); transação = FITID + data + valor (ou hash da linha).
- Formatos: OFX, CSV com mapeamento, CNAB 240 (ocorrências 06/17) e CNAB 400 (Itaú 06/07/08; Bradesco 06/15/16/17; 28 = tarifa). Arquivo CNAB de outro banco é recusado.
- Contas a pagar: autorização (conferência) é etapa separada e revogável enquanto não houver baixa.

## 14. Compras e reposição [PDF/Decisão]

- Pedido: linha = qtd × custo − desconto + IPI; total = subtotal − descontos + IPI + frete + seguro + outras despesas. Fornecedor não muda após aprovação; revisão relevante após aprovação volta para aprovação; pedido com recebimento não é revisado.
- **Aprovação**: a faixa é a de maior valor ultrapassado; autoaprovação somente estritamente abaixo do limite; decide quem tem “Aprovar compras” e é responsável pela etapa; aprovação vencida segue a política (bloquear/observação/permitir); revogar a última decisão apenas antes do envio ao fornecedor.
- **Reposição**: horizonte = prazo do fornecedor + dias de cobertura; consumo diário = (vendas − devoluções da filial nos últimos N dias) / N; alvo = máx(mínimo, ⌈consumo × horizonte⌉) + segurança (sem histórico: máx(mínimo, máximo) + segurança); necessidade = máx(0, alvo − disponível − confirmado); confirmado = pedidos aprovados/enviados/parciais com previsão dentro do horizonte; rascunhos aparecem à parte; arredondamento para lote mínimo e múltiplo.
- **Cotação**: linha = bruto − desconto%; frete contado uma vez por fornecedor; sugestão “menor total com frete” é heurística (gulosa + busca local), rotulada como sugestão — não garante ótimo.
- **Recebimento**: devido = Σ(recebido × custo) − desconto + frete + outras despesas (inclui IPI, ST, seguro do XML); rateio por valor; custo de entrada = (linha + rateios) / qtd; título a pagar = devido (valor faturado diferente só com justificativa). Chave da NF-e única por empresa; destinatário diferente bloqueia; CFOP de entrada 1102/2102.
- Desempenho do fornecedor = 60% pontualidade + 40% conformidade (medido, sem nota manual).
- **Entrada sem pedido (COM-03)** — parâmetro `feature.entradaSemPedido` (padrão ligado; empresa/filial): a nota de compra pode ser (a) importada por XML marcando “sem pedido” (não vincula os pedidos em aberto do fornecedor) ou (b) lançada manualmente com itens (SKU, quantidade, custo e desconto da linha), frete, outras despesas (IPI/ST/seguro) e desconto da nota e condição de pagamento. Não há saldo previsto nem divergência “fora do pedido”; a conclusão é a mesma `confirmReceipt`: devido = Σ(linha líquida do desconto da linha) − desconto da nota + frete + outras despesas, rateio por valor, custo de entrada = (linha + rateios) / qtd, custo médio ponderado, título a pagar = devido com parcelas pela condição a partir da data de emissão (sem condição: uma parcela na emissão). O recebimento grava `origin` (xml | manual) e `orderLink` (with_order | without_order). Desligado, o lançamento manual exige pedido (comportamento anterior); com pedido nada muda (itens do saldo, encargos do pedido cobrados uma única vez).
- **Produto a partir do item do XML (COM-04)** — na conferência, item sem vínculo pode virar produto pelo cadastro padrão (`createProduct`: mesmas validações de GTIN, NCM, CEST e unidade) com descrição, GTIN (só se o dígito verificador for válido), NCM (8 dígitos), CEST (7 dígitos), unidade (código igual ao `uCom` ou sinônimo comum, senão UN), fornecedor e custo do item. GTIN já cadastrado em outro SKU (código principal ou adicional) nunca gera produto novo: o item é vinculado ao existente, com aviso. O vínculo código do fornecedor + fator de conversão é gravado em `supplier_products` na hora. Preço inicial = custo × (1 + margem padrão) quando há parâmetro de margem (`pricing.defaultMarginBps`, ou `purchase.defaultMarginBps`); sem margem, o preço fica em branco (ou o informado na prévia) e só é gravado por quem pode alterar produtos. Repetir o cadastro do mesmo item não cria outro produto (chave idempotente por recebimento e item).
- **Conversor de CFOP de entrada (COM-09)** — parâmetro `feature.conversorCfop` (padrão ligado) e tabela `purchase.cfopPairs` (empresa/filial, editável em Administração → Parâmetros → Compras, um par `5102=1102` por linha). Na importação do XML cada item recebe `entryCfop` pelo CFOP de saída informado pelo fornecedor; item sem par usa o CFOP do recebimento (1102 interna / 2102 interestadual, como antes); se todos os itens convergem para o mesmo CFOP, ele passa a ser o do recebimento. Os pares exigem a mesma abrangência (5xxx → 1xxx, 6xxx → 2xxx, 7xxx → 3xxx). Fonte: tabela de CFOP do Convênio SINIEF s/nº de 15/12/1970 (redação do Ajuste SINIEF 07/2001 e alterações). **Hipótese:** o CFOP de entrada depende da finalidade da compra, não só do CFOP do fornecedor; a tabela padrão assume compra para comercialização (varejo): 5101–5106 → 1102; 6101–6106 → 2102; 5401/5402/5403/5405 → 1403; 6401/6402/6403/6404 → 2403; 5116/5117 → 1117 (6xxx → 2117); 5922 → 1922; 5923 → 1923; 5152 → 1152; 5409 → 1409; 5202 → 1202; 5411 → 1411; 5910 → 1910; 5911 → 1911; 5912 → 1912; 5913 → 1913; 5917 → 1917; 5551 → 1551; 5949 → 1949 (e os equivalentes 6xxx → 2xxx). Uso e consumo (1556/2556) e ativo (1551/2551) por outra finalidade são ajustados por item na conferência ou com pares próprios. O CFOP de entrada é informativo (escrituração/contabilidade): não altera devido, custo nem título.

## 15. Fiscal [PDF/Decisão]

- Faturamento fiscal = Σ notas autorizadas de saída (exceto devoluções) pela data de emissão; líquido = bruto − NF-e de entrada de devolução. Excluídos: canceladas, rejeitadas, denegadas, descartadas, rascunhos e pendentes.
- Tributos aproximados = total do item × percentual do grupo tributário (parâmetro, não IBPT).
- CFOP padrão: venda 5102/6102; devolução de venda 1202/2202; devolução a fornecedor 5202/6202 (5411 com ST); transferência 5152/6152 (5409 com ST).
- Prazo de cancelamento: NF-e 24 h, NFC-e 30 min (parâmetros). Numeração atribuída na primeira transmissão, por filial/modelo/série; NFC-e usa a série do terminal (exclusiva).
- Contingência do sistema retém a fila até o encerramento; ao encerrar, transmite em lote.
- Obrigações acessórias: vencimento no dia N do mês seguinte (parâmetro).
- Conexão nunca testada aparece como “configurada sem teste”; provedor de simulação aparece como “Simulação”.
- Pacote contábil: ZIP com XML + CSV + LEIA-ME + manifesto SHA-256; envio por e-mail registra o resultado real do canal (“não enviado” quando não há canal).

## 16. Painel, gerenciais e curva ABC [PDF/Decisão]

- Receita líquida = Σ bruto − Σ descontos (item + rateio) + Σ acréscimos − Σ devoluções do período; somente vendas concluídas.
- CMV = Σ custo dos itens vendidos − Σ custo dos itens devolvidos; margem calculada pelos totais (não média de margens).
- Ticket médio = receita líquida / nº de vendas concluídas.
- Devoluções entram na data do movimento e na filial onde foram registradas; o operador considerado é o da venda original.
- Comparação = janela imediatamente anterior com o mesmo nº de dias.
- **Curva ABC**: ordena pelo valor do critério (receita, quantidade ou margem), desempate por quantidade líquida e SKU; a classe usa o acumulado **anterior** ao item (< A → A; < B → B; senão C); base só com valor > 0; SKUs ativos sem vendas = “Sem classe”. Filtro de exibição não recalcula o denominador.
- Metas: realizado do dia 1º até min(fim do mês, hoje); ritmo esperado = meta × dias decorridos / dias do mês (ticket: a própria meta).
- Estoque crítico = disponível < mínimo, por SKU × depósito.

## 17. Administração [PDF/Decisão]

- Convite com validade (parâmetro, padrão 7 dias), link de uso único (hash do token gravado); sem canal de e-mail o link é exibido uma única vez ao administrador.
- Último administrador ativo não pode ser removido, inativado ou rebaixado. Só administrador concede administração.
- Limite de desconto efetivo = do usuário, senão do perfil. Permissão de editar/criar/excluir implica visualizar.
- Backup: JSON compactado (gzip) com checksum por coleção e geral; partes de até 25 MB; restauração em base de teste ou nova base, com verificação de contagens e checksums; retenção sem nunca remover a cópia mais recente.
- Filial “Em implantação” = ativa sem configuração fiscal.
- Notificações: ler ≠ resolver; arquivar só notificação informativa ou com ocorrência resolvida; crítica ignora silêncio por tipo.

## 18. Regras consolidadas após a revisão adversarial [Decisão]

Resultado da revisão independente (achados confirmados corrigidos com testes de regressão). Complementam e, quando conflitam, substituem as seções anteriores.

#### Clientes, metas e painel
- Cliente: id não deriva do CPF/CNPJ; unicidade pelo índice (empresa, documento atual) — trocar/remover o documento libera o antigo na mesma gravação; cadastro idempotente pela chave do formulário.
- Conceder/alterar limite de crédito exige a ação “Conceder limite de crédito” (customer.credit_limit; Gerente e Administrador); demais usuários veem somente leitura e o servidor preserva o valor.
- Meta: id determinístico pela chave; se a posição estiver ocupada por meta cuja chave mudou, usa a próxima posição determinística.
- Metas da empresa (sem filial) só aparecem — inclusive na exportação — para quem tem acesso a todas as filiais.
- Detalhamento do painel/gerenciais só abre uma listagem operacional quando ela mostra exatamente o mesmo recorte; caso contrário, leva às operações do gerencial.
- Painel: “autorizados” exclui documentos do provedor de simulação, mostrados à parte com o selo SIMULAÇÃO.

#### Financeiro
- Baixa de parcela renegociada/cancelada não é estornada diretamente: desfaça antes a renegociação (exige título novo sem recebimentos ativos).
- Desfazer renegociação cancela o título novo e devolve as parcelas originais com saldo = valor − principal pago (sem lançamento em conta).
- Renegociação limitada a 49 parcelas no total (selecionadas + novas) — cabe no limite de 100 operações por transação; parcelas repetidas são recusadas.
- Toda movimentação exige conta financeira da empresa ativa e ativa.
- Recebível de cartão é liquidado somente pela tela de Cartões (com a taxa da adquirente).
- Nosso número é gravado sem carteira, dígito verificador e zeros à esquerda (retorno CNAB casa em qualquer formato).
- Juros da condição = total × juros%, somado ao valor parcelado.
- Limites de cadastro: taxa do meio de pagamento ≤ 20%; juros da condição ≤ 50%. Percentual aceita vírgula ou ponto decimal.
- Categoria “Sem categoria” é filtrável; detalhamentos e listas usam a categoria efetiva.

#### Fiscal
- Uma operação → um documento fiscal ativo (venda, transferência, devolução, pedido). Encerrados: cancelado, denegado, inutilizado, descartado. Nova emissão após cancelamento usa referência `-r<n>`.
- Escritas fiscais exigem a filial do documento (consolidado é consulta).
- Documento já enviado é sempre consultado no provedor antes de qualquer decisão: só volta a “pendente” quando é certo que não há autorização; descartar exige essa consulta; origem cancelada nunca reenvia.
- Faturamento fiscal exclui transferências e CFOP de saída que não são receita (x15x, x408/x409, x552–x557, x20x/x21x/x41x e x9xx, exceto x922/x933) — total mostrado à parte. **Validar com a contabilidade.**
- CST 20: base = valor × (1 − redução do grupo); sem redução cadastrada → pendência. PIS/COFINS CST 01/02 sem alíquota → pendência; CST 03 não suportado.
- Inutilização: repetição idempotente; faixa sobreposta recusada; documentos da faixa passam a “inutilizado”.
- Pacote contábil: gerar exige “Exportar dados”; enviar exige “Configurar fiscal”; a obrigação de entrega de XML só se conclui com pacote de todas as filiais enviado ao e-mail da contabilidade.
- Envio ao provedor com reivindicação por tentativa (envios simultâneos → um único envio); reivindicação parada > 5 min conta como envio interrompido.

#### Compras
- Recebimento sem XML: IPI por linha e desconto geral proporcionais ao recebido; frete, seguro e outras despesas entram inteiros uma única vez por pedido (marca de cobrança gravada na confirmação; cancelar libera). Alterar esses valores na conferência desliga o cálculo automático.
- Total faturado × devido: divergência acima de `purchase.receiptValueTolerance` (padrão R$ 0,00) exige justificativa (sem XML sempre; com XML quando o devido supera o faturado).
- NF-e do fornecedor: denegada é recusada; homologação (sem valor fiscal) só é aceita em empresa de demonstração; sem protocolo só com justificativa.
- Cancelar recebimento libera a chave da NF-e para nova importação; a duplicidade de recebimento ativo é barrada por índice único.
- Decisões de aprovação: sequência por solicitação com vaga única (aprovar e rejeitar simultâneos → só uma vence); a tela envia etapa e revisão, página desatualizada é recusada.
- Edição de pedido acima de 100 gravações por transação é recusada com orientação (salvar em duas etapas); SKU repetido no pedido só com o mesmo custo (IPI/quantidade/desconto somados).
- Escritas de compras exigem a filial do documento; consolidado só consulta.
- Fornecedor: id independente do CNPJ (unicidade por empresa + documento atual); idempotência pela chave do formulário. Reposição e cotação ignoram fornecedores bloqueados, inativos ou em rascunho (exibidos como indisponíveis).

#### Produtos e estoque
- No máximo um inventário em andamento por depósito (inclui inventário em preparação); abertura grava as contagens em lotes idempotentes e só então fica “aberto” — “Retomar abertura” completa uma abertura interrompida.
- Transferência ganhou o estado “Expedição incompleta”: expedição que falha no meio pode ser concluída ou cancelada; o cancelamento devolve à origem o que já saiu. Receber/resolver exige expedição concluída. Consumo do trânsito por item limitado ao expedido (recebimentos simultâneos não passam do expedido).
- Saída manual, ajuste de saída e perda não consomem o reservado (disponível = físico − reservado).
- Referência do documento da transferência editável só na filial de origem.
- Data/hora do movimento manual interpretada no fuso da instalação.
- Cadastro de produto valida tudo (preço, parâmetros, saldo inicial e permissões) antes de gravar; repetição completa o que faltou.
- Consultas de estoque respeitam as filiais permitidas ao usuário.

#### Administração e acesso
- Perfil é por empresa (`roleByCompany`); sem perfil explícito vale o perfil legado se for da empresa ou o perfil de sistema de mesma chave daquela empresa; perfil personalizado de outra empresa não concede nada.
- Administrar outra empresa exige acesso a ela e perfil de administração nela. Não administrador não altera administrador global, não concede administração e não altera o próprio vínculo/perfil/limite.
- Edição de usuário preserva vínculos e filiais das empresas fora do alcance do editor. Limite de desconto individual e filiais permanecem globais por usuário.
- Último administrador ativo protegido também sob operações simultâneas (conferência após gravar, com desfazer).
- Empresa inativa não é selecionável (nem no consolidado); filial inativa só aparece no consolidado para consulta; sessão em unidade inativada volta à seleção.
- Teste do conector de periféricos é feito pelo navegador do caixa (o servidor nunca acessa a URL do conector — sem SSRF).
- Fuso horário único por instalação (`APP_TIMEZONE`, padrão America/Sao_Paulo); parâmetro e fuso da filial são somente leitura.
- Perfis de sistema recebem automaticamente operações novas dos modelos (sem remover o que o administrador configurou), com histórico.
- Login: o parâmetro `next` só aceita caminho interno.
- Chamado de suporte: anexos validados antes de criar; cada nova mensagem do solicitante notifica o atendimento.

#### Vendas e caixa
- Devolução de venda a prazo abate primeiro o saldo em aberto do título da venda (da última parcela para a primeira); reembolso/vale só sobre o que já foi pago e ainda não devolvido; título sem baixa real zerado pela devolução é cancelado. O abatimento é uma baixa do tipo “abatimento” (sem lançamento em conta). Na troca, o crédito é o valor compensado em vale (a parte abatida não vira crédito).
- Efeitos pós-confirmação de venda, cancelamento e devolução: tarefa durável com id determinístico gravada na mesma transação; repetir a operação completa os efeitos.
- Cada transação usa no máximo 95 escritas; venda limitada a 200 linhas (itens excedentes gravados pela tarefa); parcelas a prazo limitadas pela condição/meio.
- Travas otimistas com id determinístico: uso único de cobrança Pix por venda, vínculo único de troca, crédito por cliente, devolução por venda, sangria por sessão.
- Gaveta (sangria, suprimento, fechamento, saída de dinheiro em cancelamento/devolução): somente o operador da sessão ou quem pode “Reabrir caixa”, e somente na filial ativa.
- Recolhimento do fechamento: conta de destino da empresa, ativa e diferente do Caixa; valor ≤ dinheiro contado; fechamento interrompido é concluído pela repetição (“Concluir recolhimento”).
- Conferência cega imposta pelo servidor: a contagem é registrada na primeira apuração de cada versão; o previsto fica oculto para não supervisores até a contagem (recontagem: ver “Vendas e caixa (rodada 3)”).
- Pix: “cancelada” só com confirmação do provedor; estorno de Pix integrado fica “pendente no provedor” até a confirmação (repetido por tarefa); Pix manual → “Devolver ao cliente (manual)”.
- Estorno em cartão fica “em processamento” até a confirmação manual (NSU/protocolo da adquirente).
- Consulta da situação fiscal a partir da venda é feita pela tarefa durável (não exige permissão fiscal do usuário).

#### Drill-down do painel
- As listagens operacionais respeitam a filial da sessão (o consolidado só existe para quem tem acesso a todas as filiais). Um indicador só abre a listagem quando ela mostra exatamente o mesmo recorte; caso contrário, leva às operações do relatório gerencial no mesmo período.

#### Publicação
- Publicação na Vercel sem as variáveis do Appwrite mostra a página “configuração pendente” (nenhum dado é gravado); a demonstração em memória só existe se pedida explicitamente (`DATA_BACKEND=memory`).

#### Vendas e caixa (rodada 2)
- Na devolução, “já pago” = principal − desconto das baixas; a parte coberta por desconto concedido não é reembolsada.
- Cancelamento da venda: estoque e cancelamento fiscal acontecem sempre; títulos sem baixa são cancelados (com as renegociações em cascata); títulos com baixa são mantidos como pendência da venda e o financeiro é notificado. A recusa antes da confirmação também vale para renegociações com baixa.
- Conferência cega: qualquer mudança no previsto depois da contagem exige nova contagem (a anterior fica no histórico); até a contagem, recebimentos de venda em dinheiro e totais vendidos ficam ocultos para quem não é supervisor (telas e CSV).
- Venda a prazo cuja cadeia de títulos fica sem saldo após devolução passa a “paga”.
- Cobrança Pix integrada vencida, sem provedor configurado, pode ser encerrada localmente (“expirada”) com registro do risco.

#### Fiscal e integrações (rodada 2)
- O endereço da API de cada provedor é fixo no código (URL base não é configurável).
- A variável de credencial deve ter o formato `[A-Z][A-Z0-9_]{2,63}`, não pode ser variável do sistema (Appwrite, sessão, rotinas, hospedagem) e deve começar com o prefixo do provedor; vínculos gravados fora dessa regra contam como “não configurado” (o segredo nunca é lido). “Remover vínculo” deixa a integração sem credencial.
- A obrigação “Entrega de XML” só é concluída por pacote do mês inteiro, de todas as filiais; listar/baixar pacotes exige “Exportar dados”.
- Registro de inutilização não é descartado, consultado nem retransmitido: repete-se o pedido da mesma faixa (idempotente).
- A NF-e de uma operação é emitida pela filial da operação; o depósito dos efeitos é sempre da filial emitente.
- Envio ao provedor interrompido por falha libera a reivindicação e a tarefa é reagendada.

#### Painel e relatórios (rodada 2)
- Quebra por meio de pagamento: devolução de venda a prazo dividida em “Devolução — abatimento do título a prazo” (sem saída de caixa) e na forma de compensação (o restante); devoluções antigas sem abatimento registrado ficam inteiras na forma de compensação. Pagamentos − devoluções = receita líquida.
- Devolução com efeitos pendentes entra na receita, CMV e quantidade pelas linhas do próprio documento (data de registro); quando os itens são gravados, substituem essas linhas sem contagem dupla.
- CSV: número negativo já formatado (sinal, R$, dígitos, separadores, %) não é tratado como fórmula; fórmulas continuam neutralizadas.

#### Administração (rodada 2)
- Alcance do gestor de usuários = empresas em que ele tem Administração/editar e “Gerenciar usuários” no perfil daquela empresa; vínculos e filiais fora do alcance são preservados; incluir filial fora do alcance é recusado.
- Senha, situação, convite, e-mail, login e limite de desconto valem em todas as empresas do usuário: quem não é administrador só os altera se administra usuários em todas as empresas do alvo.
- Rotas `/api` e downloads exigem contexto de trabalho completo (empresa + filial ativa, ou consolidado); sem isso, 409 “Selecione a empresa e a filial…”.
- Download do pacote contábil exige “Exportar dados” além da consulta ao fiscal.
- Ações sobre outra empresa/filial exigem a permissão na empresa em uso e na empresa-alvo.
- Vincular usuário sem perfil equivalente é permitido com aviso e marca “sem perfil nesta empresa”.

#### Compras (rodada 2)
- Encargos sem XML só passam a “informados” quando o usuário altera um valor em relação ao exibido ao carregar o formulário; “Recalcular encargos pelo pedido” volta ao cálculo automático.
- Frete único do pedido: ver “Compras (rodada 3)” — vale quem confirmar a cobrança primeiro.
- Frete já cobrado em outro recebimento + valores informados > 0: a confirmação exige zerar, recalcular pelo pedido ou marcar “nova cobrança do fornecedor” com justificativa.
- Valor da linha sem XML = líquido exato da linha do pedido proporcional ao recebido (arredondamento acumulado; parciais somam exatamente o total).
- Cancelamento e registro de envio de pedido de uma solicitação disputam a mesma vaga de decisão da aprovação (só um vence; o perdedor relê).
- Cotação: rascunho reaproveitado é sempre ressincronizado (itens, condição, data).

##### Risco residual (compras)
- Confirmação de recebimento (aprovado → parcial) e revisão de pedido (→ em análise) ainda não disputam a vaga da decisão; uma revogação concorrente pode sobrescrever o estado do pedido (janela estreita).

#### Financeiro (rodada 2)
- Título com parcela renegociada em título de renegociação vigente não é cancelado: desfaça antes a renegociação. Cancelamento em cascata (somente renegociações sem recebimento) é usado apenas ao extinguir a dívida de origem (cancelamento da venda).
- Desfazer renegociação cujo título original está cancelado apenas cancela o título novo.
- Competência: abatimento por devolução reduz a receita na data do abatimento, na categoria do título, em linha própria “Devoluções (abatimento)”; abatimento de título cancelado não conta.
- “Recebido” = principal das baixas ativas; o abatido por devolução aparece à parte (não é desconto); exportação de contas a receber tem coluna “Abatido (devolução)”.
- Juros da condição valem só em títulos manuais; vendas e compras não os aplicam e o cadastro avisa explicitamente.
- Conflitos de concorrência (renegociação × cancelamento) respondem com mensagem de negócio (“alterado/cancelado por outra operação”).

#### Estoque (rodada 2)
- A reserva de estoque é serializada com os movimentos pela sequência do saldo; saídas manuais, ajustes de saída e perdas conferem no commit (limite atômico) que o reservado não passa do físico resultante. Vendas continuam podendo consumir o reservado.
- Cada reserva é encerrada (liberada ou consumida) uma única vez (marcador determinístico).
- Expedição × cancelamento simultâneos: o cancelamento prevalece; o que saiu volta à origem e a transferência nunca fica “em trânsito” sobre um cancelamento. Repetir o cancelamento conclui o que ficou pendente.
- /produtos e a exportação de produtos mostram só as filiais permitidas ao usuário.


## 19. Regras consolidadas na rodada final (revisão das correções) [Decisão]

Quando conflitam com as seções anteriores, estas prevalecem.

#### Administração e relatórios (rodada 3)
- A restrição de filiais é uma lista única e literal para todas as empresas do usuário. Quem não administra usuários em todas as empresas do alvo não inclui restrição em quem não tem e não remove a de quem tem; com restrição, empresa sem filial marcada fica sem acesso (nunca ampliação silenciosa) e desmarcar todas as filiais de uma empresa em que o usuário tinha acesso é recusado com pedido de escolha explícita.
- Quebra por meio de pagamento: a parte da devolução coberta por desconto concedido na baixa fica em linha própria (“coberta por desconto concedido no recebimento”) e não conta como reembolso.
- Detalhamento de abatimentos da competência: a coluna “Abatido” mostra só o valor do período (o total histórico fica à parte).

#### Vendas e caixa (rodada 3)
- Conferência cega — recontagem: se o previsto mudar depois da contagem, exige-se nova contagem, mas a diferença já revelada (por meio de pagamento) não pode ser apagada. Com D = diferença que vale da contagem anterior e N = diferença da nova contagem: vale N se D = 0, ou se N tem o mesmo sinal de D e é maior ou igual em valor absoluto; caso contrário mantém-se D (contado que vale = previsto atual + D, mínimo 0; o valor informado fica registrado). Se qualquer contagem da versão revelou diferença, o fechamento fica com divergência e exige justificativa. O recolhimento é limitado ao menor entre o contado que vale e o informado na última contagem.
- Valores ocultos até a contagem cega também no histórico de vendas filtrado pela sessão (tela e CSV), na coluna Total da aba de vendas da sessão e na soma de suprimentos/sangrias; somas de sessões informam quantas sessões ocultas ficaram de fora.
- “Pendente no Financeiro” da venda cancelada é recalculado pela situação atual dos títulos (some quando o título é cancelado).

#### Fiscal e integrações (rodada 3)
- Reivindicação de envio fiscal vale 5 min: “em andamento” vencida ou “falhou” é retomada por um único processo (um registro de retomada por episódio); retomada que trava além da validade e o estado antigo “abandonada” consomem a tentativa; carimbos inválidos ou no futuro contam como vencidos.
- A tarefa `fiscal.transmit` aguarda o mesmo detentor por no máximo 15 min (reagenda a cada 60 s); depois para, alerta no documento e orienta “Retransmitir”.
- Núcleo: qualquer tarefa que se reagenda sozinha tem limite geral de 200 execuções; depois segue o caminho de falha (retentativas com recuo até “morta”, com notificação).
- Credencial salva sem vínculo não tem vínculo: o nome padrão da variável é só sugestão até o primeiro salvamento (tela e execução).
- Registros de inutilização não contam como pendentes/rejeitados na fila da NFC-e; aparecem à parte com a orientação de repetir a inutilização.

#### Compras (rodada 3)
- Frete do pedido é cobrado uma vez, pelo primeiro recebimento sem XML que confirmar a cobrança; o marcador é gravado na passagem para “confirmando” (rascunho não reserva). Entrega parcial confirmada sem o frete não impede o próximo recebimento de assumi-lo (a conclusão é interrompida uma vez para revisão). O frete conta como cobrado quando há recebimento de XML do pedido ou recebimento sem XML confirmado com encargos informados > 0. Desvincular o pedido ou cancelar o recebimento libera o marcador.
- Revogação da aprovação é recusada quando há recebimento em conferência, em confirmação ou confirmado; a conclusão do recebimento disputa a vaga de decisão da solicitação.
- Cancelamento e revisão do pedido são recusados com recebimento em confirmação (inclusive confirmação interrompida).

#### Riscos residuais conhecidos
- Ver `docs/pendencias-externas.md` (seção “Riscos residuais conhecidos”).

## 20. Desempenho e experiência de navegação [Decisão]

- **Medição (06/10/2026, produção):** cada consulta ao Appwrite Cloud (região fra, função Vercel fra1) levou de 36 a 98 ms (≈70 ms). Antes das otimizações, uma navegação por 12 telas fazia 314 consultas (13 a 45 por tela) e cada tela disparava ~28 requisições de pré-carga em segundo plano.
- **Memória por requisição** (`src/lib/db/read-cache.ts`): durante a montagem de uma tela, a mesma consulta (tabela + filtros) vai ao banco uma única vez. Qualquer gravação limpa a memória. Fora da renderização (ações, tarefas, scripts, testes) nada é memorizado por requisição. Resultado: 314 → ~190 consultas na mesma navegação.
- **Memória curta entre requisições — 15 s por instância** para `companies`, `branches`, `roles`, `settings` e `payment_methods`. Na mesma instância, a gravação invalida na hora; em outra instância a alteração pode levar até 15 s para aparecer (ex.: perfil de permissão alterado, filial inativada, parâmetro mudado). Tabelas com contadores, saldos ou estado operacional (terminais, depósitos, estoque, caixa, títulos) **não** entram nessa memória.
- **Pré-carga só na intenção** (`src/components/ui/link.tsx`): links pré-carregam ao passar o mouse, tocar ou focar, e não mais todos os links visíveis do menu e das tabelas.
- **Gráficos sob demanda** (`src/components/charts/lazy.tsx`): a biblioteca de gráficos (~120 KB) carrega depois da página; painel inicial de 227 KB para 110 KB de JavaScript.
- **Retorno visual imediato:** botões com relevo e indicador de carregamento, barra de progresso global (`src/components/ui/nav-progress.tsx`) e tela "Carregando…" entre páginas (`src/app/(app)/loading.tsx`).
- **Diagnóstico:** `STORE_TRACE=1` registra cada leitura com a duração (`[store] list users 70ms`) nos logs; deixe `0` em operação normal.
- **Limite estrutural (até 11/2026, no Appwrite):** o banco (Appwrite fra) e o servidor (Vercel fra1) ficavam na Europa; quem acessa do Brasil somava ~200 ms de ida e volta por navegação. O Appwrite Cloud não oferece região no Brasil; mover só o servidor para São Paulo pioraria (cada consulta cruzaria o oceano). **Resolvido na virada para o Postgres (§48):** banco e funções ficam em São Paulo — 2 ms por consulta, medidos em 12/11/2026.

## 21. Gestão contábil — fase 0 (escritório, carteira e vínculo) [Decisão]

- **Escritório = empresa do tipo `accounting`** (`companies.kind`). Convive com empresas operacionais (`retail`, padrão quando o campo está ausente) na mesma instalação; vários escritórios não se enxergam (isolamento por `companyId`, como qualquer empresa). O tipo é definido na criação e não muda. Um escritório nasce enxuto: unidade matriz, perfis próprios (`firm_admin`, `firm_manager`, `firm_analyst`, `firm_finance`), departamentos padrão (fiscal, contábil, pessoal, societário, BPO), contas caixa/banco, meios de recebimento (Pix, boleto, transferência, dinheiro), condições e categorias de honorários — sem depósitos, tabela de preço, unidades nem meios de PDV. Menu e painel são os do escritório (`navFor(kind)`, `/dashboard` → `/contabil`).
- **Cliente contábil é um cadastro próprio** (`accounting_clients`), PF ou PJ, do escritório — não é a empresa operacional do ERP. CPF/CNPJ único por escritório (outro escritório pode ter o mesmo CNPJ na carteira dele). Código sequencial `C0001` por escritório. Situações: implantação → ativo → em encerramento → encerrado (encerrar exige motivo; cliente vinculado não encerra antes de desfazer o vínculo; encerrado pode voltar a ativo). Serviços contratados são uma lista do catálogo fixo (contabilidade, fiscal, DP, societário, consultoria, IRPF, BPO, certidões) — contratos e honorários vêm na fase 2.
- **Regime tributário com vigência**: o cadastro guarda o regime atual; mudanças só pelo histórico (`accounting_client_regimes`): a vigência anterior é encerrada na véspera e a nova começa na data informada; vigência futura não altera o regime atual até a data; a edição do cadastro nunca sobrescreve regime nem situação. `regimeAt(cliente, data)` responde o regime vigente numa data.
- **Pessoas**: sócios (participação em pontos-base, soma ≤ 100% entre os ativos, um principal por tipo), representante legal, procurador e contatos. **Estabelecimentos**: só PJ; filial precisa ter a mesma raiz do CNPJ do cliente e não pode repetir CNPJ.
- **Equipe e carteira**: departamentos (com gestor e membros) e responsáveis por cliente (titular/substituto por departamento ou geral; um único titular por departamento — o anterior vira substituto). **Visibilidade**: quem tem "Ver toda a carteira" (ou é administrador) vê tudo; os demais veem só os clientes em que são responsável geral, titular/substituto, ou cujo departamento atribuído tem o usuário como gestor. A restrição vale para listas, detalhes e caixa de entrada.
- **Vínculo com a empresa do ERP exige consentimento das duas partes**: o escritório emite um código de vínculo (10 caracteres, válido por 30 dias, só o hash é guardado); o administrador da empresa no ERP (operação "Configurar integrações") informa o código em Integrações → Área da contabilidade. O aceite exige CNPJ coincidente (quando ambos existem), código não usado e não expirado, e a empresa não pode estar vinculada a outro escritório. Qualquer lado desfaz o vínculo; entregas já recebidas permanecem; um novo vínculo exige novo código.
- **Leitura da empresa vinculada é somente consulta**: o escritório lê a situação fiscal (documentos por mês, obrigações, certificados, pacotes, documentos parados) por um Store restrito à empresa vinculada e **somente leitura** (`ReadOnlyStore`): qualquer gravação é recusada. Sem vínculo ativo não há leitura.
- **Entrega automática**: quando a empresa vinculada gera o pacote mensal (manual ou pela rotina), uma **entrega** é registrada na caixa de entrada do escritório (idempotente por cliente + arquivo) e os usuários do escritório com o módulo são notificados. Sem e-mail da contabilidade, a entrega na caixa de entrada conta como envio do pacote e conclui a obrigação "Entrega de XML" da competência (pacote do mês inteiro). O escritório baixa o arquivo pela entrega (auditado); outro escritório nunca o vê. Salvar a configuração da integração não apaga o vínculo.
- **Telas do escritório** (`/contabil`): painel da carteira, clientes (lista com 9 filtros e exportação; cadastro com consulta de CNPJ; 360° em abas: resumo, pessoas, estabelecimentos, regime, responsáveis, fiscal, entregas, histórico), grupos, departamentos e equipe, caixa de entrada (conferir/reabrir, exportação, download auditado). Filtro "Responsável" na carteira considera responsável geral **ou** atribuição ativa (titular/substituto); "Sem responsável" = nenhum dos dois, mesma régua do painel; "Sem grupo" filtra clientes sem grupo. Consultar CNPJ exige apenas ver o módulo (dados públicos). Reconsultar o CNPJ na edição atualiza a situação na Receita e a fonte/data da consulta. Mensagens de situação usam os rótulos em português, nunca o código interno. Do lado da empresa, o cartão "Escritório contábil no Intercert" em Integrações → Contabilidade aceita o código (espaços e minúsculas são normalizados), mostra o escritório vinculado e o histórico do vínculo.
- **Erros de duplicidade e de registro inexistente** são reconhecidos pelo nome da classe além do `instanceof` (`isConflict`/`isNotFound`): em desenvolvimento o store é um singleton em `globalThis` criado por outro grafo de módulos, e o `instanceof` falhava mostrando o erro técnico no lugar da mensagem da regra.
- **Página "não encontrado" da área autenticada** (`src/app/(app)/not-found.tsx`) em português, com retorno ao painel; a resposta chega com HTTP 200 porque o shell é transmitido antes do `notFound()` (comportamento do framework com `loading.tsx`).
- **Demonstração**: o escritório recebe dois pacotes da loja — o fechamento do mês anterior (conclui a obrigação "Entrega de XML") e uma parcial do mês corrente, onde estão as notas da demonstração (emitidas no dia da carga).
- **Correções aproveitadas**: `simples_excesso` passou a ser aceito também na configuração fiscal (enumeração única de regimes).
- **Fora da fase 0** (registrado em `docs/analise-gestao-contabil.md`): comercial/propostas, contratos e honorários recorrentes, processos/tarefas e revisão, obrigações da carteira, regularidade/certidões/procurações, documentos e solicitações, atendimento com SLA, portal do cliente, horas/rentabilidade, BPO, migração, IA, identidade INTEROS (sem arquivos de marca no projeto).

## 22. Certificados digitais dos clientes (Tela 67 do Portal do Contador) [Decisão]

Fonte: `docs/referencia/Intercert_ERP_Tela_67_Certificados_Digitais_Comentada.pdf` (guia visual comentado, 13 páginas). A prévia do documento é simulada; aqui cada etapa é uma ação real de quem responde por ela.

- **Três atores.** Escritório (operação `accounting.certificates`: abre a solicitação, envia/reenvia a cobrança, pede a emissão, registra a autorização do titular quando o cliente não usa o ERP, baixa o certificado); **equipe de certificação Intercert** (operação `certification.operate`; administradores da plataforma a têm por padrão e ela pode ser delegada a um perfil): confirma o pagamento com a referência da transação, agenda/reagenda/aprova/recusa a validação do titular (ICP-Brasil, presencial ou vídeo), registra a emissão (arquivo .pfx) ou a falha, mantém o catálogo e as instruções de pagamento; **titular** (empresa vinculada no ERP, operação `admin.integrations`): autoriza o escritório a acompanhar e solicitar certificados e, por solicitação, a baixar o arquivo. A permissão de acompanhamento é independente do vínculo fiscal: sem ela, o escritório vê o aviso e prepara o pedido de acesso (notificação aos administradores da empresa). Cliente sem ERP não depende dessa autorização; o download exige a autorização registrada pelo escritório com descrição (≥ 10 caracteres) e evidência opcional.
- **Protocolo** `CERT-0001` sequencial por escritório; uma solicitação em atendimento por cliente (a tela direciona ao atendimento existente). Etapas: aguardando pagamento → validação do titular → pronto para emitir → emissão em andamento → (falha na emissão → nova tentativa, mesmo protocolo, **sem nova cobrança**) → aguardando autorização / pronto para baixar → download realizado. Cancelamento só enquanto não paga, com motivo; fica no histórico e bloqueia o resto. "Cobrança vencida" é um alerta dentro de "aguardando pagamento": reenviar exige atualizar o vencimento; a confirmação do pagamento continua possível.
- **Cobrança é da Intercert, separada da mensalidade do ERP**, pagamento único. Produto e valor vêm do catálogo da plataforma (padrão e-CNPJ A1 · 12 meses; valor editável por solicitação). Envio por e-mail é real pelo canal do escritório (falha não conta como envio); WhatsApp/telefone/outro são **envios manuais identificados** (texto pronto para copiar; o sistema registra quem, quando, canal e destinatário). A mensagem inclui as instruções de pagamento configuradas e, quando houver base configurada, o link `base/<protocolo>`; o gateway com confirmação automática é pendência externa — até lá a confirmação é feita pela equipe com a referência.
- **Emissão**: o arquivo .pfx/.p12 é obrigatório; com a senha (usada só na leitura, nunca gravada) o sistema lê validade, série e emissor e confere o CNPJ do titular contra a solicitação; sem senha, a validade é informada. O certificado emitido entra em `accounting_certificates` (origem "emitido") e desativa o anterior da renovação; o anterior permanece no histórico com as datas originais.
- **Download protegido**: só pela solicitação (`POST /api/certificados/<id>`), com **confirmação da senha do usuário** (sessão temporária criada e encerrada; nenhuma sessão fica aberta), contado e registrado (autor, momento, lado). A rota genérica de arquivos recusa o certificado emitido. A senha do certificado não existe no sistema nem nas mensagens. O titular baixa pela integração com `fiscal.configure`; o escritório, só com a autorização.
- **Validades e renovações**: certificados conhecidos = emitidos aqui + informados pelo escritório + A1 de emissão fiscal da empresa vinculada (só com a autorização de acompanhamento). Vence em até 30 dias ou vencido = atenção; renovação abre nova solicitação apontando o anterior. Rotina diária `accounting.certificates`: alerta ao responsável do cliente (ou a quem vê a carteira) por certificado vencido/≤ 7/≤ 30 dias e por cobrança vencida.
- **Histórico** do protocolo = auditoria da empresa do escritório (`certificate_request:<id>`): a equipe e o titular escrevem lá com o papel identificado ("Equipe de certificação", "Empresa vinculada"); o titular também recebe os eventos no histórico da integração.
- **Fora deste documento** (não implementado): itens do menu da prévia que não existem — Clientes e licenças, Minhas comissões, Análise e BPO — e a integração real com a certificadora/InterSuite (a fila da equipe é o ponto de troca para um conector futuro).


## 23. Devolução a fornecedor pelo recebimento (COM-11, Fase 3) [Decisão]

Evolução da NF-e de devolução (origem nova `receipt` em `loadOrigin`, `src/domain/fiscal/nfe.ts`; regras em `src/domain/supplier-returns.ts`). A origem por pedido de compra (`purchase_order`) continua igual (sem abatimento automático). Parâmetro `feature.devolucaoFornecedor` (padrão **ligado**): desligado, some o atalho "Devolver ao fornecedor" do recebimento e a origem `receipt` fica bloqueada.

- **Quando**: só recebimento **confirmado**, emitida pela filial do recebimento (operação `fiscal.issue`). Várias NF-e por recebimento (devoluções parciais sucessivas), mas **uma em andamento por vez** (rascunho/pendente/rejeitada é reaproveitada; na fila/processando/erro bloqueia a próxima). Referência determinística `nfe-receipt-<id>` e `-r<n>` a cada nova emissão (autorizadas e encerradas avançam a geração).
- **Quantidade**: devolvível por item = recebido − devolvido em NF-e de devolução **ativas** do recebimento (autorizadas ou em andamento). Canceladas, descartadas, denegadas e inutilizadas liberam a quantidade. Acima do restante → recusa (`over_return`), também na pré-visualização. Devoluções pelo pedido de compra não entram nessa conta.
- **Valores (servidor)**: por item, proporcionais à linha do recebimento — produtos (`lineValue`, o valor da linha da NF-e de entrada), desconto, frete e outras despesas (IPI/ST/seguro) rateados — `total × qtd ÷ recebido` (meio para cima); a devolução do **restante** do item fecha os centavos (total da linha − já devolvido). Preço unitário da NF-e = custo unitário da conferência; a diferença de arredondamento entre `qtd × preço` e o valor proporcional vai para o desconto do item (sobra) ou para outras despesas (falta), de modo que **total da NF-e = valor devolvido**. O formulário só escolhe itens e quantidades (e CFOP/CST/grupo/descrição); preços, desconto, frete, outras despesas, destinatário (fornecedor) e chave referenciada (chave da NF-e de entrada) vêm do recebimento.
- **CFOP** (validar com a contabilidade): CFOP de entrada do item quando houver (x101→x201, x102→x202, x401→x410, x403→x411); senão CFOP de entrada do recebimento x401/x403/x101; senão CFOP de saída do fornecedor com ST (x401, x402, x403, x404, x405) → x411; demais → x202. Prefixo 5 (mesma UF) ou 6 (fornecedor de outra UF). Sobreponível no passo Tributação.
- **Efeitos na AUTORIZAÇÃO** (também em simulação — mesmo `applyDocumentEffects` das demais NF-e): (1) estoque, se marcado (padrão = o recebimento deu entrada): saída tipo **"Saída por devolução ao fornecedor"** (`supplier_return`) pelo custo médio vigente, idempotente por item; (2) **abatimento no contas a pagar** do título gerado pelo recebimento.
- **Regra de abatimento escolhida: da ÚLTIMA parcela em aberto para a PRIMEIRA** (mesma regra da devolução de venda a prazo, §18) — o fornecedor continua recebendo as parcelas mais próximas e o crédito consome o fim do parcelamento. É uma baixa do tipo "abatimento" (sem lançamento em conta; principal = desconto = valor abatido; `methodKind = supplier_return`), na sequência da parcela (concorrência segura com pagamentos).
- **Título já pago**: o que exceder o saldo em aberto vira **título a receber do fornecedor** (origem `supplier_return`, parte = fornecedor, vencimento na data, mesma categoria/centro de custo do título a pagar), limitado ao **efetivamente pago** (principal − desconto das baixas) e ainda não creditado por outras devoluções do mesmo título. Não havia conceito de crédito/adiantamento de fornecedor; o título a receber é cobrado ou compensado pelo Financeiro. Excedente sem título em aberto nem pagamento (ex.: título cancelado) não gera efeito financeiro e notifica quem baixa títulos. Recebimento sem título a pagar: sem abatimento.
- **Uma única vez**: o marcador `operations` `supret-abate` (id determinístico pelo documento) é gravado na **mesma transação** das baixas de abatimento e do crédito; retentativas (consulta repetida, falha após autorizar) devolvem o resultado gravado.
- **Cancelamento da NF-e** (efeitos com `reversedAt`): estoque volta com o tipo "Estorno de devolução ao fornecedor" (`supplier_return_cancel`) pelo custo com que saiu; baixas de abatimento são estornadas (registro "estorno", parcelas voltam ao saldo, título recalculado) numa transação que marca o marcador como "reversed"; o crédito com o fornecedor é cancelado (com baixa → não cancela e notifica). Parcela/título cancelado depois do abatimento não é reaberto (registrado no histórico do documento).
- **Relatórios**: competência — abatimento de título a pagar reduz a **despesa** da categoria do título na data do abatimento (linha "Devoluções (abatimento)"); contas a pagar — "Pago" sem o abatido, coluna "Abatido (devolução)" como no a receber.
- **Recebimento**: botão "Devolver ao fornecedor" (recebimento concluído, `fiscal.issue`, filial do recebimento, parâmetro ligado) e cartão "Devoluções ao fornecedor" com recebido × devolvido × em andamento × restante por item e as NF-e emitidas.

## 24. Fase 3 — precificação após a entrada, alteração em massa e etiquetas [Decisão]

- **Motor único de reajuste de preço** (`src/domain/price-adjust.ts`), usado pela precificação após a entrada (COM-07) e pela alteração em massa (CAD-18). Regras: margem-alvo (preço = custo ÷ (1 − margem)), markup (custo × (1 + markup)), % sobre o preço atual, valor fixo e "manter a margem atual" (margem do preço atual sobre o custo **anterior** aplicada ao custo novo; sem preço ou margem válida, vale a margem padrão). Margem/markup exibidos continuam os de `priceMetrics` (§12) — o motor só faz o caminho inverso.
- **Arredondamento comercial** opcional: terminar em ,90, ,99 ou ,00, **para cima** por padrão (menor valor ≥ calculado com o final escolhido; ex.: 10,13 → 10,90; 10,95 → 11,90); "mais próximo" disponível na alteração em massa (empate para cima). Valor fixo nunca é arredondado.
- **Prévia obrigatória** e aplicação explícita linha a linha. Só o **preço geral** da tabela escolhida (sem filial e sem início de vigência) é alterado, pelo `savePrice` (histórico em `price_history` com motivo + auditoria do preço); preço por filial e vigências não são tocados. A linha só é gravada se o preço atual ainda for o da prévia (senão é ignorada: "o preço mudou desde a prévia"). Preço de atacado maior que o novo preço é erro da linha (não grava; os demais seguem). Preço abaixo do custo é permitido com aviso.
- **Lotes**: até 24 SKUs/produtos por transação (marcador + preço + até 2 linhas de histórico + auditoria ≤ 100 escritas — limite do Appwrite). Cada lote grava um marcador em `operations` (chave do envio + itens do lote) na mesma transação; repetir o envio devolve o mesmo resultado sem regravar. Lote com item inválido é refeito item a item. O trabalho inteiro fica em `operations` (`price.adjust` / `products.bulk_edit`) e numa auditoria-resumo (`price.bulk_adjust` / `product.bulk_edit`) com o motivo.
- **Precificação após a entrada** (`/compras/recebimentos/[id]/precificacao`, recebimento **confirmado**): custo novo = custo de entrada do recebimento (com frete/despesas rateados, ponderado quando o SKU aparece em mais de uma linha) + custos adicionais do SKU; custo anterior = o registrado no histórico pela confirmação (ids determinísticos), ou o custo atual quando não houve mudança. Parâmetros: `purchase.pricingMode` (padrão "manter a margem atual"), `pricing.defaultMarginBps` (padrão 30%; mesma chave usada no preço sugerido do produto cadastrado a partir da nota) e `purchase.priceEnding` (padrão sem arredondamento). Ao aplicar, o recebimento recebe `pricingStatus = "done"` (ausente = pendente); só itens do próprio recebimento podem ser precificados. Exige a operação **"Precificar após a entrada de mercadorias"** (`purchase.pricing`) e alterar produtos.
- **Alteração em massa** (`/produtos/alteracao-em-massa`): filtros iguais aos da lista de produtos (mesma consulta) + tabela de preço; até 500 SKUs na tela e 2.000 por aplicação. Campos cadastrais permitidos: categoria, marca, NCM (8 dígitos), grupo tributário, situação ativo/inativo e disponível no PDV — sempre pelos serviços da edição individual (`updateProduct`/`setProductStatus`, mesmas validações). Serviços são ignorados em NCM/grupo tributário; produto em rascunho não é ativado em massa. Exige **"Alterar produtos e preços em massa"** (`products.bulk_edit`) e alterar produtos. Não há "desfazer": o histórico de preços e a auditoria permitem rastrear e reverter manualmente.
- **Etiquetas** (`/produtos/etiquetas`, impressão por `?print=1`): modelos gôndola (64 × 34 mm, 21 por folha A4), adesiva (50 × 25 mm, rolo de 2 colunas) e folha A4 (3 × 10, tipo Pimaco 6180). Preço = resolução do PDV (tabela escolhida, filial do contexto, vigência do dia, sem atacado). Código de barras: EAN-13 quando o GTIN do SKU é um EAN-13 válido; senão Code 128 do GTIN ou do SKU (gerados em SVG, sem dependência). A partir do recebimento (`?recebimento=<id>`): uma etiqueta por unidade recebida (fração arredonda para cima). Até 2.000 etiquetas e 150 produtos por impressão; cada impressão é auditada.
- **Liga/desliga**: `feature.precificacaoEntrada`, `feature.alteracaoMassa` e `feature.etiquetas` (Parâmetros › Recursos), **ligados por padrão**; desligado, o menu e os atalhos somem e as rotas respondem como inexistentes. Perfis padrão Administrador e Gerente recebem as duas operações novas.

## 25. Fase 4 — inadimplência na venda (VEN-07) e cobrança pelo WhatsApp (PLA-27) [Decisão]

- **Inadimplente** = parcelas a receber do cliente em aberto/parciais vencidas há **mais** dias que a tolerância (`sales.overdueGraceDays`, padrão 5) cuja soma de saldos atinge o valor mínimo (`sales.overdueMinAmount`, padrão 0 = qualquer valor). Conta o saldo (principal em aberto): multa e juros continuam só sugeridos na baixa (`lateChargeParams`/`suggestLateCharges`, sem cálculo paralelo). Parcelas dentro da tolerância aparecem só como informação. Avaliação central em `src/domain/overdue.ts` (puro) e `src/domain/delinquency.ts` (parâmetros, consulta e liberação).
- **Política** `sales.overduePolicy` (empresa/filial): "não verificar", **"avisar" (padrão)**, "bloquear venda a prazo" (crediário/boleto; à vista livre) e "bloquear qualquer venda" ao cliente identificado (consumidor final não é avaliado). "Avisar" não muda o resultado de nenhuma venda: mostra o alerta no PDV e registra `sale.overdue_warning` quando uma venda a prazo é concluída para inadimplente. O limite de crédito (`customers.creditLimit`) continua independente e é conferido antes.
- **Bloqueio no servidor**: `finalizeSale` chama `checkSaleOverdue` depois de validar os pagamentos; sem liberação → erro `overdue_block` (nada é gravado). **Liberação** = motivo (≥ 5 caracteres) + operação especial **“Liberar venda para cliente inadimplente”** (`sale.overdue_override`; perfis padrão Administrador e Gerente), do próprio operador ou de quem autoriza com login/senha no terminal (mesma verificação do desconto; recusas ficam em `supervisor.denied`). A liberação é auditada (`sale.overdue_release`, com motivo, valores, política e quem liberou) depois do commit da venda; repetir a conclusão devolve a mesma venda sem novo registro.
- **PDV**: ao identificar o cliente, alerta com total vencido, dias de atraso, efeito da política e atalho “Receber parcelas vencidas” (`/financeiro/receber?party=<cliente>&state=overdue`, só para quem vê o Financeiro). Na tela de pagamento o bloqueio acompanha os meios escolhidos e pede a liberação antes de confirmar. Selo “Inadimplente” na busca de clientes e no cadastro do cliente.
- **Rotina diária** `finance.delinquency`: notificação (tipo “Títulos vencidos”, público do Financeiro) por cliente que atende aos critérios da política da empresa (ocorrência `delinquent:<cliente>`); resolvida quando deixa de atender, reaberta se voltar. A rotina `finance.due` passou a limpar só as ocorrências por parcela.
- **Modelos de cobrança** no parâmetro `collection.whatsappTemplates` (padrão embutido; tela Financeiro › Modelos de cobrança, permissão de alterar o Financeiro, alteração auditada): lembrete antes do vencimento, parcela vencida e renegociação, com `{cliente}`, `{valor}`, `{vencimento}`, `{dias_atraso}`, `{empresa}`, `{link_pix}`, `{parcela}`, `{documento}`. `{valor}` da parcela vencida = saldo + multa/juros sugeridos. `{link_pix}` = link/chave informado nos modelos ou, vazio, a chave Pix de uma conta financeira ativa (da filial, se houver); sem valor, a linha que usa a variável é omitida. Variável desconhecida fica como está.
- **“Cobrar no WhatsApp”** (detalhe do título a receber e aba Títulos do cliente; não em recebíveis de cartão): escolhe o modelo (sugestão: vencida → “vencido”, senão “lembrete”), confere telefone e texto e abre `wa.me/<55+DDD+número>?text=<mensagem codificada>` no WhatsApp do operador — sem API paga. Ao abrir, o contato é registrado no histórico do título com o mesmo registro do aviso de cobrança por e-mail (`title.collection_notice`, canal "whatsapp", modelo, número e texto). O registro diz que a conversa foi aberta, não que a mensagem foi entregue.
- **Liga/desliga**: `feature.inadimplencia` e `feature.cobrancaWhatsapp` (Parâmetros › Recursos), ligados por padrão. Desligado: nenhuma venda é avisada/bloqueada por atraso e a rotina não avisa; o botão e a tela de modelos somem e o registro do contato é recusado.

## 26. Fase 4 — recebimento de parcelas do crediário no PDV e fórmula do caixa (VEN-10) [Decisão]

**Mudança deliberada da fórmula do caixa (§5).** A partir desta fase, o dinheiro esperado passa a ser:

> **Dinheiro esperado = fundo + vendas em espécie (valor aplicado) + recebimentos de crediário em espécie (líquidos de estornos) + suprimentos − sangrias − devoluções em espécie.** O troco continua não deduzido de novo.

- Caixas **sem** recebimento de parcelas têm exatamente o mesmo resultado de antes (o termo novo é zero; `tests/baseline-calculos.test.ts` inalterado). Sessões antigas não mudam (não há movimento do tipo novo nelas).
- O recebimento **não é venda**: não entra em "Vendas", "Vendas em dinheiro", "Troco entregue" (`totals` do resumo), faturamento, CMV nem metas. Aparece em linha própria **"Recebimentos de crediário"** na sessão, nos movimentos, no fechamento e no relatório de caixa (resumo `receivables` de `sessionSummary`: total, dinheiro, lançamentos e por meio).
- **Meios não-dinheiro** (Pix, cartão, outros) entram no **previsto do próprio meio** (`byMethod`/`expectedOf`), como os das vendas — o fechamento confere-os junto (e a conferência de cartões/Pix passa a ser exigida quando houver recebimento nesses meios).
- **Conferência cega**: os valores dos recebimentos seguem a mesma ocultação dos recebimentos de venda em dinheiro até a contagem; um recebimento ou estorno depois da contagem invalida a contagem (o previsto mudou).

**Registro.** Cada parcela recebida = baixa do Financeiro (`finance.settleInstallment`, a mesma da tela Contas a receber — não há baixa própria do PDV) **+** movimento de caixa `type = "receivable"` (campo existente, valor novo) com `method` (meio) e `settlementId` (campo novo, opcional), **na mesma transação**. O recebimento (uma ou várias parcelas, inclusive de clientes distintos) é um registro em `operations` (`type = "pdv_receivable"`, id determinístico pela chave do formulário, número sequencial por empresa) com o plano das parcelas, valores, recebido e troco — base do recibo e do estorno.
- **Idempotência**: repetir a mesma chave devolve o mesmo recebimento e conclui parcelas pendentes; a baixa tem chave determinística por recebimento + parcela, e baixa e movimento nascem juntos (nunca há baixa sem movimento de caixa ou o contrário). Uma parcela já paga recusa novo recebimento (saldo). Se uma parcela falhar por regra de negócio no meio do recebimento (ex.: paga por outra operação no mesmo instante), o recebimento fica "parcial" com as parcelas concluídas e o operador é avisado para devolver a diferença.
- **Conta**: dinheiro → conta Caixa da filial (como as vendas em dinheiro); Pix/cartão/outros → a conta financeira vinculada ao meio de pagamento (meio sem conta não é oferecido). Cartão: a taxa do meio (`feeBps`) é lançada como tarifa da baixa (mesmo campo `fee` do Financeiro). Meios a prazo (crediário, boleto), vale e voucher não são aceitos. Recebível de cartão (`sale_card`) não aparece (liquidado só em Cartões).
- **Encargos**: multa e juros de atraso calculados no servidor no dia do recebimento por `lateChargeParams` + `suggestLateCharges` (mesma regra do Financeiro: multa única + juros simples pro rata dia, carência). Não são editáveis no PDV; quem precisar dispensá-los usa o desconto.
- **Desconto**: opcional, sobre o recebimento, rateado entre as parcelas pelo principal (maior resto), limitado ao saldo das parcelas. Limite = limite de desconto do operador (% do valor atualizado); acima, exige "Aprovar desconto acima do limite" (`sale.discount_over_limit`) — do próprio operador ou de um supervisor que informa login e senha no terminal (registrado no recebimento e na auditoria).
- **Caixa**: exige sessão aberta no terminal. Caixa aberto por outro operador segue o mesmo parâmetro da venda (`cash.operatorMismatch`: avisar — padrão, bloquear, permitir; supervisores de caixa sempre liberados); o aviso usa a mesma ocorrência da venda (um por sessão e operador).
- **Permissões**: "Receber parcelas do crediário no PDV" (`pdv.receive_installments`; perfis Caixa, Gerente e Administrador) e "Estornar recebimento de parcelas no PDV" (`pdv.reverse_receipt`; Gerente e Administrador — o caixa estorna com login e senha de um supervisor).

**Estorno no PDV.** Somente com a **mesma sessão de caixa ainda aberta** (o valor sai da mesma gaveta). Para cada parcela: `finance.reverseSettlement` (recompõe saldo, juros/multa/desconto da parcela e o título; lançamento inverso na conta) **+** movimento de caixa inverso (`type = "receivable"`, valor negativo, mesmo `settlementId`) na mesma transação. Idempotente (repetir não estorna duas vezes). O estorno pelo Financeiro de uma baixa recebida no PDV é **recusado enquanto o caixa do recebimento estiver aberto** (deve ser feito no PDV); com o caixa já fechado, o estorno é feito no Financeiro (o caixa fechado não é alterado; a saída de dinheiro, se houver, é registrada no caixa atual por sangria).

**Recibo.** `/caixa/recebimentos/[id]` (80 mm, padrão `?print=1`), agrupado por cliente, com principal, multa + juros, desconto, total, forma, recebido e troco; estornado aparece marcado. O recibo por título continua em Financeiro → Contas a receber → Recibo (link a partir do recibo do PDV para quem acessa o Financeiro).

**Liga/desliga.** `feature.recebimentoPdv` (Parâmetros › Recursos), **ligado por padrão** (aditivo). Desligado: a ação "Receber parcelas" (F9) some do PDV e nenhum recebimento novo é registrado (nenhum movimento do tipo novo); estornos de recebimentos já feitos continuam possíveis.

## 27. Fase 4 — baixa em lote, carnê e vencimento em dia útil [Decisão]

- **Baixa em lote (FIN-02)** em `/financeiro/receber` e `/financeiro/pagar` (coluna "Seleção" + "Baixar selecionadas"; seleção por página): cada parcela é baixada pelo **saldo integral** com data, conta e forma únicas do envio; multa e juros **sugeridos** (mesma fórmula do §13, `suggestLateCharges`, parâmetros da filial do contexto) são opcionais — padrão marcado no receber e desmarcado no pagar. Desconto, tarifa e baixa parcial continuam pela baixa individual do título. Prévia obrigatória com total por parcela; parcelas fora da regra (outro tipo, quitada, cancelada, renegociada, recebível de cartão, conta a pagar **não autorizada** — a autorização continua obrigatória, sem atalho por permissão) ficam fora com o motivo.
- A aplicação usa a mesma `settleInstallment` (lançamento em conta + baixa + parcela + saldo do título na mesma transação) em lotes de até **19 parcelas por transação** (marcador do lote + 5 escritas por parcela ≤ 100 — limite do Appwrite), pelo motor `runIdempotentBatches` da Fase 3: lote recusado é refeito parcela a parcela, isolando a que falhou (ex.: baixada por outra operação entre a prévia e a gravação); nunca fica lançamento sem baixa. A sequência da conta é compartilhada entre as baixas da mesma transação. Idempotência pela **chave do envio + parcela** (`lot:<chave>:<parcela>`): reenviar devolve o mesmo resultado; outro envio das mesmas parcelas é recusado por parcela ("já recebida/paga"). Até 300 parcelas por envio. Exige **"Baixar títulos"** (`finance.settle`), alterar no Financeiro e filial definida. Registro: `operations` (`finance.settle_batch`, com o resultado), auditoria de cada baixa no histórico do título e auditoria-resumo `settlement.batch` (baixadas, total, falhas com motivo).
- **Carnê (FIN-06)** em `/financeiro/receber/[id]/carne` (`?print=1` abre a impressão; `?abertas=1` só parcelas em aberto): uma lâmina por parcela ativa (canceladas/renegociadas não entram; quitadas saem marcadas "QUITADA"), **3 por folha A4**, com canhoto (via da loja) e via do cliente: empresa (filial do título), cliente, título/parcela, nº do documento = "seu número" da cobrança (`título/parcela`), nosso número quando houver, vencimento, valor (saldo, se parcial) e instruções com multa e juros **informativos** pelos parâmetros de atraso (multa em R$ e juros por dia). Pix: se alguma conta financeira ativa tem **chave Pix**, cada lâmina em aberto traz o QR Code e o "copia e cola" **estático** (BR Code montado localmente com o saldo; sem integração nem confirmação automática — a baixa continua manual/conciliação). Atalhos: título a receber, lista de contas a receber (por parcela em aberto), venda a prazo (detalhe e conclusão). Acesso: Financeiro, ou Vendas quando o título é de venda a prazo. Impressões são auditadas.
- **Vencimento em dia não útil (FIN-26)**: parâmetro `finance.dueDateNonBusinessDay` (Parâmetros › Financeiro), **padrão "manter"** (nada muda). Com "próximo dia útil", vencimentos gerados por condição de pagamento na **venda a prazo do PDV** (crediário/boleto, inclusive a prévia da tela de pagamento) e no **lançamento manual de títulos** que caiam em sábado, domingo ou feriado nacional de data fixa (01/01, 21/04, 01/05, 07/09, 12/10, 02/11, 15/11, 20/11 a partir de 2024, 25/12 — `src/lib/business-days.ts`) vão para o próximo dia útil. Feriados móveis, estaduais e municipais não entram. Parcelas existentes, títulos de compras (recebimento/XML), de documentos fiscais e recebíveis de cartão não são ajustados.
- **Liga/desliga**: `feature.baixaLote` e `feature.carne` (Parâmetros › Recursos), **ligados por padrão**; desligados, a seleção/os atalhos somem, a rota do carnê responde como inexistente e as ações recusam.

## 28. Fase 5 — vendedores, comissões e metas por vendedor [Decisão]

**Vendedor sem acesso ao sistema (CAD-05).** Não há tabela de vendedores (ver `docs/evolucao/05-nao-duplicar.md` §2.2): vendedor é um registro de `users`. O vendedor externo/representante é um usuário com `loginDisabled = true` (campo novo, opcional), **sem perfil, senha ou convite**, vinculado só à empresa em uso. Escolha: reaproveitar `users` mantém `carts.sellerId`/`sales.sellerId`/`customers.sellerId` e a validação do vendedor no PDV sem nenhuma mudança e evita uma segunda lista de pessoas.
- **Login sempre recusado**: `loginBlockReason` (tela de login) e a resolução da sessão recusam `loginDisabled`, mesmo que alguém crie uma credencial para o e-mail.
- **E-mail opcional**: sem e-mail, grava-se um endereço interno reservado `vendedor.<id>@sem-acesso.invalid` (domínio `.invalid` — RFC 2606, nunca entregável) apenas para manter a unicidade do campo obrigatório; ele não aparece na tela.
- Cadastro em **Vendas › Vendedores** (`/vendas/vendedores`), não em Administração › Usuários (que deixa de listá-los e recusa editar, suspender, redefinir senha ou reenviar convite a eles). Inativar o vendedor sem acesso tira-o do seletor do PDV; vendas e comissões passadas ficam.
- **Percentuais**: `users.commissionBps` (geral) e `users.commissionByCategory` (json `{ categoria: bps }`, substitui o geral nos itens da categoria do produto), para vendedores sem acesso e também para usuários do sistema que vendem (destes, só os percentuais são editados em Vendedores).
- **Seletor do PDV**: usuários ativos da empresa e vendedores sem acesso ativos (o vendedor já escolhido na venda em edição continua listado).
- **Vendedor efetivo da venda**: o informado no PDV; sem vendedor, o **operador** da venda (mesma exibição da tela da venda). Vale para comissões e metas por vendedor. Quem não tem percentual (ex.: operador de caixa) gera comissão zero e não aparece na apuração.

**Comissões (VEN-05)** — `src/domain/commissions.ts`, tela `/vendas/comissoes`. Parâmetro `commission.base` (Vendas e PDV, empresa/filial; a tela permite apurar pelo outro critério):
- **"invoiced" — venda faturada (padrão)**: na data da venda concluída, base = valor líquido dos itens = bruto − descontos (do item e rateio do desconto global), **sem acréscimos**; juros de parcelamento e frete não fazem parte da venda (ficam no título). Comissão do item = base × percentual (categoria do produto ou geral), arredondada por item. **Devolução** com movimento no período abate a comissão do item devolvido **na proporção da quantidade devolvida** (base do item × qtd devolvida ÷ qtd vendida), na data da devolução — inclusive de venda de período anterior.
- **"received" — valor recebido**: a comissão integral da venda (calculada como acima) é reconhecida na proporção do que entrou: pagamentos à vista (dinheiro, Pix, cartão, vale, outros) na data da venda; a prazo (crediário/boleto), o **principal** das baixas ativas do título da venda e das renegociações dele com data no período, limitado ao total da venda (juros/multa da baixa não geram comissão). Devolução no período abate a comissão da parte **reembolsada/creditada** ao cliente (`returns.compensatedAmount`); o que foi abatido do título deixa de ser recebido e simplesmente não gera comissão.
- **Venda cancelada não conta**. Se já estava em um fechamento vigente, o período do cancelamento recebe o **estorno** (comissão negativa igual ao que foi fechado daquela venda).
- **Eventos com chave**: cada venda, devolução, recebimento e estorno tem chave própria; o que já está em fechamento vigente aparece como "já fechado" e não é somado de novo, mesmo com períodos sobrepostos ou outro recorte de filial. Trocar o critério entre fechamentos pode duplicar ou omitir eventos: uma venda já fechada em um critério fica fora da apuração pelo outro ("fechada no outro critério") — troque o parâmetro na virada de um período fechado.
- **Percentual vigente na apuração**: alterar o percentual muda as apurações seguintes; o fechamento grava o percentual usado em cada linha.
- **Fechamento** = `finance.createTitle` (conta a pagar, origem `commission`, favorecido = vendedor, categoria financeira de despesa cujo nome contém "Comiss", se existir; aprovação de pagamento como qualquer conta a pagar), com a memória de cálculo em `titles.commissionDetail` (json novo: critério, período, filial, percentuais e as linhas), gravada na **mesma transação** do título. Idempotente por **período + filial + vendedor** (`originId` determinístico; chave `commission:<originId>:<n>`): confirmações concorrentes devolvem o mesmo título; com fechamento vigente do mesmo recorte, novo fechamento é recusado. Saldo ≤ 0 não fecha (amplie o período para compensar devoluções/estornos).
- **Reabertura** só cancelando o título (`finance.cancelTitle`) enquanto ele estiver **em aberto e sem baixa**; os eventos voltam à apuração e um novo fechamento gera outro título.
- **Permissão** "Vendedores e comissões" (`sales.commissions`; Administrador e Gerente) para ver a apuração, fechar, reabrir, cadastrar vendedores e percentuais; a tela também exige ver Vendas. Relatório imprimível (`?print=1`, A4) e CSV (`/api/export/sales-commissions`, com "Exportar dados").
- **Liga/desliga**: `feature.comissoes` (Parâmetros › Recursos), **ligado por padrão**; desligado, a tela e o menu somem e as ações recusam. Títulos já gerados continuam no Financeiro.

**Metas por vendedor (VEN-06).** `goals.sellerId` (novo, opcional) na mesma tela `/dashboard/metas` (filtro "Vendedor" e coluna própria). Uma meta por (filial ou empresa, vendedor, mês, métrica); metas sem vendedor mantêm a chave e os ids de antes. Realizado = mesmo serviço de métricas (`loadFacts`/`totalsOf`) só com as vendas do vendedor efetivo (e as devoluções delas, na data do movimento). **Projeção** (todas as metas): receita e nº de vendas = realizado ÷ dias decorridos × dias do mês; ticket = o próprio realizado. Copiar metas do mês anterior copia também as de vendedor. A exportação de metas ganhou as colunas Vendedor e Projeção.

**Vendedor por item (VEN-12)**: não implementado nesta fase (pendência) — o vendedor continua por venda.

## 29. Fase 5 — documento comercial de venda: orçamento, pedido, faturamento no PDV e em NF-e (VEN-01, VEN-02, PDV-12, FIS-05, CAD-03) [Decisão]

- **Um único documento** (`sales_documents` + `sales_document_items`, serviço `src/domain/sales-documents.ts`) com `type = "quote"` (orçamento) ou `"order"` (pedido). Numeração por empresa e tipo (`counters`, chave `sales_document:<tipo>:<empresa>`). Até 90 linhas por documento (cabeçalho + itens numa transação). O vendedor (`sellerId`) do documento vai para o atendimento e para a venda (padrão: vendedor do cliente, senão o usuário).
- **Estados.** Orçamento: rascunho → enviado (WhatsApp/e-mail/impresso) → aprovado | recusado (motivo) | expirado (rotina diária, validade vencida) → convertido (em pedido ou em venda no PDV). Editar um orçamento não convertido volta a rascunho. Pedido: aberto → parcialmente faturado → faturado | cancelado (saldo não faturado; exige motivo, sem NF-e em andamento nem atendimento aberto com o pedido). Pedido só é alterado aberto, sem faturamento e sem NF-e em andamento.
- **Preço e totais = regra da venda.** `priceSale` (`src/domain/sale-pricing.ts`, extraído de `prepareSale` sem mudança de comportamento): cadastro ativo, `resolvePrices` (tabela → filial → empresa, vigência, atacado pela quantidade), preço digitado abaixo da tabela vira desconto do item, `calcSale` (rateio do desconto/acréscimo global pelo maior resto) e limites de desconto (máximo da tabela por item e limite do perfil; acima, "Aprovar desconto acima do limite" do usuário ou de supervisor com login/senha, registrado no documento). Orçamento sem cliente cadastrado aceita nome e telefone do contato; pedido exige cliente.
- **Validade.** Parâmetro `sales.quoteValidityDays` (padrão 10 dias corridos); orçamento vencido não é convertido nem importado no PDV.
- **Conversão orçamento → pedido** copia itens, preços e condições aprovados (sem repreçar). Idempotente: id do pedido determinístico pelo orçamento — repetição e conversão concorrente devolvem o mesmo pedido. Duplicar cria um novo orçamento em rascunho com os preços revalidados.
- **Reserva do pedido** (`stock.reserve`, origem `sales_document`, depósito padrão da filial): ao confirmar, reserva o saldo a faturar dos itens físicos sobre o disponível (falta → reserva parcial informada no pedido, sem bloquear). Prazo `sales.orderReservationDays` (padrão 15; 0 = não reserva). O faturamento **consome** a reserva do que foi faturado; cancelamento **libera**; a rotina diária `sales.documents_expire` libera a reserva vencida ("Reserva expirada" — o pedido continua aberto e pode "Reservar estoque" de novo). Cancelar a venda/NF-e que faturou devolve as quantidades ao saldo, mas **não** recria a reserva (usar "Reservar estoque").
- **Regra de efeitos (sem efeito duplo).** O documento **nunca** movimenta estoque nem financeiro. Quem fatura:
  1. **Venda no PDV** (PDV-12): "Importar orçamento/pedido" monta o atendimento com cliente, vendedor, tabela, itens e **preço do documento** (desconto e acréscimo proporcionais à quantidade, cumulativos — a soma dos faturamentos fecha o total do pedido ao centavo); no pedido, o operador escolhe a quantidade de cada item (faturamento parcial). A venda (`sales.salesDocumentId`) baixa estoque, caixa e títulos como qualquer venda. Antes de gravar, a venda é conferida contra o documento (filial, situação, mesmo cliente, quantidade de cada SKU do pedido ≤ saldo faturável, que desconta NF-e em andamento); a própria reserva do pedido conta como disponível. Depois do commit, o gancho idempotente `billFromSale` grava as quantidades faturadas (marcador `operations` determinístico pela venda + incrementos de `invoicedQty` limitados à quantidade do item, na mesma transação); orçamento passa a "convertido". Se a tabela de preço mudou desde o documento, a diferença para o preço do documento entra como desconto da venda e segue os limites do operador (o PDV pede a autorização de supervisor já existente).
  2. **NF-e com origem `sales_document`** (FIS-05): várias NF-e por pedido (faturamento parcial), uma em andamento por vez; referência `nfe-sales_document-<id>` (`-r<n>` nas seguintes). O formulário escolhe só itens e quantidades (até o saldo faturável); preço, desconto e acréscimo vêm do pedido e cada item leva **xPed = nº do pedido** e **nItemPed = sequência do item** (payload Focus `pedido_compra`/`numero_item_pedido_compra`; também no XML de simulação). Efeitos na **autorização** pelo mecanismo existente (`applyDocumentEffects`): baixa de estoque (padrão marcado) e título a receber com a condição do pedido (padrão marcado). Autorizada → quantidades faturadas (marcador por NF-e); cancelada/descartada/denegada → quantidades voltam ao saldo e os efeitos são estornados pelo cancelamento fiscal existente.
  Venda direta no PDV, NF-e das demais origens e todos os cálculos existentes ficam inalterados (campo `salesDocumentId` ausente = comportamento atual).
- **Envio ao cliente.** WhatsApp por `wa.me` com o texto (total, validade, condição) e o **link público somente leitura** `/documento/<token>` (token aleatório de 128 bits por documento; mostra apenas dados comerciais, sem custo, observações internas ou reservas; deixa de responder com o recurso desligado). E-mail só quando o canal está configurado (Integrações → E-mail) e só registra "enviado" se o provedor aceitar. Impressão A4 em `/vendas/orcamentos/[id]/imprimir` e `/vendas/pedidos/[id]/imprimir` (`?print=1`).
- **Transportadora (CAD-03)** = fornecedor com `isCarrier` (ou categoria "Transportadora"), com RNTRC opcional; o passo Transporte da NF-e oferece o seletor que preenche nome, CPF/CNPJ e UF.
- **Permissões.** Ver documentos: módulo Vendas. Operações novas: "Criar e editar orçamentos de venda" (`sales_doc.quote` — Administrador, Gerente, Caixa), "Criar pedidos de venda e converter orçamentos em pedido" (`sales_doc.order` — Administrador, Gerente), "Cancelar pedidos de venda" (`sales_doc.cancel` — Administrador, Gerente). Importar no PDV: PDV (criar) + Vendas; NF-e de pedido: "Emitir documentos fiscais".
- **Liga/desliga.** `feature.documentoComercial` (Parâmetros › Recursos), **ligado por padrão**. Desligado: menu, telas, importação no PDV e link público somem, nenhum documento é criado e a NF-e de pedido fica bloqueada; vendas e NF-e já vinculadas continuam (seus cancelamentos ainda devolvem as quantidades).
- **Riscos residuais.** Faturamento simultâneo do mesmo saldo por uma NF-e recém-criada e uma venda no PDV é conferido antes de gravar a venda e limitado no incremento (`max` = quantidade do item); o excedente raro fica registrado no marcador (`excess`) e não é atribuído ao pedido. Comissões, metas e vendedor sem acesso são de outra frente.

## 30. Fase 6 — balança etiquetadora: código de barras de peso/valor (PDV-06) e dados/carga da balança (CAD-16) [Decisão]

- **Etiqueta da balança** = EAN-13 de circulação restrita iniciado por **2**, com o código do produto na balança (**PLU**), o **peso** (kg com 3 casas = gramas = milésimos) **ou** o **valor total** (centavos) e o dígito verificador EAN-13 (módulo 10, pesos 1/3). Função pura `parseScaleBarcode` (`src/domain/scale-barcode.ts`); DV inválido é recusado ("leia a etiqueta novamente"), PLU 0 ou quantidade 0 também.
- **Layouts** (parâmetro `scale.barcodeLayout`, empresa/filial; padrão **"4"**), todos com 13 posições — C = código, V = peso/valor, D = DV:
  | Layout | Máscara | Código | Valor | Equivalente usual |
  |---|---|---|---|---|
  | 4 | `2 CCCC 0 VVVVVV D` | posições 2–5 (até 9999) | 7–12 (6 dígitos) | Toledo/Filizola/Urano "código de 4 dígitos" (2CCCC0TTTTTTDV) |
  | 5 | `2 CCCCC 0 VVVVV D` | 2–6 (até 99999) | 8–12 (5 dígitos) | "código de 5 dígitos" (2CCCCC0TTTTTDV) |
  | 6 | `2 CCCCCC VVVVV D` | 2–7 (até 999999) | 8–12 (5 dígitos) | "código de 6 dígitos" |
  A posição marcada com 0 é **ignorada** na leitura (algumas balanças gravam ali um dígito de conferência do preço). As máscaras do pedido original ("2 CCCC 0 PPPPP D", "2 CCCCC PPPPP D") tinham 12 posições; foram interpretadas como as variantes de 13 posições acima. O formato tem de ser o mesmo configurado na balança.
- **Informação** (`scale.barcodeContent`, padrão **peso**): *peso* → quantidade = peso da etiqueta; exige produto em **KG** (outra unidade é recusada com mensagem). *Valor* → quantidade = valor ÷ preço unitário da tabela, **arredondada ao milésimo** (`roundDiv`, metade para longe de zero). Se essa quantidade atingir o atacado, a conta é refeita com o preço de atacado (o preço que a venda aplicará).
- **Preço e total**: o preço **sempre** vem da tabela de preços (`resolvePrices`: tabela escolhida → filial → empresa, vigência, atacado), nunca do código. O total da linha é o de `calcSale` (arredondar(preço × quantidade)) — **regra de arredondamento inalterada**. No modo valor o total bate com a etiqueta sempre que o preço é ≤ R$ 9,99 por kg; acima disso nenhum milésimo fecha exatamente e o total pode diferir em até ±preço/2000 centavos (ex.: etiqueta R$ 10,00 de queijo a R$ 49,90/kg → 0,200 kg → R$ 9,98). O PDV mostra "Etiqueta R$ X · calculado R$ Y" na linha e avisa a diferença; vale o **calculado**.
- **No PDV** (`/api/pdv/products?code=` e `product-search.tsx`): o código exato de SKU/GTIN/código adicional **continua tendo prioridade** (um GTIN interno iniciado por 2 cadastrado no SKU não é lido como etiqueta). Sem correspondência, `resolveScaleBarcode` localiza o produto pelo PLU (ativo, disponível no PDV, exatamente uma variação ativa) e lança o item com a quantidade da etiqueta. Cada etiqueta vira **linha própria** (não soma com outra linha do mesmo SKU) com a marca "balança"; alterar a quantidade à mão remove o vínculo com a etiqueta. Leitura de etiqueta também localiza o produto nos seletores de orçamento/pedido e de estoque (sem quantidade). A marca da etiqueta é só exibição no atendimento; a venda grava os itens como sempre.
- **Dados no produto** (aba **Balança** em `/produtos/[id]`, campos opcionais e aditivos em `products`): `plu` (inteiro 1–999999, **único por empresa** — conferido no serviço e pelo índice único `u_plu`; produto com variações ou serviço não recebe PLU), `shelfLifeDays` (0–999), `scaleTare` (tara em milésimos de kg, até 99,999 kg), `nutrition` (json: porção, kcal, carboidratos, proteínas, gorduras totais/saturadas/trans, fibra em g e sódio em mg; números ≥ 0 com 1 casa) e `scaleEnabled` ("enviar no arquivo de carga"; exige PLU). Alteração auditada (`product.scale_update`). O campo `products.scaleBarcode` previsto no plano não foi necessário (o formato é parâmetro por empresa/filial).
- **Carga da balança** (`/produtos/balanca`): lista os produtos habilitados por PLU com preço da tabela escolhida (filial do contexto, vigência de hoje, sem atacado), pendências (sem PLU, PLU duplicado, variações, sem preço, inativo) e avisos (PLU que não cabe no layout da etiqueta; produto fora de KG vai como unitário). "Gerar arquivo de carga" grava o arquivo em `files` (`kind = entityType = "scale_load"`, módulo Produtos) e baixa por `/api/files/<id>`; auditado (`scale.load_generate`). **PLU duplicado entre habilitados recusa a carga inteira**; itens com outra pendência ou preço acima do máximo do formato ficam fora e são listados. Exige alterar produtos.
- **Layouts de arquivo (hipótese — conferir com o software da balança antes de produção)**; texto ASCII sem acentos em maiúsculas, linha de largura fixa, CRLF, ordenado por PLU:
  - **Toledo — `ITENSMGV.TXT`** (MGV5/MGV6, itens), 86 posições: departamento (1–2, "01"), tipo de venda (3, 0 = peso, 1 = unidade), código/PLU (4–9), preço por kg/unidade em centavos (10–15, máx. 9.999,99), validade em dias (16–18), descritivo linha 1 (19–43) e linha 2 (44–68) com quebra em espaço, informação extra (69–74, zeros), imagem (75–78, zeros), código da informação nutricional (79–84, zeros), imprime validade (85, 1 se há validade), imprime data de embalagem (86, 1).
  - **Filizola — `CADTXT.TXT`**, 39 posições: código/PLU (1–6), tipo (7, P = peso, U = unidade), descrição (8–29, 22 posições), preço em centavos (30–36, máx. 99.999,99), validade em dias (37–39).
  Tara e informação nutricional ficam no cadastro e **não** vão nesses arquivos básicos (Toledo usa arquivos próprios — TARA/INFNUTRI — pendentes); Urano é suportado na leitura da etiqueta (mesmos layouts), sem gerador de carga.
- **Liga/desliga** `feature.balanca` (Parâmetros › Recursos, **ligado por padrão**): desligado, o PDV trata o código como código de barras comum (comportamento anterior), a aba Balança e a tela/menu Produtos › Balança somem e a gravação/geração é recusada; os dados já gravados ficam no produto.
- **Demonstração** (seed idempotente `src/domain/seed/modules/scale.ts`): categoria "Frios e padaria (balança)", **Queijo Mussarela Fatiado (kg)** PLU 101 a R$ 49,90/kg e **Pão Francês (kg)** PLU 102 a R$ 16,90/kg, 20 kg em estoque na Matriz. Etiquetas de exemplo (layout 4, peso): `2010100007500` = 0,750 kg de mussarela → R$ 37,43 (37,425 arredondado); `2010200004126` = 0,412 kg de pão → R$ 6,96.

## 31. Fase 6 — kits e composição/montagem de produtos (CAD-12, CAD-13) [Decisão]

- **Estrutura única.** Coleção `product_components` (serviço `src/domain/product-components.ts`): produto pai, variação do pai opcional (`parentSkuId` vazio = todas as variações; as linhas gerais e as da variação se somam, e o mesmo componente não pode estar nas duas), SKU componente, quantidade por **1 unidade do pai** (milésimos), ordem e observação. Id determinístico por pai + variação + componente (regravar altera a quantidade). Até 20 componentes por produto (a montagem cabe numa transação). O tipo vem do pai: `products.composition` = `"kit"` ou `"composite"`; ausente = produto comum, que se comporta **exatamente como antes** (a venda não grava `sale_items.components`, os movimentos e custos são os mesmos).
- **Regras de cadastro.** Serviço não tem composição nem é componente; kit não é componente (não tem estoque); o produto não é componente de si mesmo; composto que já usa o pai como componente é recusado (circular). Só vira **kit** produto sem saldo, reserva ou trânsito e que não seja componente de outro. Produto usado como componente não é excluído (variação usada é inativada). Alterar componentes vale para as próximas vendas/montagens.
- **Kit (CAD-12).** Vendido como **um item**, com preço próprio da tabela de preços (mesma resolução, desconto e limites da venda). Na conferência da venda (`prepareSale`) o disponível exigido é o dos **componentes** (quantidade do kit × quantidade por kit, somada a outras linhas do mesmo SKU); sem saldo bloqueia, salvo `sales.allowNegativeStock`/terminal (a baixa fica negativa, como numa venda comum). Na conclusão, o item guarda o **retrato** dos componentes (`sale_items.components`: SKU, quantidade por kit e **custo médio vigente** de cada um); os efeitos da venda (`applySaleEffects`) lançam **um movimento `sale` por componente** (idempotência `sale:<venda>:<seq>:<sku>`), nunca do kit. **Custo do item (CMV)** = Σ arredondar(quantidade do componente × custo médio) — igual à soma dos movimentos; custo unitário do item = custo ÷ quantidade (informativo). Kit sem componentes é recusado (`kit_without_components`).
- **Disponível do kit** = menor(disponível do componente ÷ quantidade por kit), em unidades inteiras, na filial (soma dos depósitos de venda) — usado na busca do PDV, na busca de orçamentos/pedidos e na aba Componentes. O kit não tem saldo próprio (o painel do produto mostra "Pelos componentes").
- **Cancelamento e devolução.** O cancelamento lança `sale_cancel` por componente pelo custo do retrato (recompõe o custo médio como os demais estornos); a devolução lança `return`/`damage_in` dos componentes proporcionais à quantidade devolvida do kit, pelo custo do retrato, e o custo revertido da devolução é a soma desses movimentos. O limite devolvível continua sendo o do item do kit. Ambos idempotentes pelas chaves existentes acrescidas do SKU do componente; funcionam também com o recurso desligado.
- **Fiscal (hipótese a validar com a contabilidade).** Na NFC-e/NF-e o kit sai como **um único item** (código, descrição, NCM, CFOP e tributação do cadastro do kit, valor de venda do kit); os componentes **não** são explodidos no XML nesta fase. Recomenda-se cadastrar no kit o NCM/tributação do componente principal ou conforme orientação contábil. NF-e avulsa/de pedido com efeito de estoque movimenta os componentes do kit pelo custo médio (o retrato fica em `effects.kits` e é usado no estorno do cancelamento).
- **Composto (CAD-13)** — estoque próprio; vendido, comprado, transferido e inventariado como produto comum. **Montagem** (Estoque › Montagem e desmembramento): N unidades → saída `assembly_out` de cada componente pelo custo médio vigente e entrada `assembly_in` do composto com **custo total = soma dos custos dos componentes** (recalcula o custo médio do composto). **Desmembramento**: saída `assembly_out` do composto pelo custo médio e entrada `assembly_in` dos componentes com o valor do composto **repartido** pelo custo médio × quantidade de cada componente (maior resto; sem custo, pela quantidade) — o valor que sai é igual ao que entra. Tudo numa única transação (todos os movimentos ou nenhum), idempotente pela chave do formulário (marcador `operations` + `applyOnce`; repetição e envio simultâneo aplicam uma vez), auditado (`stock.assemble`/`stock.disassemble`), origem "Montagem/desmembramento". Saídas **nunca** deixam saldo negativo nem consomem o reservado (independe de `sales.allowNegativeStock`). Exige estoque (criar) + "Ajustar estoque" e filial selecionada; kit não é montado.
- **Tipos de movimento novos.** `assembly_out` ("Saída por montagem/desmembramento") e `assembly_in` ("Entrada por montagem/desmembramento", incluído em `COST_ENTRY_TYPES`).
- **Liga/desliga.** `feature.kits` (Parâmetros › Recursos), **ligado por padrão**. Desligado: menu e tela de montagem somem, a aba Componentes fica só para consulta (quando já há composição), kits não são vendidos (`feature_off`) nem montados; cancelamentos e devoluções de vendas de kit já feitas continuam devolvendo os componentes.
- **Pendências/limites.** Reserva de pedido de venda (Fase 5) e saldo por lote não tratam componentes de kit (o pedido reserva o SKU do kit e informa a falta); composição automática na venda (baixar o composto e, sem saldo, montar) e ficha técnica com perdas/rendimento não foram implementadas.

## 32. Fase 6 — promoções (CAD-15) e programa de fidelidade (CAD-21) [Decisão]

**Promoções — onde ficam.** Coleção própria `promotions` (regras), e não `prices.promoRule` como sugeria o plano. Motivos: (1) regra por **categoria** não cabe em `prices`, que é uma linha por tabela × SKU × filial × início de vigência (seria preciso replicar em cada SKU e os SKUs cadastrados depois ficariam de fora); (2) a vigência/dia/horário da promoção é independente da vigência do preço — presa a uma linha de `prices`, a regra sumiria no primeiro reajuste (novo preço = nova linha com início mais recente); (3) a regra **não é preço**: o preço continua vindo só de `prices` (`resolvePrices`) e a promoção vira desconto explícito, então não existe "tabela de promoções paralela a prices" (05-nao-duplicar.md). O "preço promocional com vigência" que já existia (linha de `prices` com validFrom/validTo) continua valendo como antes.
- **Tipos**: "leve X, pague Y" (X e Y unidades inteiras, Y < X) e "a partir de N unidades" com preço unitário Z (só SKU/produto) **ou** P% de desconto (qualquer escopo; N = 1 é o desconto simples, ex.: "terça da papelaria 10%"). Escopo: SKUs, produtos (todas as variações) ou categorias.
- **Condições**: ativa; filial (vazia = todas); vigência por datas (último dia incluído); dias da semana (nenhum = todos); horário com início inclusivo e fim exclusivo (início > fim atravessa a meia-noite). Momento da venda no fuso da instalação (`APP_TIMEZONE`); na carga histórica, o instante informado (`occurredAt`).
- **Cálculo** (função pura `applyPromotions`, `src/domain/promotions-calc.ts`, a MESMA no PDV — `cartTotals` — e no servidor — `priceSale`): quantidades do mesmo SKU somadas entre as linhas; leve X pague Y = ⌊qtd ÷ X⌋ × (X − Y) unidades grátis, escolhidas entre as linhas de menor preço unitário, desconto = `lineTotal(preço, qtd grátis)`; faixa = `lineTotal(preço, qtd) − lineTotal(Z, qtd)` (Z ≥ preço não gera nada) ou `pct(bruto, P)`. Base = preço efetivo da linha (tabela/atacado, ou o digitado quando maior). Várias regras para o mesmo SKU **não se acumulam**: vale a de maior desconto (empate: menor id).
- **Aplicação**: o desconto de promoção entra em `calcSale` como `promoDiscount` do item, somado ao `itemDiscount` (o mesmo arredondamento, o mesmo rateio do desconto/acréscimo geral pelo líquido). Na venda, `sale_items.promoDiscount`, `promoId` e `promoName` (gravados **só** quando há promoção — venda sem promoção grava exatamente o que gravava). `itemDiscount` continua incluindo tudo, então NFC-e (vDesc), comissão (líquido) e devolução (proporcional ao líquido) já consideram a promoção sem mudança.
- **Limite de desconto do operador**: o desconto de promoção **não** consome o limite. Limite do perfil = desconto manual (descontos − promoção) ÷ (bruto − promoção); máximo da tabela por item = (desconto do item + rateio − promoção) ÷ (bruto do item − promoção). Sem promoção, as fórmulas são idênticas às anteriores. O PDV mostra a promoção separada ("promo −R$") e o aviso de limite considera só o manual.
- **Onde vale**: venda no PDV (atendimento, pagamento e conclusão). **Não** vale para orçamento/pedido (`priceSale` sem regras) nem para atendimento que fatura um orçamento/pedido importado (o preço do documento prevalece). O total gravado no atendimento (`carts.total`) já considera as promoções; o servidor reaplica tudo na conclusão (se a promoção acabar entre o atendimento e o pagamento, a tela de pagamento já mostra o total oficial do servidor).
- **Cadastro**: Produtos › Promoções (`/produtos/promocoes`, permissão de Produtos), com vigência, ativa/inativa (nunca excluída: vendas guardam id e nome), filial, histórico e prévia de exemplo calculada pela mesma função. Itens dos cupons/vendas: nome da promoção e economia.
- **Liga/desliga**: `feature.promocoes` (Recursos), **ligado por padrão**; desligado, nenhuma regra é aplicada (venda idêntica à de antes) e a tela some.

**Fidelidade — onde fica.** Sem carteira nova: `credit_vouchers` com `kind = "loyalty"` (campo novo; ausente = vale-crédito) e `saleId`, um registro por venda que acumulou, com `originalAmount`/`balance` em **pontos** e `expiresAt` próprio; movimentos em `credit_voucher_moves` (`earn`, `redeem`, `reverse`, `restore`). Um registro por acúmulo dá a validade por lote sem rotina de expiração. Os registros de pontos ficam fora das telas de vale-crédito (cadastro do cliente › Créditos, busca de vale por código, pagamento com vale).
- **Parâmetros** (Parâmetros › Fidelidade, por empresa): `loyalty.pointsPerReal` (pontos por R$ 1,00, padrão 1), `loyalty.pointValue` (valor do ponto no resgate, padrão R$ 0,01), `loyalty.validityDays` (padrão 365; 0 = não vencem), `loyalty.minRedeemPoints` (padrão 100).
- **Acúmulo**: gancho **pós-commit idempotente** da venda concluída com cliente identificado (também na tarefa durável de efeitos): pontos = ⌊(total − valor pago com pontos) × pontos por R$ ÷ 100⌋; registro com id determinístico pela venda (repetir não duplica); `sales.loyaltyPoints` grava o acumulado (0 quando não há pontos). Validade = data da venda + dias do parâmetro.
- **Resgate**: no PDV, forma de pagamento sintética "Pontos de fidelidade" (`methodId = "loyalty"`, `methodKind = "loyalty"`, sem cadastro em Formas de pagamento), exige cliente e o programa ligado. Pontos usados = ⌈valor ÷ valor do ponto⌉ (o ponto não é fracionado), mínimo do parâmetro, consumidos dos registros que vencem primeiro (FIFO), com decremento atômico (`min: 0`) e saldo relido a cada tentativa; `sale_payments.loyaltyPoints` guarda os pontos. Não gera lançamento financeiro (como o vale-crédito); NFC-e com tPag 05 (crédito loja). O valor pago com pontos entra em `paidTotal` como o vale.
- **Estorno**: devolução estorna `pontos da venda × valor devolvido ÷ total` (arredondado, metade para longe de zero) (a devolução que completa o total fecha o restante); cancelamento estorna o restante e devolve os pontos usados no pagamento aos mesmos registros. Idempotente por devolução/cancelamento (marcador em `operations`); `sales.loyaltyPointsReversed` acumula. O estorno debita primeiro o registro da própria venda e depois os demais válidos (FIFO) e **nunca deixa saldo negativo**: o que o cliente já gastou fica registrado como "não estornado" na auditoria. Pontos devolvidos a um registro vencido continuam vencidos. Devolução de venda paga com pontos é compensada pelo meio escolhido na devolução (os pontos usados não voltam como pontos).
- **Telas**: saldo no PDV ao identificar o cliente (e na busca), no pagamento, no cupom (pontos da compra e saldo), na venda, no cadastro do cliente (aba Fidelidade com extrato) e em Clientes › Programa de fidelidade (ranking e movimentos).
- **Liga/desliga**: `feature.fidelidade` (Recursos), **desligado por padrão** (muda cupom e pagamento). Desligado, nada é acumulado nem resgatado e o saldo some das telas; pontos já registrados são preservados e devolução/cancelamento continuam estornando.
- **Pendências**: tPag 19 ("programa de fidelidade") a validar com a contabilidade (hoje 05); rotina de aviso de pontos a vencer; resgate como desconto (hoje só forma de pagamento).

## 33. Fase 6 — lotes e validades (EST-02), reserva da pré-venda (VEN-03) e bipagem na contagem (EST-04) [Decisão]

**Modelagem do saldo por lote.** Sem coleção nova: o saldo de cada lote fica no próprio saldo do SKU no depósito (`stock_balances.lots`, json `[{ lot, expiry, mfg, qty }]`) e cada movimento de produto com controle grava a sua divisão por lote (`stock_movements.lots`, quantidades com sinal; `lot`/`lotExpiry` do movimento = primeiro lote, para as telas existentes). Escolha: `postMovements` já grava o físico, o custo médio e a sequência do saldo numa transação serializada pela sequência única (`u_seq`); o lote vai **no mesmo documento e na mesma escrita**, então não há como o saldo por lote divergir do físico nem de quem o alterou (uma coleção `stock_lots` exigiria uma segunda escrita e outra trava por lote). O saldo por lote é reconstruível a partir dos movimentos (`lotsFromMovements`/`lotsFromLedger`) — atende ao "não criar tabela de saldos por lote sem conciliação" (05-nao-duplicar §2.4). "Sem lote" = físico − Σ lotes (estoque anterior ao controle, entradas sem lote, saída sem saldo de lote).
- **Quem controla**: produtos com `products.lotControl` (novo, opcional). Ligar exige `feature.lotes` (Produtos › aba Estoque › "Controlar lote e validade"); o saldo existente fica "sem lote" até ser classificado por inventário com contagem por lote. Desligar só com todos os lotes zerados (nenhum saldo por lote é apagado fora de um movimento). Produto sem a marcação: movimentos e saldo exatamente como antes (lote só informativo).
- **Entrada**: recebimento propaga lote, validade e fabricação do item para o movimento (lacuna 15) — do XML (grupo `rastro` do item: nLote, qLote, dFab, dVal; com mais de um lote no item e recebido = faturado, cada lote entra com a sua quantidade × fator) ou digitados na conferência. Com o recurso ligado, item de produto com controle sem lote bloqueia a conclusão. (O grupo `med` do leiaute 4.00 não traz lote.) Ajuste de entrada com lote entra no lote; sem lote, no "sem lote".
- **Saída (FEFO)**: lote escolhido (PDV ou ajuste de saída/perda com lote) até o saldo dele; depois lotes dentro da validade em ordem de vencimento; depois o "sem lote"; lotes vencidos só por último; o que faltar (venda sem saldo permitida) sai do "sem lote" (nunca deixa um lote negativo). Vale para venda, NF-e com baixa, devolução ao fornecedor e expedição de transferência.
- **PDV**: com o recurso ligado, a linha do produto com controle mostra "lote: vence primeiro" e, em Enter (editar item), a escolha do lote (lotes do depósito do terminal com validade e saldo; vencidos desabilitados). Na conclusão o servidor confere o lote escolhido no depósito da venda: inexistente, vencido ou com saldo menor que o vendido (somadas as linhas do mesmo lote) é recusado, salvo venda sem saldo permitida (só a quantidade). O lote fica em `sale_items.lot`. Recurso desligado: lote informado é ignorado (FEFO).
- **Devolução, cancelamento e transferência voltam ao lote de origem**: a entrada que desfaz uma saída informa `sourceMovementId` (movimento de saída do item da venda / da expedição) e volta aos lotes de onde ela tirou, descontando o que já voltou antes (devoluções parciais, recebimento + avaria da transferência); o excedente volta "sem lote". Retorno à origem de pendência de transferência idem; a perda da pendência sai por FEFO.
- **Inventário por lote**: na folha de contagem, "contar por lote" (produto com controle e recurso ligado) grava `inventory_counts.lotCounts`; a quantidade contada é a soma dos lotes (ou a digitada, se maior — a diferença é "sem lote"). Na conclusão o ajuste do item (regra da base temporal, inalterada) leva os lotes do saldo às quantidades contadas; o que não fechar com o ajuste total fica "sem lote". Sem diferença no total, o reenquadramento dos lotes é um movimento `inventory` de quantidade 0 (não conta em "itens ajustados"). Movimentos do lote ocorridos depois da contagem não são compensados por lote (risco residual: conte o item e conclua sem vendas do item no meio, ou reconte).
- **Alertas**: rotina diária `stock.lot_expiry` (recurso ligado): uma ocorrência por lote com saldo e situação — "vencido" (prioridade alta) e "a vencer" em até `stock.lotExpiryAlertDays` dias (padrão 30; Parâmetros › Recursos) — deduplicada; lote zerado/ajustado ou recurso desligado resolve a ocorrência. Relatório **Estoque › Validades e lotes** (`/estoque/validades`): lotes com saldo por depósito, situação (vencido, a vencer, no prazo, sem validade), filtros por filial/situação/busca.
- **Fiscal (rastro)**: o item da NFC-e da venda (e da NF-e emitida a partir da venda, quando a linha do SKU é única e sem devolução) leva `rastro` = lotes que saíram no movimento do item (nLote, qLote, dFab quando conhecida, dVal); payload do provedor `rastros[{ numero_lote, quantidade_lote, data_fabricacao, data_validade }]` e o XML de simulação `<rastro …/>`. Atualizar o documento pelo cadastro preserva o rastro. NF-e avulsa/de pedido baixa o estoque só na autorização e não leva rastro (pendência).

**Reserva da pré-venda (VEN-03)** — parâmetro `feature.reservaPreVenda` (Recursos, empresa/filial, **desligado por padrão**).
- Ao salvar como pré-venda (F6), a reserva anterior do atendimento é liberada e os itens físicos são reservados no depósito do terminal (padrão da filial) até o disponível, pelo mesmo `reserve()` das transferências e pedidos (origem `cart`, chave nova a cada vez); falta de disponível vira reserva parcial informada (não bloqueia). Retomar a pré-venda mantém a reserva.
- A venda do atendimento conta a própria reserva como disponível e, ao concluir, **consome** a reserva (`completeSalePostCommit`). Cancelar o atendimento **libera**. A rotina diária `sales.presale_reservations` libera reservas de pré-vendas vencidas (`sales.presaleExpiryHours`) e de atendimentos encerrados; a pré-venda continua na gaveta (expirada) e pode ser retomada sem reserva.
- Desligado: nenhuma reserva nova (comportamento anterior); reservas existentes continuam sendo liberadas/consumidas.

**Bipagem na contagem (EST-04)** — parâmetro `feature.bipagemContagem` (**ligado por padrão**). Botão "Bipar" na folha de contagem: o leitor (teclado) ou a digitação do código de barras (principal, adicional ou SKU) soma 1 ao item — ou a quantidade informada antes, "6*789…" —, com som de confirmação/erro, leituras acumuladas por item, "Desfazer última", correção do acumulado do item e "Lançar na contagem" (substitui ou, marcado, soma à contagem já gravada; item já contado vai para a recontagem). Nada é gravado até "Salvar contagem" (mesma `saveCounts`). Funções puras em `src/domain/count-scan.ts`.

**Liga/desliga e reversão.** `feature.lotes` (empresa, **desligado por padrão** — muda a operação), `feature.reservaPreVenda` (desligado), `feature.bipagemContagem` (ligado) e `stock.lotExpiryAlertDays`, no grupo "Recursos"; padrões por recurso em `FEATURE_DEFAULTS` (`src/lib/core/settings.ts`), usados pelo menu e por `featureOn`. Demonstração: "Iogurte Natural 170 g" com lotes L-A (vence em 10 dias) e L-B (60 dias) na Matriz e `feature.lotes` ligado na empresa de demonstração (seed idempotente `seed/modules/lots.ts`).

## 34. Fase 7 — escrituração de entradas (FIS-24), XML de compras no pacote (FIS-21), CT-e de entrada (COM-10) e exportação Domínio (CTB-02) [Decisão]

**Onde ficam as entradas (decisão da Fase 0 revista).** Documentos de terceiros NÃO são gravados em `fiscal_documents`, que continua sendo só o que a empresa emite (`docs/evolucao/inventario-fiscal-documents.md`). Faturamento, livro de saídas, resumo por CFOP, tributos por NCM, painel, numeração/inutilização e rotinas fiscais não mudam (o teste `tests/entries-accounting.test.ts` compara os relatórios de saída antes e depois das entradas). As entradas são escrituradas a partir de:
- `receipts` concluídos (recebimento de mercadoria), pela **data de entrada** = conclusão do recebimento;
- `receipts.entryKind = "no_stock"` (nota de entrada sem estoque), pela data do lançamento;
- `inbound_ctes` (coleção nova, CT-e de frete de compra), pela data do registro;
- NF-e de **entrada emitidas pela própria empresa** (devolução de venda etc.), lidas de `fiscal_documents` pela emissão — só leitura; o livro de saídas já as ignorava (`operationType = entrada`).

**Totais do XML no recebimento (aditivo).** `parseNfeXml` passou a ler, por item, o grupo `imposto` (grupo/CST/CSOSN, base, alíquota e valor do ICMS, base/valor do ICMS-ST, FCP-ST, ICMS desonerado, IPI tributado, IPI devolvido, II, seguro) e, nos totais, vBC, vBCST, vICMSDeson, vFCP, vFCPST, vII, vIPIDevol, vPIS, vCOFINS e vTotTrib. A importação grava em `receipts.items[].fiscal` só os valores diferentes de zero; `emitter.totals` passa a ter os novos totais. **Nenhum cálculo do recebimento usa esses campos**: `computeReceipt`, o valor devido, o rateio de frete/despesas e as parcelas são os de antes (teste compara com o cálculo puro). O XML de exemplo (`buildSampleNfeXml`) aceita ICMS/IPI/ST por item; sem eles gera exatamente o XML anterior.

**Livro de entradas (Fiscal › Livro de entradas, `/fiscal/entradas`, `src/domain/fiscal/entries.ts`).** Uma linha por documento × CFOP de entrada (o CFOP do item — conversor de CFOP/conferência — ou o do recebimento), com data de entrada e de emissão, espécie, série, número, chave, emitente (CNPJ/UF), valor contábil, base/ICMS, IPI, base/ICMS-ST e isentas/outras (= valor contábil − base); resumo por CFOP com descrição; impressão (`?print=1`, A4) e CSV (`/api/export/fiscal-livro-entradas` e `fiscal-entradas-cfop`, mesma consulta da tela). Não há padrão XLSX no sistema: só CSV.
- Valor contábil do item = vProd − vDesc + vFrete + vSeg + vOutro + vIPI + vIPIDevol + vICMSST + vFCPST + vII; a diferença para o **vNF** da nota (ex.: ICMS desonerado) vai para a maior linha — o documento soma exatamente o total da NF-e. Itens marcados "não estocar" continuam no livro (o documento fiscal é o mesmo).
- Recebimento importado **antes** desta versão (sem valores por item): os totais do XML são rateados pelo valor dos itens. Recebimento **sem XML**: valores do lançamento (produtos + frete/despesas − desconto rateados = valor devido), sem base/ICMS (não informados) — marcado "Sem XML".
- Recebimentos em conferência com NF-e emitida no período aparecem como **pendentes** (fora do livro até a conclusão).
- O frete de CT-e é escriturado no próprio CT-e; o recebimento só traz a observação.
- Relatório de apoio: não é SPED/EFD nem Sintegra (FIS-22/23 continuam pendentes).

**Nota de entrada sem estoque (serviço tomado, uso e consumo, despesa com nota).** Avaliado e adotado **reaproveitar `receipts`** (sem tabela nova): `entryKind = "no_stock"`, efeitos `updateStock = false`, `updateCost = false` e `createPayable` conforme o formulário. Como a conferência física exige produto e quantidade, a nota **nasce concluída** (`createNoStockEntry`, `src/domain/no-stock-entries.ts`, tela `/fiscal/entradas/nova`): itens sem produto (`ignore = true`, só descrição/CFOP/valores), nenhum movimento de estoque, nenhum custo; título a pagar pelas regras do recebimento (duplicatas do XML ou condição de pagamento; idempotência `purchase_receipt:<id>`), origem "Recebimento de compra". Com XML de NF-e: mesmas validações da importação (denegada, homologação, destinatário, chave única com os recebimentos) e CFOP padrão 1556/2556 (uso e consumo). Digitada: NF-e com chave (validada, do CNPJ do fornecedor, única), NFS-e de serviço tomado (sem CFOP — aparece em "Sem CFOP (serviço tomado — fora do ICMS)") ou outro documento (CFOP obrigatório). Idempotente pela chave do formulário/da NF-e. Fica fora da precificação após a entrada (`pricingStatus = "not_applicable"`, filtrada na tela), da devolução a fornecedor e dos atalhos de etiquetas; aparece em Compras › Recebimentos como "nota sem estoque".

**FIS-21 — XML de compras no pacote contábil.** Com `feature.livroEntradas` ligado, `buildAccountingPackage` acrescenta a pasta `xml-entradas/nfe` (XML das NF-e dos recebimentos e das notas sem estoque concluídos no período) e `xml-entradas/cte` (CT-e registrados), os CSV `relatorios/livro-registro-entradas.csv` e `relatorios/entradas-por-cfop.csv` e um bloco "ENTRADAS" no LEIA-ME (totais e recebimentos pendentes). `PackageResult` ganha `entryXmlCount`, `entryDocs` e `missingEntryXml` (opcionais). XMLs e relatórios de saída são os mesmos de antes; desligado, o pacote é idêntico ao anterior.

**COM-10 — CT-e de entrada (Compras › CT-e de frete, `/compras/cte`).** Parser em `src/domain/cte-xml.ts` (cteProc/CTe 3.00–4.00: chave modelo 57 com DV, número/série, emissão, CFOP, tipo, modal, UF início/fim, emitente, remetente, destinatário, expedidor, recebedor, tomador `toma3`/`toma4`, vTPrest/vRec, ICMS da prestação de qualquer grupo, chaves das NF-e em `infDoc/infNFe`, duplicatas e protocolo) e XML de exemplo `buildSampleCteXml`. Serviço `src/domain/freight-cte.ts`:
- O **tomador** tem de ser a empresa (frete FOB). CT-e com tomador remetente (frete CIF, já embutido na NF-e do fornecedor) é recusado; anulação/substituto também (aceitos: normal e complemento). Denegado é recusado; homologação só em empresa de demonstração.
- Recebimentos: os escolhidos ou, sem escolha, os que têm as NF-e citadas no CT-e; da filial, em conferência ou concluídos, com itens estocados, nunca "sem estoque". O valor da prestação (vTPrest) é rateado entre eles pelo valor dos produtos (`allocate`, maior resto).
- **Recebimento em conferência**: a parte do CT-e vai para `receipts.cteFreight` (+ `cteLinks`) e é rateada nos itens ativos pelo valor da linha — o mesmo critério do frete da NF-e — por `applyCteShares`, chamada em `recompute` **depois** de `computeReceipt` e só quando há CT-e: o item ganha `cteShare` somado ao `landedValue/landedUnitCost`; o **valor devido ao fornecedor, as parcelas e o cálculo de recebimentos sem CT-e não mudam**. A conclusão leva o frete ao estoque e ao custo de aquisição.
- **Recebimento já concluído**: ajuste de custo documentado. A parte de cada item (mesmo rateio) é proporcional às unidades ainda em estoque no depósito do recebimento (mín(saldo, recebido) ÷ recebido); essa fração entra no custo médio por um movimento novo **`cost_adjust`** ("Ajuste de custo (frete CT-e)", quantidade 0, valor = parte absorvida, origem `freight_cte`, idempotente por CT-e × recebimento × item); a fração das unidades já vendidas/baixadas fica registrada como **não absorvida** (para o ajuste contábil do CMV). Sem saldo físico, nada é lançado. O custo de aquisição do SKU só é atualizado se ainda for o daquele recebimento (com `price_history`). `postMovements` aceita quantidade 0 apenas para esse tipo novo (valor positivo obrigatório); nenhum tipo existente muda.
- **Conta a pagar à transportadora**: fornecedor pelo CNPJ do emitente marcado `isCarrier` (marcado automaticamente se existir sem a marca; cadastrado a partir do XML, categoria "Transportadora", se não existir — exige permissão de cadastrar fornecedores); título `originType = "freight_cte"` pelo valor a receber (vRec), com as duplicatas do CT-e ou a condição de pagamento (padrão: a da transportadora), categoria escolhida → parâmetro `finance.category.freight` (se gravado) → categoria de compras; idempotência `freight_cte:<id>`.
- Mesma chave não duplica (índice único `inbound_ctes.scopeKey`); o registro nasce "registrando" e os efeitos (frete nos recebimentos, título) são idempotentes — reimportar um registro interrompido conclui sem duplicar.
- CFOP de entrada padrão 1353 (2353 se interestadual; 3353 exterior), editável. **Crédito de ICMS do frete não é deduzido do custo** (Simples não credita; para o Regime Normal fica com a contabilidade — validar).
- Pendências: recebimento em conferência com CT-e que depois é **cancelado** deixa a parte do frete sem destino (o CT-e e o título continuam; relançar exige ajuste manual); rateio por peso/volume não implementado (só por valor).

**CTB-02 — exportação para a Domínio (Financeiro › Exportação Domínio, `src/domain/accounting/dominio.ts`).** Integração `kind = "accounting_dominio"` na Central de integrações, provedor "Arquivo texto de lançamentos" — **só configuração** (sem API, sem credencial): código da empresa na Domínio, regime (`competencia`/`caixa`), separador (padrão `;`), código do histórico padrão e contas (Fornecedores, Clientes, Caixa/Bancos padrão, despesa e receita padrão, juros/multas pagos e recebidos, descontos obtidos e concedidos, tarifas). O teste da integração confere as contas obrigatórias do regime.
- **Layout assumido — precisa ser conferido no escritório** (Domínio › Utilitários › Importação de lançamentos, leiaute texto com separador): uma linha por lançamento, sem cabeçalho, CRLF, ISO-8859-1: `data (DD/MM/AAAA) ; conta débito ; conta crédito ; valor (1234,56) ; código do histórico ; complemento (até 200) ; documento`.
- Competência: título emitido no período (D categoria / C Fornecedores; D Clientes / C categoria); baixa (D Fornecedores / C Caixa-Banco pelo principal − desconto, D Fornecedores / C Descontos obtidos, D Juros-multas pagos / C Caixa-Banco; espelhado no receber); tarifa da baixa (D Tarifas / C Caixa-Banco). Caixa: só baixas, com a conta da categoria no lugar de Fornecedores/Clientes. Estorno de baixa: as mesmas linhas invertidas **na data do estorno**. Ficam fora: títulos cancelados, renegociação (origem `renegotiation` e marcas), abatimentos por crédito de devolução e transferências entre contas.
- Contas: `fin_categories.accountingCode` (campo novo opcional — a frente financeira pode criar o mesmo campo) ou o da categoria-mãe, senão a conta padrão; `financial_accounts.accountingCode` (novo, opcional), senão Caixa/Bancos padrão. Os códigos são editados na própria tela. Lançamento sem conta sai com o campo vazio e é listado como pendência.
- O arquivo é guardado em Arquivos (`kind = "dominio_export"`, download por `/api/files/[id]`), com registro em `integration_logs` e auditoria. Mesmo período e mesmos dados → mesmo conteúdo (ordem estável).

**Liga/desliga.** `feature.livroEntradas`, `feature.cteEntrada` e `feature.exportacaoDominio` (Parâmetros › Recursos, empresa/filial, **ligados por padrão** — aditivos; `FeatureKey` em `src/lib/server/features.ts`; menu Fiscal › Livro de entradas, Compras › CT-e de frete, Financeiro › Exportação Domínio). Desligados, telas e menus somem, nada novo é lançado e o pacote contábil volta a ter só as saídas; registros já feitos (notas sem estoque, CT-e, ajustes de custo, títulos) são mantidos.

**Banco (aditivo).** `receipts.entryKind`, `receipts.cteFreight`, `receipts.cteLinks`; coleção `inbound_ctes`; `fin_categories.accountingCode`; `financial_accounts.accountingCode`; tipo de movimento `cost_adjust`; origem `freight_cte` em títulos e movimentos.

## 35. Fase 7 — inventário em data-base (EST-05), central de relatórios e XLSX (PLA-09/PLA-11) e importação de cadastros e saldos (PLA-19) [Decisão]

**Inventário em data-base (EST-05)** — `Estoque › Inventário em data-base` (`/estoque/inventario-fiscal`), serviço `src/domain/inventory-fiscal.ts` (`fiscalInventory`, `compareWithCurrent`). Só consulta: nada é gravado e nenhuma estrutura nova foi criada.
- **Data-base** = fim do dia informado no fuso da instalação (`APP_TIMEZONE`): entram os movimentos com `occurredAt` < 00:00 do dia seguinte. Data futura é recusada. Atalhos "31/12 do ano anterior" e "Hoje".
- **Quantidade** de cada SKU × depósito = **soma das quantidades** dos movimentos até a data (o saldo nasce em zero e só muda por movimento — §6). É igual ao `balanceAfter` do último movimento quando as datas seguem a sequência e continua correta para movimentos lançados com data retroativa (carga histórica, saldo inicial importado com data).
- **Custo médio da data** = `avgCostAfter` do último movimento (maior `seq`) até a data; **valor** = quantidade × custo médio (centavos, metade para cima). **Saldo negativo** aparece sinalizado, não é valorizado e fica fora do livro impresso (aviso para corrigir por inventário).
- **Conferência**: na data de hoje o resultado tem de bater com `stock_balances` (mesma quantidade e mesmo valor físico × custo médio em cada saldo); a tela mostra o resultado da conferência e lista as diferenças (movimento com data futura ou saldo alterado fora de `postMovements`). Coberto por teste.
- **Filtros**: filial (mesma regra de Saldos: atual, outra permitida ou "todas" as permitidas), depósito, tipo de depósito (disponível/avarias), categoria (com subcategorias), NCM (completo ou início) e busca por produto/código/SKU/GTIN. Visões: itens, totais por NCM e totais por categoria (só saldos positivos).
- **Impressão** (`?print=1`): modelo simplificado do Livro de Registro de Inventário — cabeçalho com razão social, CNPJ e IE, "Estoques existentes em dd/mm/aaaa", linhas agrupadas por classificação fiscal (NCM) com discriminação, quantidade, unidade, valor unitário, valor parcial, subtotal por NCM e total geral. É documento de apoio; a escrituração oficial é do contador.
- **Exportação** `stock-fiscal-inventory` (CSV e XLSX) com os mesmos parâmetros da tela (`src/app/(app)/estoque/inventario-fiscal/params.ts`), exige "Exportar dados".
- **Fora do escopo/pendências**: mercadorias **em trânsito** entre filiais não estão em depósito e não entram (consultar Saldos › Em trânsito); mercadorias de terceiros em poder da empresa e da empresa em poder de terceiros não são distinguidas; valoração só pelo custo médio (sem "último custo"/"preço de venda"); inclusão no pacote contábil (`fiscal/export.ts`), bloco H do SPED e registro 74 do Sintegra ficam para FIS-22/FIS-23.

**Central de relatórios (PLA-09)** — `/relatorios` (antes redirecionava para Relatórios gerenciais; o menu ganhou "Central de relatórios" em Análise). Catálogo único em `src/lib/report-catalog.ts`: cada item aponta para a tela existente (não há relatório duplicado nem "assistente com SQL livre") e lista as exportações do registro `/api/export/[key]` com atalhos CSV/XLSX no recorte padrão da tela. Visibilidade pelas mesmas regras do menu: módulo (ver), operação especial (ex.: comissões) e recurso ligado. Busca por título/descrição/palavras e filtro por área.

**Exportação XLSX (PLA-11)** — `formato=xlsx` em qualquer `/api/export/[key]` gera a MESMA tabela do CSV (mesmas colunas, linhas, permissão "Exportar dados" e auditoria, que passa a citar "XLSX"); sem o parâmetro, o CSV é idêntico ao de antes. Gerador próprio `src/lib/xlsx.ts` (Office Open XML mínimo sobre o `jszip` que o projeto já usa — nenhuma dependência nova; não foi preciso recorrer ao formato XML Spreadsheet 2003): textos como `inlineStr` (nunca fórmula — sem injeção), valores em reais e percentuais como número com 2 casas (`#,##0.00`), quantidades em unidades (formato geral), datas e data/hora como data do Excel (dd/mm/aaaa e dd/mm/aaaa hh:mm, no fuso da instalação), cabeçalho em negrito, primeira linha congelada e filtro automático. As listagens com `DataTable` ganharam o botão "XLSX" ao lado de "Exportar".

**Importação de cadastros e saldos (PLA-19)** — `Administração › Importação de cadastros e saldos` (`/administracao/importacao`), serviço `src/domain/data-import.ts`.
- **Motor comum**: o leitor de CSV, a sugestão de mapeamento e a análise inicial saíram de `product-import.ts` para `src/domain/csv-import.ts` (`parseCsv`, `guessMappingFor`, `analyzeCsvFor`); `product-import.ts` reexporta `parseCsv` e mantém `guessMapping`/`analyzeCsv` com o mesmo resultado (teste de igualdade). Nada mudou na importação de produtos.
- **Tipos**: clientes, fornecedores, saldos iniciais de estoque, títulos a receber em aberto e títulos a pagar em aberto — cada um com modelo CSV para baixar, campos com apelidos de cabeçalho e campos obrigatórios. Gravação **só pelos serviços existentes**: `createCustomer`, `createSupplier`, `postInitialBalance` (movimento `initial` com custo; ganhou `reason`, `occurredAt` e `documentRef` opcionais — sem eles, o comportamento é o de antes) e `finance.createTitle` (`originType = "data_import"`, rótulo "Importação (implantação)" e link para o lote).
- **Fluxo**: arquivo → mapeamento → **prévia linha a linha sem gravar** (criar / ignorar / erro, com o motivo) → importação. O lote fica em `product_imports` com o campo novo `kind` (ausente = importação de produtos; a tela de produtos lista e abre só os lotes sem `kind`), número próprio (`dimport:<empresa>`) e resultado por linha (relatório de erros em `/administracao/importacao/[id]`, com link para o registro criado).
- **Lotes ≤ 100 operações por transação**: cada linha é gravada na sua própria transação (um cadastro; um movimento + saldo; um título + uma parcela), em lotes de 100 linhas; o progresso é gravado no fim de cada lote e reenviar o mesmo lote (mesma chave) retoma das linhas que faltam.
- **Idempotência por conteúdo**: cada linha tem chave natural — cliente/fornecedor: CPF/CNPJ, senão código, senão nome + e-mail/telefone (chave de idempotência do cadastro `dimport:<chave>`); saldo: SKU × depósito (um saldo inicial por saldo, só sem movimentos); título: tipo + cliente/fornecedor (ou nome) + documento + parcela + vencimento + valor (id do título derivado da chave). Reimportar o mesmo arquivo — inclusive como lote novo — vira "ignorar"; linhas repetidas dentro do arquivo são erro.
- **Regras por tipo**: documento inválido, e-mail, CEP, IBGE (7 dígitos), UF, datas (dd/mm/aaaa) e valores são validados por linha. PJ sem CNPJ e fornecedor sem documento entram como **rascunho**. Limite de crédito exige "Conceder/alterar limite de crédito". Homônimo sem documento só gera aviso. Saldos: produto por SKU, código do produto (uma variação) ou GTIN; serviço e kit são recusados; depósito da filial atual por código/nome (vazio = padrão); custo vazio = custo do cadastro; data do saldo opcional (não futura) — vale para o inventário em data-base; produto com lote entra "sem lote". Títulos: cliente/fornecedor pelo CPF/CNPJ **já cadastrado** (não encontrado = erro: importe os cadastros antes) ou só pelo nome (parte avulsa); uma linha = um título com uma parcela em aberto na filial atual; emissão vazia = hoje, competência = emissão; categoria financeira pelo nome e do tipo certo (receita/despesa); contas a pagar entram **aguardando autorização**, como as demais.
- **Permissões**: importar exige Administração › criar (só o perfil Administrador nos modelos padrão) **e** a permissão de criar no destino (clientes, fornecedores, financeiro; saldos: "Ajustar estoque" ou Estoque › criar). Saldos e títulos exigem filial selecionada. Nenhuma operação especial nova (sem mudança em `ACTIONS_ADDED_TO_TEMPLATES`).

**Liga/desliga** (Parâmetros › Recursos, empresa/filial, **ligados por padrão**): `feature.inventarioFiscal` (tela, menu, atalho na central e exportação — desligado, a exportação devolve vazia) e `feature.importacaoCadastros` (tela, menu e ações; o que já foi importado permanece). A central de relatórios e o XLSX não têm parâmetro (só acrescentam navegação e um formato de download).

## 36. Fase 7 — gestão financeira: taxas de cartão por bandeira/parcelas e arquivo da adquirente (FIN-24), plano de contas, DRE e aging (FIN-19/FIN-22) e fechamento de período (FIN-21) [Decisão]

**Taxas de cartão por bandeira × nº de parcelas (FIN-24).** Sem coleção nova: `payment_methods.feeTable` (json, opcional) — linhas `{ brand, minInstallments, maxInstallments, feeBps, settlementDays }` editadas em Financeiro › Cadastros › Meios de pagamento (cartões de débito e crédito). Bandeira vazia = qualquer bandeira; a comparação ignora caixa, acentos, espaços e pontuação, com apelidos (Master → Mastercard, Amex → American Express). Faixas da mesma bandeira não podem se sobrepor; taxa 0–20%; prazo 0–400 dias; parcelas até o máximo do meio; até 60 linhas.
- **Na venda** (`finalizeSale` → `cardFeeForSale`, `src/domain/card-fees.ts`): linha da bandeira informada no PDV que cobre o nº de parcelas → linha "qualquer bandeira" da faixa → **taxa e prazo únicos do meio** (`feeBps`/`settlementDays`, regra anterior, inalterada). O prazo da linha é o do 1º crédito; as demais parcelas seguem de 30 em 30 dias, como antes. Taxa = arredondar(valor × taxa), gravada em `sale_payments.feeAmount` (a mesma que `cardFeeByInstallment` rateia por parcela na tela de cartões e no fluxo previsto). Com tabela aplicada, o pagamento grava também `feeBps` e `feeRule` (ex.: "VISA 2–6x: 3,49% em 30 dia(s)") e o título do recebível cita a linha nas observações; sem tabela, nenhum campo novo é gravado. O parâmetro do recurso só é lido quando o meio tem tabela.
- **Conciliação com o arquivo da adquirente** (Financeiro › Arquivo da adquirente, `/financeiro/cartoes/adquirente`). Leitor genérico CSV em `src/domain/bank/acquirer.ts` com layout configurável (separador, cabeçalho, ordem da data, separador decimal e a coluna de cada campo); as colunas são sugeridas pelo cabeçalho e o último layout usado fica em `finance.acquirerLayout`. Campos: data da venda, **NSU/CV** (ou autorização), bandeira, parcela ("2/3", "2 de 3", "3", "à vista"), **valor bruto**, **taxa** (R$ ou "%" sobre o bruto) ou **valor líquido** (o que faltar é calculado; bruto − taxa ≠ líquido com mais de 1 centavo = linha inválida) e **data de crédito**. Linhas de total são ignoradas; valores negativos (cancelamento/chargeback) ficam inválidos para tratamento manual. Layout de exemplo (`;`, vírgula decimal, dd/mm/aaaa), também em `tests/fixtures/adquirente-exemplo.csv`:

  ```
  Data da venda;NSU;Autorização;Bandeira;Parcela;Valor bruto;Taxa;Valor líquido;Data de crédito
  10/10/2026;552001;A1B2C3;Visa;1/1;44,90;0,44;44,46;11/10/2026
  02/09/2026;000774411;;Mastercard;2/3;60,00;2,09;57,91;02/11/2026
  03/09/2026;774500;;Elo;1/1;129,90;3,5%;;03/10/2026
  ```
- **Casamento** (`src/domain/card-reconciliation.ts`): (1) NSU (sem zeros à esquerda) do pagamento da venda — ou `documentNumber` do título — e, sem NSU, a autorização; com vários recebíveis do mesmo NSU, restringe pela data da venda e pelo valor; a parcela é a informada ("k/n"), a única, ou a em aberto cujo saldo é o bruto (vencimento mais próximo do crédito); (2) sem NSU correspondente, valor bruto + data da venda (+ bandeira, nº de parcelas e parcela quando informados; sem data da venda, previsão a ±5 dias do crédito) — somente com **um** candidato. Situações: **casada** (parcela em aberto com saldo = bruto e crédito até hoje), **já liquidada**, **divergente** (bruto ≠ saldo, parcela cancelada/renegociada ou parcela do NSU inexistente), **sem correspondência**, **ambígua**, **crédito futuro** (reimportar a partir da data), **repetida no arquivo** e **inválida**. Diferença de taxa, de data prevista, de bandeira ou de nº de parcelas não impede a baixa: fica registrada como aviso na linha.
- **Baixa**: a liquidação de cartão de sempre (`settleInstallment`: principal = bruto, **taxa = a do arquivo** como lançamento de despesa separado, líquido na conta escolhida, data = data de crédito, forma "card_settlement"). Cada linha baixa na própria transação; erro de regra (ex.: período fechado) vira "erro na baixa" no relatório sem interromper as demais. Exige "Baixar títulos", alterar no Financeiro e filial definida.
- **Idempotência e relatório**: a importação fica em `bank_imports` (kind "acquirer", formato "acquirer_csv", arquivo original em `files`); identidade = SHA-256 do conteúdo + conta (`scopeKey` "acquirer:…"); reaplicar o mesmo arquivo devolve o resultado gravado; cada baixa tem chave `acq:<importação>:<parcela>` (retentativa de importação interrompida reconhece o que já baixou); outro arquivo com a mesma venda encontra a parcela "já liquidada". O relatório (`/financeiro/cartoes/adquirente/[id]`) lista todas as linhas ou "somente divergências" (não baixadas por problema + baixadas com diferença), com totais (bruto, taxas, líquido, taxa cobrada × prevista), impressão (`?print=1`) e CSV (`fin-acquirer-lines`). As importações da adquirente não aparecem na lista de extratos da conciliação bancária.

**Plano de contas ampliado (FIN-19).** Sem plano paralelo: `fin_categories` ganhou `code` (classificação, único por empresa, até 20 caracteres), `level` (1 = raiz, **até 6 níveis**) e `accountingCode` (conta no plano do contador); `cost_centers` ganhou `parentId`/`level` (**até 3 níveis**). O pai precisa ser do mesmo tipo (receita/despesa); ciclos são recusados; mover um ramo recalcula o nível dos descendentes; o tipo de categoria com subcategorias não muda. Categoria com filhas = **sintética**; folha = analítica (lançar em sintética continua permitido, para não alterar a operação). **Grupo do DRE efetivo** = o da categoria ou, sem grupo, o do ancestral mais próximo. Exportação do plano para o contador: `fin-chart-of-accounts`.

**DRE gerencial (FIN-22)** — Relatórios financeiros (`/relatorios/financeiros`, `computeDre` em `src/domain/finance-reports.ts`), por período e filial, colunas por mês (até 12), total e análise vertical (% da receita bruta).
- **Base única**: `competenceItems` (`src/domain/cashflow.ts`) — a mesma da visão "Competência" do fluxo de caixa (que passou a usá-la sem mudar o resultado): títulos não cancelados (exceto renegociações) pela competência, lançamentos diretos (vendas à vista, cancelamentos, devoluções pagas, tarifas) pela data e abatimentos de devolução pela data.
- **Classificação**: devoluções de venda (reembolso em conta ou abatimento do título) → **Deduções**; grupo efetivo da categoria; sem grupo: venda → Receita bruta, outra receita → Outras receitas, tarifa → Despesas financeiras, compra → fora do resultado, demais → Outras despesas. Categorias do grupo **CMV** (compras de mercadorias) e **Investimentos** ficam **fora do resultado** (informativo): compra vira estoque.
- **CMV** = custo registrado nos itens vendidos − custo dos itens devolvidos no período (`loadFacts`, mesma regra dos relatórios gerenciais, §16).
- Estrutura: Receita bruta − Deduções = Receita líquida; − CMV = Lucro bruto; − despesas operacionais/pessoal/administrativas/outras = Resultado operacional; ± receitas/despesas financeiras e outras receitas = **Resultado do período** (antes de IRPJ/CSLL). **Conferência**: resultado = resultado pela competência − itens fora do resultado − CMV (diferença exibida, sempre zero). Itens sem grupo no plano geram aviso.
- Filial pela filial do título/lançamento (no consolidado de quem enxerga todas as filiais, a empresa inteira). Impressão `?print=1` e CSV `fin-dre` (uma linha por item e competência + total). XLSX não implementado: não há padrão de XLSX em `src/exports`.

**Aging (FIN-22)** — abas "Aging — a receber" e "a pagar" (`computeAging`): saldo atual das parcelas abertas e parciais de títulos não cancelados, por faixa de dias de atraso na **data da posição** (padrão hoje): **a vencer** (≤ 0, inclusive vencendo no dia), **1–30**, **31–60**, **61–90** e **mais de 90**. Totais por faixa (atalhos de filtro), por cliente/fornecedor (com maior atraso) e por parcela (link para o título). Inclui recebíveis de cartão (pagador = adquirente) e contas a pagar ainda não autorizadas. A posição usa o saldo de hoje (não reconstrói saldos passados). Impressão `?print=1` e CSV `fin-aging`.

**Fechamento de período financeiro (FIN-21)** — Financeiro › Fechamento de período (`/financeiro/fechamento`, `src/domain/period-close.ts`).
- Parâmetro `finance.closedUntil` (empresa): data até a qual (inclusive) o financeiro está fechado. Só dias encerrados (até **ontem**): o dia corrente continua aberto para o PDV e as baixas do dia.
- **Verificação central única** `assertPeriodOpen`, no servidor, em: `postEntry` (todo lançamento em conta — baixas, estornos, vendas à vista, cancelamentos, devoluções pagas, transferências, sangria/suprimento com conta, avulsos e diferenças de conciliação; uma leitura por transação), `createTitle` (competência; inclui títulos manuais, de compra, de NF-e, de comissão e de devolução), `settleInstallment` (data da baixa: individual, lote, PDV, retorno CNAB, adquirente), `reverseSettlement` e `reverseEntry` (data **original** da baixa/lançamento), `updateTitle` (competência, categoria ou centro de custo de título do período, ou nova competência no período), `changeInitialBalance` (data antiga ou nova) e, antes de qualquer efeito, `confirmReceipt` quando o recebimento gera conta a pagar com nota emitida no período (não deixa estoque lançado com título pendente). Cancelamento de título e de venda **não** é bloqueado (pendência: decisão do contador).
- Mensagem "Período financeiro fechado até dd/mm/aaaa: … com data dd/mm/aaaa não pode ser gravado(a)…" (código `period_closed`).
- **Fechar/reabrir**: permissão nova **"Fechar e reabrir período financeiro"** (`finance.close_period`) — modelos Administrador, Financeiro, Sócio/Administrador do escritório e Financeiro do escritório (não Gerente); em `ACTIONS_ADDED_TO_TEMPLATES`. Avançar a data = fechamento (observação opcional); recuar ou remover = **reabertura com motivo obrigatório**. Cada evento é auditado (`period.close`/`period.reopen`, antes/depois, motivo) e guardado no histórico da tela (`finance.closeHistory`, últimos 100).

**Liga/desliga e reversão.** `feature.taxasCartao` (empresa/filial, **ligado** — sem tabela nada muda; desligado, a tabela é ignorada na venda e a tela da adquirente some), `feature.dre` (**ligado**, somente leitura) e `feature.fechamentoPeriodo` (empresa, **desligado por padrão** — muda a operação; desligado, nenhuma data é verificada, mesmo com `finance.closedUntil` gravado), no grupo "Recursos"; padrões em `FEATURE_DEFAULTS`. **Demonstração** (seed idempotente `seed/modules/finance-management.ts`): tabela de taxas por bandeira nos cartões de crédito (Visa/Mastercard 2,99% à vista e 3,49% em 2–6x; Elo 3,29%/3,89%; 30 dias) e débito (0,99%/1,29%, 1 dia); arquivo CSV de exemplo da adquirente gerado dos recebíveis em aberto (casadas, uma com taxa 5 centavos acima, uma com valor divergente, uma sem correspondência e a linha de total) guardado em `files` e oferecido em "Arquivo de exemplo" (a conciliação é feita pelo usuário na tela); códigos e contas contábeis no plano de contas, grupo sintético "Despesas administrativas" com a subcategoria "Material de escritório" (herda o grupo do DRE) e uma despesa do mês nela; centros de custo "Lojas › Loja Matriz/Loja Shopping".

## 37. Fase 2 — reforma tributária (IBS, CBS e IS — FIS-19), avisos prévios e rejeições (FIS-26/27) e glossário fiscal (PLA-08) [Decisão]

> **Validar com a contabilidade e em homologação** antes de ligar em produção. As regras abaixo são hipóteses de implementação com base na legislação e nas notas técnicas consultadas em 14/10/2026 (fontes ao final); a tabela de classificação (CST/cClassTrib por grupo tributário) precisa ser aprovada pela contabilidade.

**Nada muda para quem não aderiu.** Os grupos IBS/CBS/IS só são calculados e enviados quando, ao mesmo tempo: (1) o recurso `feature.reformaTributaria` está ligado (Parâmetros › Recursos, empresa/filial — **desligado por padrão**, registrado em `FEATURE_DEFAULTS`); (2) a configuração fiscal da empresa/filial marca a adesão (`fiscal_configs.reformAdherence`); (3) a data de início da adesão (`fiscal_configs.reformAdherenceFrom`, obrigatória com a adesão) já chegou; e (4) o item tem CST do IBS/CBS (do produto ou do grupo tributário) e o grupo está na vigência própria da reforma (`tax_groups.reformValidFrom`, vazia = imediata). Faltando qualquer condição, o documento sai exatamente como antes. **Reversão:** desligar o recurso ou a adesão — os campos cadastrados ficam inertes e o envio deixa de levar os grupos (inclusive de documentos já montados).

**Campos (todos opcionais, aditivos).**
- `tax_groups`: `ibsCbsCst` (CST do IBS/CBS, 3 dígitos da tabela da IT 2025.002), `cClassTrib` (6 dígitos, os 3 primeiros = CST — validado no cadastro), `ibsRateBps` (IBS de competência da UF), `cbsRateBps`, `isRateBps` (Imposto Seletivo), `ibsCbsRedBps` (percentual de redução de alíquota — pRedAliq; campo além da lista do plano, necessário aos CST de redução) e `reformValidFrom`.
- `fiscal_configs`: `reformAdherence` e `reformAdherenceFrom`. A adesão fica na configuração fiscal (herdada pela filial sem configuração própria), e não em `companies`, porque é ali que o envio já lê ambiente, séries e provedor.
- `products`: `ibsCbsCst` e `cClassTrib` próprios (sobrepõem os do grupo; alíquotas e vigência continuam vindo do grupo).
- Telas: bloco "Reforma tributária" no cadastro do grupo (Produtos › Cadastros auxiliares e Fiscal › Configurações › Tributação padrão), na aba Fiscal do produto (classificação efetiva e sobreposição) e o cartão de adesão em Fiscal › Configurações › Tributação padrão — todos visíveis só com o recurso ligado. Sem o bloco no formulário (recurso desligado), o servidor mantém os valores gravados.

**Cálculo** (função separada `computeItemReform`, `src/domain/fiscal/reform.ts`), feito DEPOIS de ICMS/PIS/COFINS, que não mudam:
- Base (vBC) = valor do item (produtos − desconto + frete + seguro + outras despesas, já rateados) − ICMS − PIS − COFINS + IS, nunca negativa — fórmula da regra de validação UB16-10 da NT 2025.002 (vProd + vFrete + vSeg + vOutro − vDesc − vPIS − vCOFINS − vICMS … + vIS). FCP, ICMS-ST, ICMS monofásico, II e ISSQN não são calculados pelo ERP e não entram. **Hipótese:** a própria regra UB16-10 aparece como "implementação futura, aguardando orientação normativa" e as fontes divergem sobre excluir PIS/COFINS em 2026 — confirmar com a contabilidade.
- IBS da UF = base × `ibsRateBps`; IBS municipal = 0 (em 2026 a alíquota de teste de 0,1% é estadual — LC 214/2025, art. 343); CBS = base × `cbsRateBps` (0,9% em 2026 — art. 346). Arredondamento ao centavo, metade para cima (`roundDiv`). As alíquotas de teste são sugeridas no cadastro (`TEST_RATES_2026`), nunca aplicadas sozinhas.
- CST 011, 200 e 210 com `ibsCbsRedBps`: alíquota efetiva = alíquota × (1 − redução), para IBS e CBS (pRedAliq/pAliqEfet). CST 000/010 ignoram a redução.
- CST 400, 410 e 550 (isenção, imunidade, suspensão): só CST e cClassTrib, sem valores. CST 220, 221, 510, 620, 800, 810 e 820 (alíquota fixa, diferimento, monofásico, transferência de crédito, ajustes, regime específico) **não são calculados nesta fase**: saem só CST e cClassTrib, com aviso no documento.
- IS (a partir de 2027): com `isRateBps`, base = valor do item, valor "por fora", somado à base do IBS/CBS; CST/cClassTrib do IS = os do grupo (**hipótese** — o IS tem tabela própria; aviso no documento).
- Em 2026 IBS/CBS/IS **não somam no total da nota** (vNF — regras VB01-10/W60-10): `valor_total`, `computeTotals`, títulos e financeiro ficam inalterados; os totais da reforma são calculados à parte (`reformTotals`).

**Documento.** O item guarda `ibsCbs` (CST, cClassTrib, base, alíquotas e valores) somente quando a adesão está vigente na montagem; o payload da Focus NFe (`toProviderPayload`) e o XML de simulação levam os grupos apenas se a adesão estiver vigente na data de emissão do documento (`reformActiveForDoc`). Nomes de campos conforme a documentação da Focus NFe (item: `ibs_cbs_situacao_tributaria`, `ibs_cbs_classificacao_tributaria`, `ibs_cbs_base_calculo`, `ibs_uf_aliquota`, `ibs_uf_valor`, `ibs_mun_aliquota`, `ibs_mun_valor`, `ibs_valor_total`, `cbs_aliquota`, `cbs_valor`, redução `*_percentual_reducao_aliquota`/`*_aliquota_efetiva`, IS `is_*`; raiz: `ibs_cbs_base_calculo`, `ibs_uf_valor_total`, `ibs_mun_valor_total`, `ibs_valor_total`, `cbs_valor_total`, `is_valor_total`) — **conferir em homologação**. XML de simulação: `<IBSCBS …/>` (e `<IS …/>`) no item e `<IBSCBSTot …/>` antes do total. Documento montado antes da adesão: "Atualizar do cadastro" recalcula os grupos. Optantes do Simples Nacional não estão sujeitos às alíquotas de teste de 2026 (art. 348, III) e a obrigatoriedade dos grupos para CRT 1/2/4 consta como "implementação futura" na NT — a adesão é opcional por empresa.

**Teste de igualdade.** `tests/fixtures/reforma-baseline.json` foi gravado com o código anterior (commit próprio) e contém payload, XML de simulação e totais de todos os SKUs do seed (mais 4 grupos de regime normal: CST 00, 20, 40 e 60), em NF-e interna, NF-e interestadual e NFC-e, com a empresa no Simples e no regime normal. `tests/tax-reform.test.ts` exige igualdade total sem adesão, com o recurso ligado sem adesão e com adesão sem o recurso; com adesão, igualdade total depois de remover só os campos e elementos da reforma.

**Avisos prévios (FIS-26/27)** — `validateWarnings` (`service.ts`), exibidos no formulário da NF-e (`buildNfe`) e no detalhe do documento (`currentWarnings`); **não bloqueiam** a transmissão (as pendências obrigatórias continuam em `validateDocument`, sem mudança — NCM ausente ou fora de 8 dígitos continua impedindo o envio, como antes):
- NCM de 8 dígitos inexistente na TIPI (capítulo 00, 77 ou acima de 97) — 778;
- CEST ausente em item com ST (CST/CSOSN 10, 30, 60, 70, 201–203, 500 ou CFOP 5401–5405/6401–6404) — 806; CEST fora de 7 dígitos;
- CFOP × destino: saída para outra UF com 5xxx (524), mesma UF com 6xxx (523), exterior sem 7xxx (e o equivalente nas entradas 1/2/3); NFC-e com CFOP fora de 5xxx (725);
- CST de 2 dígitos em empresa do Simples (590) e CSOSN em empresa do regime normal (591);
- GTIN do produto ou código de barras da variação com dígito verificador inválido (611);
- com adesão: item sem CST/cClassTrib do IBS/CBS, cClassTrib ausente ou de outro CST, CST não calculado, IS informado.

Catálogo de rejeições comuns (`SEFAZ_REJECTIONS` e `rejectionHelp` em `src/domain/help-content.ts`): código, mensagem resumida, causa provável e como resolver; artigo "Rejeições comuns da SEFAZ" e, no documento rejeitado, a causa e a solução do código retornado. Textos resumidos do MOC — a mensagem exata é a do retorno.

**Glossário (PLA-08):** `FISCAL_GLOSSARY` e artigo "Glossário fiscal" (CFOP, CRT, CST, CSOSN, CST de PIS/COFINS, NCM, CEST, GTIN, origem, base de cálculo, ST, MVA, DIFAL, FCP, IPI, PIS/COFINS, IBS, CBS, IS, CST do IBS/CBS, cClassTrib, pRedAliq, período de teste, tributos aproximados, ambientes, contingência, inutilização, CC-e, rejeição/denegação); artigo "Reforma tributária: IBS, CBS e IS nos documentos".

**Fora do escopo** (achados da Fase 0, item 2 — não alterados aqui): CST 10 sem ICMS próprio, operação interestadual com alíquota interna e PIS/COFINS com ICMS na base continuam como estão (Fase 7, com a contabilidade). DIFAL, FCP, ICMS-ST e IPI não são calculados.

**Fontes consultadas (14/10/2026):**
- LC 214/2025 — <https://www.planalto.gov.br/ccivil_03/leis/lcp/lcp214.htm> (art. 12, § 2º — exclusões da base; art. 343 — IBS estadual de 0,1% em 2026; art. 346 — CBS de 0,9% em 2026; art. 348 — compensação, dispensa do recolhimento para quem cumpre as obrigações acessórias e afastamento para o Simples). O portal estava indisponível na consulta (HTTP 503); os artigos foram conferidos em fontes secundárias: <https://www.reformatributaria.com/empresas-do-simples-nacional-nao-estao-obrigados-as-aliquotas-teste-de-ibs-cbs-em-2026/>, <https://juridicocerto.com/p/thiago-reis2/artigos/nao-recolher-ibs-e-cbs-em-2026-depende-de-que-a-condicao-do-art-348-8001>, <https://reformatributaria.sefin.ro.gov.br/wp-content/uploads/2025/12/Mudancas-DFe_ALISSON.pdf>.
- NT 2025.002-RTC (NF-e/NFC-e), versões 1.40 a 1.52, por fontes secundárias: <https://nfe.io/docs/documentacao/reforma-tributaria/conceitos-funcionais/nota-fiscal-de-produto/adequacao-nt-2025-002-rtc-v150/> (UB12-10/rejeição 1115 para CRT 3, VB01-10/W60-10, obrigatoriedade futura para CRT 1/2/4), <https://www.systax.com.br/?p=42952>. Regra UB16-10 (vBC, rejeição 1104): <https://buscadorncm.com.br/nfe/rejeicoes/1104>.
- Tabela CST/cClassTrib (IT 2025.002): <https://nfe.io/docs/documentacao/reforma-tributaria/conceitos-funcionais/tabelas-de-referencia/tabela-referencia-cst-classificacao-tributaria-ibs-cbs/>, <https://fenacon.org.br/wp-content/uploads/2026/01/IT-2025.002-v.1.40-Tabelas-de-Classificacao-do-IBS-e-da-CBS.pdf>.
- Focus NFe — campos e exemplo (CBS 0,9%, IBS da UF 0,1%, IBS municipal 0): <https://focusnfe.com.br/guides/reforma-tributaria/>, <https://campos.focusnfe.com.br/nfe/NotaFiscalXML.html>.
- ICMS × IBS/CBS em 2026 (SEFAZ-SP, RC 32931/2025 — IBS/CBS fora da base do ICMS em 2026; o ERP não altera o ICMS): <https://legislacao.fazenda.sp.gov.br/Paginas/RC32931_2025.aspx>.

**Pendências de validação:** PDF oficial da NT vigente no Portal Nacional da NF-e (não acessado diretamente); exclusão de PIS/COFINS da base em 2026; CST/cClassTrib do IS; datas de rejeição em produção por UF; tabela de classificação por grupo aprovada pela contabilidade; emissão autorizada em homologação pela Focus com os grupos (aceite da Fase 2).

## 38. Fase 7 — tributação completa: ICMS-ST/MVA, alíquota interestadual, FCP e PIS/COFINS sem ICMS (FIS-12), DIFAL (FIS-16), naturezas de operação (FIS-11/07) e crédito do Simples (FIS-13) [Decisão]

> **Validar com a contabilidade e em homologação** antes de ligar em produção. As regras abaixo são hipóteses de implementação com base na legislação consultada em 14/10/2026 (fontes ao final); o portal do CONFAZ estava indisponível (HTTP 503) e os textos dos convênios foram conferidos em fontes secundárias. Aceite da Fase 7: a contabilidade valida os três cenários (Simples, normal com ST, interestadual a consumidor).

**Nada muda para quem não ligar.** Três recursos por empresa/filial, todos **desligados por padrão** (`FEATURE_DEFAULTS` em `src/lib/core/settings.ts`, catálogo em Parâmetros › Recursos):
- `feature.tributacaoCompleta` — FIS-12 e FIS-16 (cálculo do ICMS do regime normal, ST, FCP, DIFAL, PIS/COFINS sem ICMS);
- `feature.naturezasOperacao` — FIS-11/07 (naturezas cadastradas no assistente da NF-e e natureza do grupo tributário);
- `feature.creditoSimples` — FIS-13 (pCredSN/vCredICMSSN e mensagem).
Sem eles, `buildItems` executa exatamente o cálculo anterior (os campos novos dos grupos e os parâmetros não são lidos). **Teste de igualdade:** `tests/fixtures/tributacao-baseline.json` foi gravado com o código anterior (commit "retrato de igualdade da tributação completa", antes de qualquer mudança no cálculo), reutilizando o harness da reforma (`tests/tax-reform-harness.ts`, ampliado de forma aditiva com os cenários interestadual 7%, consumidor final não contribuinte em BA e RJ e natureza "remessa para conserto", e com grupos que já trazem MVA, alíquota de ST, alíquotas por UF e natureza): 546 combinações (todos os SKUs do seed + grupos de regime normal + grupos da Fase 7; Simples e regime normal; NF-e interna, interestadual e a consumidor e NFC-e). `tests/tax-complete.test.ts` exige igualdade total sem os recursos e também com todos os parâmetros preenchidos e os recursos desligados. `tests/baseline-calculos.test.ts` e `tests/tax-reform.test.ts` (com o retrato da reforma) não foram alterados. **Reversão:** desligar o recurso — o cálculo volta ao anterior; os campos cadastrados ficam guardados; documentos já montados mantêm os valores da montagem até "Atualizar do cadastro".

**Campos (todos opcionais, aditivos).**
- `tax_groups`: `stMvaBps` (MVA original da ST), `stRateBps` (alíquota interna da ST na operação interna; vazio = alíquota do ICMS do grupo), `stBaseReductionBps` (redução da base da ST no CST 70), `ufRates` (json `{UF: {internalBps, fcpBps?, mvaAdjBps?}}` — alíquota interna do destino, FCP do destino e MVA ajustada informada), `operationKey` (natureza a que o grupo se destina). O campo existente `fcpRateBps` (antes só cadastrado) passa a ser usado com o recurso ligado.
- `fiscal_documents.operationKey` (natureza escolhida no assistente). Itens: `DocItem.tc` (FCP, ST, DIFAL, crédito do Simples e avisos — presente só com os recursos ligados e algo calculado). Totais: `icmsStBase`, `icmsSt`, `fcp`, `fcpSt`, `fcpUfDest`, `icmsUfDest`, `icmsUfRemet`, `credSn` (só quando algum item tem os campos).
- Parâmetros (settings, escopo empresa — Fiscal › Configurações › Operações): `fiscal.pisCofinsExcludeIcms` (bool), `fiscal.difalDefaultMode` (`fora` | `dentro`, padrão `fora`), `fiscal.difalModeByUf` (`{UF: modo}`), `fiscal.ufRates` (mesma tabela do grupo, usada quando o grupo não tem a UF), `fiscal.simplesCreditBps` (pCredSN), `fiscal.operationNatures` (tabela de naturezas; ausente = `DEFAULT_NATURES`).
- **Naturezas: tabela em settings + `tax_groups.operationKey`, sem coleção `operation_natures`.** A prioridade pedida (operação → produto → grupo) coube em `taxFor` com a tabela de naturezas e o grupo dedicado; uma coleção nova só seria necessária com regras por NCM/UF por natureza, fora do escopo.
- Telas: bloco "Tributação completa — ICMS-ST, MVA e alíquotas por UF" e campo "Natureza de operação do grupo" no grupo tributário (Produtos › Cadastros auxiliares e Fiscal › Configurações › Tributação padrão); aba **Operações** em Fiscal › Configurações (naturezas, DIFAL por UF, PIS/COFINS sem ICMS, tabela de alíquotas por UF, pCredSN) — visível só com algum recurso ligado; "Natureza cadastrada" no passo Operação do assistente da NF-e. Sem os blocos no formulário (recurso desligado), o servidor mantém os valores gravados (marcadores `tcBlock`/`natureBlock`, como o `reformBlock` da §37).

**Cálculo (função `computeItemComplete`, `src/domain/fiscal/tax-complete.ts`; regras puras em `tax-complete-codes.ts`).** Valores em centavos, arredondamento metade para cima; V = valor do item (produtos − desconto + frete + seguro + outras, já rateados).
- **ICMS próprio (regime normal)** nos CST 00, 20, **10 e 70** (corrige o achado 2 da Fase 0 — só com o recurso); CST 20/70 com a redução de base do grupo.
- **Alíquota interestadual** (Res. SF 22/1989 e 13/2012): 4% para origem 1, 2, 3 ou 8 (importados/conteúdo de importação > 40%); 7% de SP, RJ, MG, PR, SC e RS para N, NE, CO e ES; 12% nos demais casos. Requer a UF do destinatário (o assistente sempre informa); sem ela, aviso e alíquota interna. Origens 4–7 seguem a regra geral (**hipótese** — conferir 6/7 com a contabilidade).
- **FCP próprio:** só na operação interna, base do ICMS × `fcpRateBps`.
- **ICMS-ST** (NF-e de saída a destinatário que **não** é consumidor final — na interestadual, contribuinte): CST 10/70 (normal) e CSOSN 201/202/203 (Simples). Base ST = V × (1 + MVA) (− `stBaseReductionBps` no CST 70). Interna: MVA original e `stRateBps`. Interestadual: alíquota interna da UF de destino (`ufRates`) e MVA ajustada = [(1 + MVA) × (1 − ALQ inter) / (1 − ALQ intra)] − 1 (fórmula dos convênios/protocolos de ST — Conv. ICMS 142/2018 e SEFAZ-PE/SC), arredondada a 2 casas no percentual, ou a MVA ajustada informada na UF; **Simples usa a MVA original** (regra citada para o Conv. 142/2018 — conferir). ICMS-ST = base ST × alíquota − ICMS próprio; no Simples o ICMS próprio deduzido é presumido = V × alíquota interestadual (ou interna). FCP-ST = base ST × FCP (do destino, na interestadual; do grupo, na interna) − FCP próprio. Sem MVA ou alíquota da UF: não calcula e avisa. **ICMS-ST e FCP-ST somam no total da nota (vNF)**, nos títulos e nos pagamentos — o resto do total não muda. NFC-e não calcula ST (o ICMS próprio do CST 10/70 sim).
- **DIFAL** (EC 87/2015; Conv. ICMS 236/2021; LC 190/2022) — regime normal, NF-e de saída interestadual a consumidor final **não contribuinte** (indIEDest 9), itens com ICMS próprio; V = base do ICMS próprio. **Por fora** (base única, padrão): vICMSUFDest = V × (ALQ intra − ALQ inter) — caso da fonte 110 × (18% − 7%) = 12,10. **Por dentro** (base dupla, por UF): ICMS origem = V × ALQ inter; base = (V − ICMS origem) / (1 − (ALQ intra + FCP)); DIFAL = base × ALQ intra − ICMS origem (exemplo da fonte: 100 − 12 = 88 / 0,82 = 107,32; DIFAL 7,32). **Hipótese:** o FCP do destino entra no divisor da base dupla. FCP do destino = base × pFCPUFDest. Partilha 100% destino (pICMSInterPart 100, vICMSUFRemet 0). O DIFAL **não** soma no vNF. Sem alíquota interna da UF (grupo ou tabela da empresa): aviso, sem DIFAL. Simples Nacional não calcula DIFAL (ADI 5464 — **hipótese** a confirmar com a contabilidade e por UF).
- **PIS/COFINS sem ICMS** (parâmetro separado; regime normal; tema 69 do STF): base = V − ICMS próprio destacado (sem ICMS-ST/DIFAL). Afeta também a base do IBS/CBS (§37), que deduz PIS/COFINS.
- **Crédito do Simples** (LC 123/2006, art. 23; Res. CGSN 140/2018): NF-e, empresa do Simples, CSOSN 101 e 201: pCredSN = `fiscal.simplesCreditBps` (alíquota do Anexo na faixa do mês anterior — atualizar todo mês), vCredICMSSN = V × pCredSN; mensagem nas informações complementares: "DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL. PERMITE O APROVEITAMENTO DO CRÉDITO DE ICMS NO VALOR DE R$ X, CORRESPONDENTE À ALÍQUOTA DE Y%, NOS TERMOS DO ART. 23 DA LEI COMPLEMENTAR Nº 123, DE 2006." (somada ao texto do usuário). Sem percentual: aviso. O total não muda. O ERP não verifica se o destinatário pode aproveitar o crédito (§ 1º do art. 23).
- **Naturezas** (FIS-11/07): prioridade item (grupo escolhido manualmente) → grupo da natureza (`operationKey`, ativo, do mesmo regime) → CFOP/CST padrão da natureza → CFOP do produto (só venda) → grupo do produto/padrão. O tipo da natureza (venda, devolução, transferência, compra, outra) substitui o tipo derivado da origem no CFOP padrão. "Venda" sem CFOP/CST próprios = comportamento atual. Tabela padrão (hipóteses de CFOP/CST — validar): venda, venda de produção (5101/6101), devolução de venda (1202/2202), devolução ao fornecedor (5202/6202), remessa para conserto (5915/6915, CST 50 / CSOSN 900), retorno de conserto (1916/2916), demonstração (5912/6912), bonificação (5910/6910), transferência (CFOP pela regra atual), consignação (5917/6917), compra, outras saídas (5949/6949, CST 90 / CSOSN 900).

**Payload (Focus NFe) e XML de simulação** — nomes conferidos em <https://campos.focusnfe.com.br/nfe/NotaFiscalXML.html> (conferir em homologação). Item: `icms_modalidade_base_calculo` 3 também nos CST 10/70, `icms_reducao_base_calculo` também no 70; `fcp_base_calculo`/`fcp_percentual`/`fcp_valor`; `icms_modalidade_base_calculo_st` 4 (MVA), `icms_margem_valor_adicionado_st`, `icms_reducao_base_calculo_st`, `icms_base_calculo_st`, `icms_aliquota_st`, `icms_valor_st`, `fcp_base_calculo_st`, `fcp_percentual_st`, `fcp_valor_st`; grupo ICMSUFDest: `icms_base_calculo_uf_destino`, `fcp_base_calculo_uf_destino`, `fcp_percentual_uf_destino`, `icms_aliquota_interna_uf_destino`, `icms_aliquota_interestadual`, `icms_percentual_partilha`, `fcp_valor_uf_destino`, `icms_valor_uf_destino`, `icms_valor_uf_remetente`; Simples: `icms_aliquota_credito_simples`, `icms_valor_credito_simples`. Raiz: `icms_base_calculo_st`, `icms_valor_total_st`, `fcp_valor_total`, `fcp_valor_total_st`, `fcp_valor_total_uf_destino`, `icms_valor_total_uf_destino`, `icms_valor_total_uf_remetente`; mensagem do crédito em `informacoes_adicionais_contribuinte`. XML de simulação: `<FCP/>`, `<ICMSST/>`, `<ICMSUFDest/>`, `<CredSN/>` no item, `<ICMSTotComp/>` e `<infCpl>` antes do total. Avisos do que não pôde ser calculado aparecem nos avisos prévios da NF-e (não bloqueiam).

**Fontes consultadas (14/10/2026):**
- MVA ajustada — fórmula: SEFAZ-PE <https://www.sefaz.pe.gov.br/Servicos/Substituicao-Tributaria>; SEF-SC (origem no Conv. ICMS 61/2013) <https://legislacao.sef.sc.gov.br/legtrib_internet/html/Expo_mo/2018/dec_18_1607_em_18_0044.pdf>; Simples com MVA original (Conv. 142/2018, cláusula décima primeira, § 1º, segundo fórum técnico — conferir no texto oficial) <https://www.contabeis.com.br/forum/tributos-estaduais-municipais/356937/mva/>. Texto oficial do Conv. 142/2018 (CONFAZ indisponível na consulta): <https://www.confaz.fazenda.gov.br/legislacao/convenios/2018/CV142_18>.
- DIFAL — base única × base dupla e exemplos: <https://www.contabeis.com.br/forum/tributos-estaduais-municipais/403791/difal-nao-contribuinte-calculo-por-dentro/>, <https://tributei.net/blog/como-calcular-o-difal-por-dentro-por-fora>, acórdão CC-MG 25.255/25/3ª <https://www.fazenda.mg.gov.br/secretaria/conselho_contribuintes/acordaos/2025/3/25255253.pdf>; Conv. ICMS 236/2021 (texto oficial indisponível na consulta) <https://www.confaz.fazenda.gov.br/legislacao/convenios/2021/CV236_21>.
- Alíquotas interestaduais 4/7/12% (Res. SF 22/1989 e 13/2012; ADI 4.858): <https://taxup.com.br/solucoes/reforma-tributaria/tabela-icms-interestadual/>, <https://netcpa.com.br/colunas/e-constitucional-reducao-de-aliquotas-interestaduais-de-icms-de-bens-importados/11390>.
- Crédito do Simples (pCredSN/vCredICMSSN, art. 23 da LC 123 e mensagem): SEFAZ-SP RC 29823/2024 <https://legislacao.fazenda.sp.gov.br/Paginas/RC29823_2024.aspx>, RC 30793/2024 <https://legislacao.fazenda.sp.gov.br/Paginas/RC30793_2024.aspx>, <https://ajuda.alterdata.com.br/interfacenetbase/nf-e/credito-de-icms-do-simples-nacional>.
- Campos Focus NFe: <https://campos.focusnfe.com.br/nfe/NotaFiscalXML.html>.

**Pendências de validação:** textos oficiais do Conv. ICMS 142/2018 e 236/2021 (CONFAZ fora do ar na consulta); FCP no divisor do DIFAL por dentro e modo do DIFAL de cada UF de destino; DIFAL para optantes do Simples; MVA ajustada para o Simples; ST a consumidor final em operação interna; CST/CSOSN padrão das naturezas (remessa, demonstração, consignação); IPI na base da ST (o ERP não calcula IPI); conteúdo de importação (origens 6/7); tabela de alíquotas internas por UF (o ERP não traz valores — cadastrar); emissão autorizada em homologação pela Focus com ST, FCP, ICMSUFDest e crédito do Simples.

## 39. Cadastro de depósitos por filial, venda com complemento do almoxarifado, recebimento no depósito escolhido e transferência entre depósitos [Decisão]

> Decisões aprovadas pelo usuário em 14/10/2026. **Nada muda para a filial que só tem os depósitos padrão** (Depósito principal + Avarias): a venda só lê, a mais, a lista de depósitos de venda/almoxarifado da filial; o item da venda é gravado como antes (sem `warehouseSplit`) e a saída usa a mesma chave de idempotência (`sale:<venda>:<seq>`). `tests/baseline-calculos.test.ts` e todos os testes anteriores seguem sem alteração.

**Tipos de depósito** (tipo = `warehouses.kind` + `warehouses.purpose`; campos aditivos `purpose`, `salePriority`, `notes`):

| Tipo | kind / purpose | Disponível para venda | Recebe compra | Pode ser padrão (filial/terminal) |
|---|---|---|---|---|
| Venda | `available` / `sale` (ou sem `purpose`, como os antigos) | sim | sim | sim |
| Almoxarifado / reserva | `available` / `storage` | **sim** (completa a venda) | sim | sim |
| Uso e consumo | `consumption` / `consumption` | **não** | sim | não |
| Avarias | `damaged` (o do sistema, criado com a filial) | não | não | não |

- O disponível da filial (`availableMap`) continua sendo a soma dos depósitos `kind = "available"` (venda + almoxarifado). Uso e consumo fica fora do disponível, da reposição/curva de compras (`replenishment.ts` lê só `kind = "available"`) e do alerta de mínimo, mas aparece no inventário em data-base, nos saldos (filtros "Tipo de depósito" e "Depósito") e nos relatórios de estoque, que já trabalham por depósito.
- Não é possível cadastrar outro depósito de avarias nem transformar um depósito em avarias; o "Avarias" do sistema não muda de tipo e não pode ser desativado (recebe devoluções e transferências com avaria).

**Cadastro** (Administração › Empresas › filial › aba Operação › quadro Depósitos; `src/domain/warehouses.ts`): novo depósito, editar (nome, código, tipo, prioridade de baixa, observações), tornar padrão da filial, desativar/reativar; o quadro mostra o saldo por depósito (itens com saldo, unidades, valor ao custo médio, reservado) com link para Estoque › Saldos filtrado pelo depósito. Permissão nova **`stock.warehouses`** ("Cadastrar, editar e desativar depósitos") nos perfis Gerente e Administrador (o Administrador recebe todas as operações de loja; perfis já gravados recebem pela sincronização de modelos — `ACTIONS_ADDED_TO_TEMPLATES`). A operação é conferida no perfil da empresa da filial (`branchAdminCtx` + `requireAction`); ver os depósitos continua para quem vê a filial e o estoque. **Travas no servidor:**
- código obrigatório, até 20 letras/números/hífen/sublinhado, **único na filial** (sem diferenciar maiúsculas); nome até 120 caracteres; prioridade 1–99 (padrão 1 para venda, 2 para almoxarifado);
- **desativar** exige: saldo físico zero, nada reservado e nada em trânsito para o depósito (a mensagem lista os itens e orienta transferir — Estoque › Transferências › Entre depósitos), nenhum inventário em andamento, não ser o padrão da filial nem o padrão de algum terminal, e não ser o último depósito de **venda** ativo da filial;
- **toda filial mantém ao menos um depósito de venda (`purpose sale`) ativo** — vale para desativar e para mudar o tipo do último depósito de venda;
- mudar entre "disponível" (venda/almoxarifado) e uso e consumo exige o depósito sem saldo/reserva/trânsito e não ser padrão da filial nem de terminal; venda ↔ almoxarifado pode com saldo (continua no disponível);
- o depósito padrão da filial (`branches.defaultWarehouseId`, inclusive pelo formulário da filial) e o do terminal (`terminals.defaultWarehouseId`) só aceitam venda ou almoxarifado ativos — os seletores só oferecem esses (terminal antigo com outro depósito continua editável enquanto o depósito não for trocado).

Todas as alterações são auditadas (`warehouse.create`, `warehouse.update` com antes/depois, `warehouse.deactivate`/`warehouse.activate` com motivo, `warehouse.set_default`) e aparecem na linha do tempo da filial.

**Venda com complemento** (`planSaleSplit` em `src/domain/sales.ts`; regras puras em `src/domain/warehouse-rules.ts`):
- A baixa tira **primeiro do depósito do terminal** (ou do padrão da filial, se o terminal não tiver) e **completa com os demais depósitos `available` ativos da filial por `salePriority` (menor primeiro), depois pelo código**. Disponível de cada depósito = físico − reservado (mais a reserva do próprio atendimento/pedido de venda no depósito em que foi feita); nenhum depósito complementar fica negativo. O que faltar (só com "venda sem saldo" permitida, como hoje) fica no depósito do terminal — o único que pode ficar negativo. As linhas são atendidas na ordem da venda, consumindo o disponível de cada depósito. A conferência de estoque da venda (soma da filial) não mudou.
- **Gravação:** `sale_items.warehouseSplit` = `[{ warehouseId, qty }]` (depósito do terminal primeiro, depois a ordem de baixa) **somente quando algo sai de outro depósito** além do terminal; `sale_items.warehouseId` continua sendo o depósito do terminal. Kit: a divisão é por componente (`components[].warehouseSplit`). Movimentos por depósito: a parte do terminal mantém a chave atual (`sale:<venda>:<seq>` / `…:<seq>:<sku do componente>`); as partes complementares recebem o sufixo `:w<10 primeiros caracteres do id do depósito>` (idempotente; limite de 120 caracteres da chave respeitado).
- **Lotes:** FEFO dentro de cada depósito; o lote escolhido no PDV vale para a parte do depósito do terminal (onde foi conferido); as partes complementares saem por FEFO.
- **Hipótese (concorrência):** a divisão é calculada na conclusão da venda e lançada pela tarefa de efeitos logo depois; as saídas seguem a regra de hoje (a venda já concluída sempre baixa). Uma venda simultânea que consuma o mesmo depósito complementar entre a conclusão e os efeitos pode deixá-lo negativo — como já pode ocorrer hoje com o depósito do terminal.
- **Reservas** (pedido de venda, pré-venda, transferência) continuam no depósito em que foram feitas; a venda que importa a pré-venda/pedido conta a própria reserva como disponível no depósito dela.

**Cancelamento e devolução** voltam ao **depósito de origem** de cada parte, com o `sourceMovementId` da parte correspondente (os lotes voltam aos lotes de onde saíram). Se o depósito de origem estiver desativado ou não for mais de venda/almoxarifado, a parte volta ao depósito padrão da filial. Avaria vai para o depósito de avarias (guardando a origem de cada parte). Item **sem** divisão: o cancelamento é idêntico ao atual; a devolução em bom estado volta ao depósito do item (o do terminal) — antes ia sempre ao padrão da filial, o que só difere quando o terminal usa outro depósito.
- **Devolução parcial — regra escolhida: ordem inversa da baixa (LIFO).** A devolução preenche primeiro os depósitos complementares, do último de onde a venda tirou para o primeiro, e por último o depósito do terminal; devoluções anteriores do item (qualquer condição) ocupam as primeiras posições dessa ordem. Exemplo: venda de 5 = 2 do principal + 3 do almoxarifado → devolve 2: voltam 2 ao almoxarifado; devolve mais 2: 1 ao almoxarifado e 1 ao principal; o último volta ao principal. Motivo: repõe primeiro o estoque guardado que completou a venda e mantém a regra determinística (sem arredondamento de proporção). Kit: a mesma regra por componente. As partes ficam gravadas na linha da devolução (`returns.lines[].parts` / `componentParts`: destino, depósito de origem e quantidade).

**Recebimento de compras:** a pessoa escolhe o **depósito de destino** na criação (Receber mercadorias — XML, chave ou manual; vazio = o do pedido vinculado ou, sem pedido, o padrão da filial) e na conferência ("Depósito de destino"), entre os **ativos da filial que recebem mercadoria (venda, almoxarifado, uso e consumo — não avarias)**; a conclusão dá entrada nele. O servidor recusa avarias, depósito desativado ou de outra filial na criação e na conferência, e a conclusão fica pendente se o destino tiver sido desativado depois de escolhido. O seletor de depósito do pedido de compra também deixou de oferecer avarias.

**Transferência entre depósitos da mesma filial** (`transferBetweenWarehouses` em `src/domain/transfers.ts`; Estoque › Transferências › **Entre depósitos**, tela `/estoque/transferencias/depositos`): origem, destino (ativos, da filial selecionada — inclusive avarias e uso e consumo), itens/quantidades (lote opcional) e motivo obrigatório. **Imediata, sem trânsito**, numa única transação (até 15 linhas): `transfer_out` na origem pelo custo médio vigente, **sem consumir o reservado** (físico − reservado ≥ quantidade), e `transfer_in` no destino pelo mesmo custo (recompõe o custo médio do destino), nos **mesmos lotes** que saíram (lote escolhido — conferido no saldo do lote — ou FEFO). Idempotente pela chave do formulário (id determinístico) e auditada (`transfer.warehouse`). Reaproveita a coleção `transfers` com `kind = "warehouse"` (campos aditivos `kind`, `reason`), já "recebida"; aparece na lista de transferências (filtro "Tipo": entre filiais / entre depósitos) e tem tela de consulta própria. Separar, expedir, receber, cancelar, documento de referência e NF-e não se aplicam (recusados no servidor); para desfazer, faz-se a transferência inversa. A transferência entre filiais não mudou.

**Demonstração:** o módulo `src/domain/seed/modules/warehouses.ts` (idempotente) cria o "Almoxarifado" (código ALMOX, almoxarifado / reserva, prioridade 2) na Matriz com saldo de caderno (40) e caneta (60): vender no PDV da Matriz mais cadernos do que há no Depósito principal completa a baixa pelo almoxarifado.

**Testes:** `tests/warehouses.test.ts` — cadastro, edição, código duplicado e permissão (caixa e estoquista recusados, gerente ok); travas de desativação; disponível com almoxarifado e sem uso e consumo; venda com complemento, ordem por prioridade, reservado não usado e negativo só no principal; venda que cabe no terminal sem divisão; devolução parcial/total e cancelamento aos depósitos de origem; kit e lote com divisão; recebimento no depósito escolhido; transferência entre depósitos com lote, reservado, idempotência e custo médio; demonstração.

## 40. Entrada de mercadoria com nota a confirmar (mercadoria chega antes da nota do fornecedor) [Decisão]

> Decisões aprovadas pelo usuário em 14/10/2026; ajustes de 15/10/2026: (1) conta a pagar **já autorizada continua autorizada** quando a confirmação com a nota muda o valor; (2) a nota **pode ser confirmada antes da data** da entrada prevista. **Toda venda continua com NFC-e/NF-e**: não existe venda sem documento fiscal nem estoque separado "sem nota". Esta função só registra a ENTRADA antes de o documento do fornecedor chegar e a regulariza quando ele chega. Recebimentos com XML, com/sem pedido e notas sem estoque não mudam; `tests/baseline-calculos.test.ts` e os testes anteriores seguem sem alteração.

**Onde fica (sem tabela nova).** A entrada é um recebimento comum (`receipts`, origem manual, sem pedido) com campos aditivos: `documentStatus` (`"pending_invoice"` = aguardando nota; `"confirmed"` = nota confirmada depois da entrada; ausente = recebimento como antes), `entryAt` (data/hora da entrada), `invoiceDueAt` (prazo para a nota), `invoiceConfirmedAt`/`invoiceConfirmedBy` e `invoiceConfirmation` (memória da comparação e da decisão). Situação nova do recebimento `status = "scheduled"` (entrada prevista). Títulos ganham `provisional` (valor provisório até a nota) e `forecast` (conta PREVISTA). Serviço: `src/domain/pending-invoice.ts`; reaproveita `manualItems`, `recompute`/`computeReceipt`, `confirmReceiptEffects` (a mesma conclusão do recebimento, sem a conferência de permissão) e `buildReceiptInstallments`. Enquanto aguarda a nota, `orderLink` fica ausente ("não se aplica"); na confirmação passa a `"without_order"`.

**Lançamento** (Compras › Receber mercadorias › **Nota a confirmar**; atalho no painel): fornecedor, depósito de destino (o seletor do §39 — venda, almoxarifado ou uso e consumo), itens (SKU, quantidade, custo previsto, desconto), frete/outras despesas/desconto, condição e forma de pagamento, **data e hora da entrada** e, se já souber, número/série/chave da nota (chave validada: dígito verificador, CNPJ do fornecedor, única na empresa). Idempotente pela chave do formulário (ou pela chave de acesso). Os itens nascem conferidos (não há etapa de conferência). Prazo da nota = data da entrada + `purchase.pendingInvoice.dueDays`.

**Data define previsto × realizado.**
- **Atual ou passada** (até 1 minuto à frente do relógio do servidor): entrada **realizada na hora** — mesma conclusão do recebimento (`confirmReceiptEffects`): movimento `purchase` no depósito escolhido com `occurredAt = entryAt` (o inventário em data-base enxerga a data real), custo médio pelo custo previsto (com frete/despesas/desconto rateados — §14), conta a pagar pelo valor previsto, com parcelas pela condição a partir da **data da entrada**, marcada **provisória** (`provisional`). **Fechamento de período (§36):** data em período financeiro fechado é recusada antes de qualquer efeito (`assertPeriodOpen` na data da entrada).
- **Futura** (até 180 dias): entrada **PREVISTA** (`status = "scheduled"`) — não mexe no saldo físico nem no custo médio; a quantidade aparece como **"a chegar"** por SKU e depósito (coluna e filtro em Estoque › Saldos; aviso na aba Estoque do produto); a conta a pagar nasce **prevista** (`forecast` + `provisional`): entra no fluxo de caixa previsto (parcelas em aberto) e **não pode ser baixada** (`settleInstallment` recusa com `title_forecast`). Pode ser cancelada (motivo obrigatório; cancela o título previsto) — também depois de a nota ter sido confirmada antes da data: nada entrou no estoque, o título previsto é cancelado e a **nota fica registrada no histórico** do recebimento cancelado (número/série/chave, `invoiceConfirmation`, XML em Arquivos, auditoria); a chave é liberada (`scopeKey` do cancelado), de modo que a mesma NF-e pode ser lançada em outro recebimento.
- **Realização** (`realizeEntry`, idempotente): quando a data/hora chega, a **rotina diária** `purchases.pending_invoice` (cron `/api/jobs`) e também a **abertura do recebimento** e do painel realizam a entrada: `scheduled → draft → confirmed` pela mesma conclusão (estoque e custo médio pelo custo previsto, `occurredAt = entryAt`), e o título passa de previsto para **efetivo** (continua provisório até a nota). Se a nota **já foi confirmada antes da data**, os itens já estão pelos valores da nota: o estoque e o custo médio entram pelo **custo de entrada da nota** (sem `cost_adjust`, pois não há diferença a ajustar), o último custo do SKU é o da nota e o título fica efetivo **pelo valor da nota** (já não provisório); a competência da conta (e o fechamento de período) segue a **data da entrada**. Repetir não lança nada (movimentos por `receipt:<id>:<item>`, título por `purchase_receipt:<id>`). Auditoria `receipt.pending_invoice_realize`.

**Venda antes da nota:** normal — a venda baixa o estoque e emite NFC-e/NF-e como sempre. O PDV mostra, só como informação, "entrada aguardando nota" no item.

**Confirmar com a nota** (no recebimento; permissão `purchase.confirm_invoice`; depois da entrada realizada **ou antes, na entrada prevista** — ver abaixo; entrada prevista cuja data/hora já chegou é realizada antes de comparar):
- **XML** (`parseNfeXml`, mesmas validações da importação: não denegada; homologação só em empresa de demonstração; destinatário desta empresa; **emitente = fornecedor da entrada**; chave única na empresa) ou **dados informados** (número, série, chave opcional validada, emissão, frete/outras/desconto, total e quantidade/custo por item).
- **Casamento dos itens** (XML): vínculo do fornecedor (`supplier_products`, com fator de conversão) → GTIN → código do item → SKU; associação manual por item da nota (ou "sem correspondência", que impede a confirmação). Itens da nota do mesmo item da entrada são somados.
- **Custo**: custo de entrada pela nota = mesmo cálculo do recebimento (`computeReceipt`: rateio do frete/despesas/desconto da nota pelo valor da linha). **Diferença de custo** das unidades que entraram = custo de entrada pela nota (proporcional às unidades que entraram) − custo de entrada previsto (sem CT-e). Ajuste do custo médio **pela mesma regra do CT-e (§34)**: a fração das unidades ainda em estoque no depósito (mín(saldo, entrou) ÷ entrou) entra por um movimento `cost_adjust` (quantidade 0, origem `receipt_invoice`, idempotente por recebimento × item); a fração já vendida/baixada fica registrada como **não absorvida** (`invoiceConfirmation.results`, para o ajuste contábil do CMV). Diferente do CT-e, o ajuste pode ser **negativo** (nota mais barata): `postMovements` aceita valor negativo só com `allowCostReduction`, nunca deixando o valor do estoque negativo. O último custo do SKU é atualizado só se ainda for o desta entrada (com `price_history`); o vínculo/código do fornecedor é aprendido.
- **Quantidade diferente**: a diferença é mostrada e exige decisão por item — **ajustar o estoque** (movimento `adjust_in`/`adjust_out` pela diferença, com motivo, origem `receipt_invoice`; entrada pelo custo da nota; saída respeitando o reservado), **devolver ao fornecedor** (só quando a nota tem menos do que entrou; a NF-e de devolução é emitida pelo fluxo existente do recebimento — link "Devolver ao fornecedor") ou **manter** (justificativa obrigatória). A permissão "Confirmar com a nota e aprovar divergências" é a aprovação do ajuste.
- **Antes da data (entrada PREVISTA, `status = "scheduled"`)**: o botão "Confirmar com a nota" aparece também na entrada prevista, com explicação curta. Como nada entrou no estoque, a confirmação (mesmas validações do XML/dados informados e o mesmo **casamento de itens** e associação manual) **grava a nota** (XML/chave/número/série/emissão/valores), **substitui as quantidades e os custos previstos dos itens pelos da nota** (o previsto fica no item: `plannedQty`/`plannedUnitCost`; item previsto que não consta na nota sai do previsto — quantidade zero; nota sem nenhum item da entrada é recusada), com frete/outras/desconto da nota rateados como no recebimento. **Divergência de quantidade numa entrada prevista apenas atualiza o previsto** — não há decisão de ajuste/devolução, ajuste de estoque nem `cost_adjust`. O título previsto é **corrigido para o valor/parcelas da nota** (duplicatas do XML ou condição a partir da emissão) e **continua PREVISTO** até a data (não pode ser baixado), deixando de ser provisório; o "a chegar" passa a mostrar a quantidade da nota; `documentStatus = "confirmed"` e a entrada continua prevista. Na data, a rotina/abertura existentes realizam a entrada pelos valores da nota (ver **Realização**). Total da nota diferente da soma dos itens e encargos: a conta segue o total da nota (`differenceAction = "pay_invoiced"`, com a justificativa gravada nas observações). Idempotente (a nota é gravada numa transação que exige a entrada ainda prevista; o título só é corrigido enquanto provisório; confirmar de novo devolve o recebimento) e auditado (`receipt.invoice_confirm` com antes/depois e `scheduled: true`; `title.invoice_revise`). Se a entrada for realizada entre a comparação e a gravação, a decisão é descartada e a nota deve ser comparada de novo (regra da entrada realizada).
- **Conta a pagar**: corrigida para o **total da nota** (vNF; sem XML, o total informado ou a soma dos itens e encargos), com as **duplicatas do XML** quando houver (reescalonadas se não fecharem) ou a condição de pagamento a partir da emissão. Sem baixas: as parcelas são substituídas (as que sobram, canceladas). Com parcela paga: as pagas ficam e a diferença vai para as em aberto (acréscimo na última em aberto — ou parcela nova; redução da última para a primeira); valor já pago acima da nota é recusado (registrar devolução/crédito no financeiro). Conta **já autorizada continua autorizada** com o valor novo (decisão do usuário, 15/10/2026 — não volta para "a autorizar"); a auditoria `title.invoice_revise` registra o **valor anterior e o novo** (com as parcelas), a situação da autorização e **quem confirmou** (usuário da confirmação, também no resumo), e as observações do título anotam "autorização mantida". A competência da conta precisa estar em período aberto (§36). O título deixa de ser provisório.
- **Recebimento**: grava número/série/emissão/chave (e o XML em Arquivos), totais e itens pelos valores da nota (custo de entrada efetivo), `documentStatus = "confirmed"`. A partir daí é um recebimento comum para o **livro de entradas** (pela data da entrada — `confirmedAt = entryAt`), o **resumo por CFOP** (CFOP convertido do XML) e o **pacote contábil** (XML em `xml-entradas/nfe`). Antes da nota, a entrada fica **fora do livro** e é listada à parte ("aguardando a nota", também no LEIA-ME do pacote).
- **Idempotência**: a decisão é gravada no recebimento (`invoiceConfirmation.state = "applying"`) antes dos efeitos; uma retentativa reaplica a mesma decisão (movimentos e título idempotentes); confirmar de novo devolve o recebimento já confirmado. Auditoria `receipt.invoice_confirm` (antes/depois por item) e `title.invoice_revise`.

**Prazo e aviso** (Parâmetros › Compras, empresa/filial): `purchase.pendingInvoice.dueDays` (padrão **15**), `purchase.pendingInvoice.alert` (padrão **ligado**) e `purchase.pendingInvoice.alertLeadDays` (antecedência, padrão **3**). A rotina diária gera **uma ocorrência por recebimento** (`pending_invoice:<id>`, tipo prazo; prioridade alta quando vencida) para quem tem "Confirmar com a nota e aprovar divergências", quando faltam até N dias ou o prazo venceu — só com o aviso e o recurso ligados; resolvida na confirmação (ou no cancelamento da prevista). Painel do gestor: alerta de compras aguardando nota com prazo vencido.

**Painel "Compras aguardando nota"** (`/compras/aguardando-nota`, menu Compras; card na lista de recebimentos e filtro "Nota"): fornecedor, valor (provisório ou da nota), data/hora da entrada, prazo, dias em aberto, situação (aguardando, vencendo, vencida, prevista/a chegar, confirmada), totais; exportação CSV/XLSX (`purchase-pending-invoices`, mesma consulta, na Central de relatórios) e **relatório para o contador** (`?print=1`, A4).

**Permissões** (`src/lib/permissions.ts`; perfis já gravados recebem pela sincronização — `ACTIONS_ADDED_TO_TEMPLATES`): **`purchase.receive_pending_invoice`** "Lançar entrada com nota a confirmar" — Gerente e Estoquista (inclui cancelar a entrada prevista); **`purchase.confirm_invoice`** "Confirmar com a nota e aprovar divergências" — Gerente; o Administrador recebe ambas (todas as operações de loja). Parâmetros: Administrador/Gerente (padrão do catálogo). Quem só tem "Lançar entrada com nota a confirmar" vê em Receber mercadorias apenas essa opção.

**Liga/desliga:** `feature.notaAConfirmar` (Parâmetros › Recursos, empresa/filial, **ligado**; `FeatureKey`; menu). Desligado, a opção de lançamento e o painel somem e nada novo é lançado; as entradas já lançadas continuam, são realizadas na data e podem ser confirmadas pelo recebimento.

**Demonstração** (`src/domain/seed/modules/pending-invoice.ts`, idempotente): 1 entrada realizada aguardando nota (cadernos e canetas na Matriz, prazo vencendo em 3 dias) e 1 entrada prevista para amanhã às 9h (a chegar, conta a pagar prevista).

**Testes:** `tests/pending-invoice.test.ts` — entrada realizada (estoque, custo médio, título provisório, fora do livro), reenvio idempotente; venda antes da nota com NFC-e; entrada futura (sem saldo/custo, a chegar, título previsto que não baixa) realizada pela rotina, idempotente; cancelamento da prevista; confirmação com XML igual, com custo maior (parte vendida não absorvida), com custo menor (dados informados), com quantidade diferente (decisão obrigatória, ajuste, duplicatas), com parcela já paga e com **conta já autorizada (segue autorizada com o valor novo; auditoria com anterior, novo e quem confirmou)**; **nota confirmada antes da data** (XML com quantidade/custo/frete diferentes: previsto e "a chegar" atualizados, título previsto corrigido e ainda previsto, sem movimentos; realização na data pelo custo da nota sem `cost_adjust`, título efetivo, livro de entradas; idempotência) e **dados informados** (item fora da nota sai do previsto; cancelamento da prevista já confirmada mantém a nota no histórico); prazo/aviso configuráveis e ocorrência resolvida; permissões; período fechado; recurso desligado; demonstração.

**Pendências / hipóteses:** itens da nota sem correspondência na entrada (cobrança de item não entregue) exigem associação — o tratamento fica fora do sistema (contestar com o fornecedor); a parte não absorvida do ajuste de custo é registrada para a contabilidade (sem lançamento automático de CMV); confirmação com período financeiro da entrada já fechado exige reabrir o período (mesma regra do §36).

## 41. Fase 8 — arquivos fiscais: EFD ICMS/IPI (SPED Fiscal) e EFD Contribuições (FIS-22/FIS-23) [Decisão]

> **Validar no PVA da Receita e com a contabilidade antes do primeiro envio.** Os arquivos são montados a partir dos dados do sistema; as regras abaixo são hipóteses de implementação com base nos guias consultados em 20/10/2026 (fontes ao final). Nada do que já existia muda de comportamento: emissão, numeração, livros, pacote contábil (sem arquivo gerado), cálculos e `fiscal_documents` (continua só com documentos EMITIDOS pela empresa). `tests/baseline-calculos.test.ts`, `tests/tax-reform.test.ts` e `tests/tax-complete.test.ts` não foram alterados.

**Onde fica.** Fiscal › **Arquivos fiscais (SPED)** (`/fiscal/arquivos`): escolher o arquivo (EFD ICMS/IPI ou EFD Contribuições), o estabelecimento (só SPED Fiscal), o mês, a finalidade (original/retificadora), a data do inventário (bloco H), o saldo credor anterior e o recibo anterior (retificadora da Contribuições). A **prévia** mostra as pendências (erro/aviso), os totais (débitos × créditos e ICMS a recolher; PIS/COFINS a recolher), as linhas por bloco, a contagem por registro e as primeiras 60 linhas. **Gerar** grava o `.txt` em Arquivos (`files`, `kind = "sped_fiscal" | "efd_contribuicoes"`, `entityType = "fiscal_file"`, `entityId = "<AAAA-MM>:<filial|empresa>"`) com download por `/api/files/[id]` e histórico (parâmetro `fiscal.files.log`, últimos 100 — quem, quando, linhas, pendências aceitas, resumo e saldo credor a transportar). Na central de relatórios: "Arquivos fiscais (SPED Fiscal e EFD Contribuições)".

**Código.** Geradores **puros** e testáveis: `src/domain/fiscal/files/sped-fiscal.ts` (`buildSpedFiscal`) e `efd-contribuicoes.ts` (`buildEfdContribuicoes`) — recebem os dados prontos e devolvem linhas, contagens, totais e conferências. Coleta, pendências, gravação, histórico e "último arquivo do período": `files/service.ts`. Parâmetros, contabilista e estabelecimento: `files/settings.ts`. **Utilidades comuns** (para o Sintegra reaproveitar): `files/common.ts` — formatação (vírgula decimal, DDMMAAAA, texto sem "|", ISO-8859-1, CRLF), registro de participantes/itens/unidades com pendências de cadastro (`FileRegistry`, `referenced`), modelo comum de documento (`FiscalDocRecord`/`FiscalDocLine`, `FiscalCteRecord`, `ServiceDocRecord`) carregado por `loadPeriodDocuments`, analítico CST × CFOP × alíquota (`analyticRows`), totais por CFOP (`totalsByCfop`), inventário por item (`inventoryForFile`), escritor de registros e bloco 9 (`RecordWriter`) e conferência estrutural (`checkStructure`).

**Fontes de dados (só leitura).**
- Documentos **emitidos**: `fiscal_documents` NF-e/NFC-e/NFS-e da(s) filial(is) pela **data de emissão** (`issuedAt`, mesmo critério dos relatórios fiscais), inclusive NF-e de entrada emitidas pela empresa (devolução de venda) e os registros de inutilização. Situação (COD_SIT): autorizada `00` (finalidade complementar `06`), cancelada `02`, denegada `04`, faixa inutilizada `05` — **um C100 por número**, sem chave. Cancelados/denegados/inutilizados levam só REG, IND_OPER, IND_EMIT, COD_MOD, COD_SIT, SER, NUM_DOC e CHV_NFE (sem C190). Documentos sem autorização no período (pendente, na fila, erro), rejeitados/descartados sem inutilização e documentos de SIMULAÇÃO viram **aviso**; rascunhos não aparecem.
- **Entradas de terceiros**: `receipts` concluídos pela **data de entrada** (conclusão), com chave de NF-e, fora de "aguardando nota" (§40 — a entrada com nota a confirmar fica fora e é listada como pendência até a confirmação); recebimento sem chave vira aviso; nota sem estoque de NFS-e (serviço tomado) fica fora do ICMS. Itens: valores do XML por item (§34); importados antes disso, totais do XML rateados; sem XML, valores do lançamento. A diferença para o vNF (ex.: ICMS desonerado) vai para o maior grupo do C190 (mesma regra do livro de entradas). NF-e de homologação (aceita só em empresa de demonstração) entra com aviso.
- **CT-e de frete** (`inbound_ctes` registrados, pela data do registro) → bloco D. O parser do CT-e passou a ler `cMunIni`/`cMunFim` (aditivo, guardado em `inbound_ctes.emitter.munStart/munEnd`); CT-e registrado antes usa o município do emitente/da filial, com aviso.
- **Inventário**: `inventoryForFile` usa o inventário em data-base (§35, `fiscalInventory`), somando os depósitos da filial por item (saldo negativo fica fora, com aviso).

**EFD ICMS/IPI (por estabelecimento × mês)** — leiaute **020** (COD_VER "020"; Ato COTEPE/ICMS 79/2025 e NT 2025.001, vigente desde 01/2026; Guia Prático 3.2.x).
- Bloco 0: 0000 (COD_FIN 0/1, IND_PERFIL do parâmetro, IND_ATIV), 0001, 0002 (só indústria: classificação "00" — hipótese), 0005, 0100 (contabilista), 0150, 0190, 0200 (COD_GEN = capítulo do NCM; serviço sem NCM), 0990. **Só participantes, itens e unidades referenciados** pelos registros. 0400 não é gerado (COD_NAT vazio no C170).
- Bloco B: B001 = 1 (sem dados — o bloco B só é exigido no DF). Bloco G: G001 = 1 (sem CIAP). Bloco K: K001 = 1 (sem dados; exigido só de indústria/atacadista nos casos do guia — hipótese para o varejo). Bloco 1: 1001 = 0 e 1010 com os 13 indicadores "N".
- Bloco C: C100 por NF-e/NFC-e emitida e por NF-e de entrada; **C101** (FCP/DIFAL da UF de destino, EC 87/2015) quando o documento tem DIFAL; **C170 só nas entradas** (documentos de terceiros) — NF-e/NFC-e de emissão própria dispensam o C170; **NFC-e (modelo 65): C100 sem C170 e sem participante, com COD_PART, VL_BC_ICMS_ST, VL_ICMS_ST, VL_IPI, VL_PIS, VL_COFINS, VL_PIS_ST e VL_COFINS_ST vazios, + C190**. C190 por CST × CFOP × alíquota, VL_OPR = valor do item + ST (soma = VL_DOC, conferida). CST do ICMS com a origem; empresa do Simples: origem + CSOSN (4 dígitos — **hipótese** a validar no PVA).
- **Entradas**: CST = o do XML do fornecedor (CSOSN do fornecedor → "90"; destinatário do Simples → origem + "900"); **crédito de ICMS** só no regime normal, com CST com destaque (00/10/20/51/70/90), ICMS > 0 e CFOP de entrada que **não** seja de ST (x403, x409, x411, x407, x408, x652, x655, x656) — sem crédito, base/alíquota/ICMS zerados no C170/C190. IPI: CST "49" quando houver valor. PIS/COFINS da entrada no C170: "70" (sem crédito) ou, no Lucro Real, "50" com base sem o ICMS (Lei 14.592/2023) a 1,65%/7,6%.
- Bloco D: D100 (IND_FRT: tomador destinatário = 1, remetente = 0, outros = 2) + D190; crédito do ICMS do frete no regime normal (ICMS destacado no CT-e, fora do Simples).
- Bloco E: E100; **E110** = débitos (VL_ICMS dos C190 com CFOP 5/6/7) − créditos (VL_ICMS dos C190/D190 com CFOP 1/2/3) − saldo credor anterior; saldo positivo → VL_ICMS_RECOLHER e **E116** (COD_OR "000", vencimento no dia do parâmetro no mês seguinte, código de receita da UF, MES_REF); negativo → saldo credor a transportar (gravado no histórico e usado como saldo anterior do mês seguinte; editável na tela). Ajustes, estornos e deduções = 0. **E200/E210/E250**: ICMS-ST retido nas SAÍDAS, por UF do destinatário (E250 COD_OR "002" na UF própria, "999" em outra UF; FCP-ST somado ao ST — hipótese); a ST das entradas não gera E200 (hipótese). **E300/E310/E316**: DIFAL/FCP por UF de destino a partir dos C101 (E316 "000" DIFAL e "006" FCP).
- Bloco H: H001/H005 (MOT_INV "01")/H010 (IND_PROP "0", VL_UNIT com 6 casas, COD_CTA vazio) na data pedida; **padrão: 31/12 do ano anterior no arquivo de fevereiro** (fevereiro sem inventário = aviso). Sem inventário: H001 = 1.
- **Simples Nacional**: normalmente dispensado da EFD ICMS/IPI (exceto exigência do estado — excesso de sublimite, regime especial); a geração é permitida com **aviso**, sem crédito de ICMS nas entradas.

**EFD Contribuições (empresa × mês — a matriz centraliza todos os estabelecimentos)** — leiaute **006** (COD_VER "006"; Guia Prático 1.35).
- **Simples Nacional (e MEI) não entrega**: a prévia mostra "Empresa optante pelo Simples Nacional não entrega a EFD Contribuições…" e a geração é recusada.
- 0110 pelo regime da empresa: **Lucro Presumido = cumulativo** (COD_INC_TRIB 2, COD_TIPO_CONT 1, IND_REG_CUM 9 — competência com escrituração detalhada); **Lucro Real = não cumulativo** (COD_INC_TRIB 1, IND_APRO_CRED 1 — apropriação direta, COD_TIPO_CONT 1). 0000: IND_NAT_PJ "00", IND_ATIV do parâmetro, TIPO_ESCRIT 0/1 com NUM_REC_ANTERIOR (obrigatório na retificadora). 0140 por estabelecimento com os seus 0150/0190/0200 (só os referenciados).
- Bloco A: NFS-e autorizadas → A010/A100/A170 (CST 01, base = serviços − desconto incondicionado, alíquota básica do regime; retenções de PIS/COFINS informadas). Canceladas ficam fora (hipótese).
- Bloco C: C010 por estabelecimento com IND_ESCRI **2** (individualizado). NF-e: C100 + C170. **NFC-e: C100 (modelo 65) + C175** (registro analítico por CFOP × CST × alíquota, sem C170) — escolhido em vez de C180/C190 (consolidação própria da NF-e modelo 55) e C400/C405 (ECF). Cumulativo: só as saídas; não cumulativo: também as NF-e de entrada de terceiros (CST 50).
- Blocos D, F, I e P vazios (indicador 1); o crédito sobre CT-e de frete no não cumulativo não é gerado (aviso).
- Bloco M: M210/M610 por alíquota (COD_CONT 51 cumulativo / 01 não cumulativo) com base = soma das bases dos itens de saída com CST 01/02/03/05 (+ serviços); contribuição = base × alíquota (centavos, metade para cima); M200/M600 com o total e M205/M605 com o código de receita do DARF (8109-02/2172-01 cumulativo; 6912-01/5856-01 não cumulativo). Não cumulativo: M100/M105 e M500/M505 (COD_CRED 101, NAT_BC_CRED 01 — bens para revenda) com o crédito descontado até o valor da contribuição. Receitas com CST 04/06/07/08/09 → M400/M410 e M800/M810 com a natureza genérica **999** (hipótese — conferir a tabela 4.3.x). A devolução de venda (NF-e de entrada própria) não é deduzida da base (pendência).

**Formato.** "|REG|campo|…|" por linha, **CRLF** (inclusive na última), **ISO-8859-1** (caractere fora da tabela vira "?"), valores com **vírgula decimal sem separador de milhar**, quantidades com 3 casas, datas **DDMMAAAA**, campos vazios entre barras. Nenhuma data/hora de geração no conteúdo: **mesmo período e mesmos dados → mesmo arquivo** — gerar de novo devolve o arquivo já guardado (sha-256 igual, sem criar outro).

**Validações internas e pendências (antes de gerar).** Conferências: soma do C190 = VL_DOC do C100; E110 fecha; participantes do C100/D100 e itens do C170/H010 existem no bloco 0; estrutura (cada bloco abre com x001 e fecha com x990 com a contagem certa; 9900 por registro, inclusive 9900/9990/9999; 9990 e 9999 = totais). Pendências de **erro** (o PVA deve recusar): estabelecimento sem CNPJ/IE/UF/município IBGE; contabilista sem nome/CPF/CRC/e-mail/município ou com CNPJ inválido; participante sem CPF/CNPJ (ou inválido), sem nome ou sem município IBGE; documento emitido sem chave de 44 dígitos; código de receita da UF ausente com imposto a recolher; retificadora sem recibo anterior. **Avisos**: item sem NCM/unidade; nota aguardando confirmação (§40); recebimento sem chave ou ainda em conferência; documentos sem autorização, rejeitados ou descartados sem inutilização; simulação/homologação; mês em andamento; fevereiro sem inventário; saldo negativo no inventário; COD_CTA (0500) e 0400 não informados; Simples na EFD ICMS/IPI. Com erros, gerar exige marcar "gerar mesmo assim" (registrado no histórico e na auditoria `files.generate`).

**Pacote contábil.** Com `feature.arquivosFiscais` ligado, `buildAccountingPackage` inclui na pasta `sped/` o **último arquivo gerado** de cada mês do período (EFD ICMS/IPI da filial pedida — ou de todas — e a EFD Contribuições da empresa) e uma seção no LEIA-ME; `PackageResult.spedFiles` (opcional). Sem arquivo gerado no período (ou com o recurso desligado), o pacote é idêntico ao anterior.

**Parâmetros** (Administração › Parâmetros; tipos novos `text` e `ufCodes` no catálogo, aditivos — o texto é gravado como literal JSON para não perder zeros à esquerda): `feature.arquivosFiscais` (Recursos, empresa/filial, **ligado**; `FeatureKey`; menu Fiscal › Arquivos fiscais, também no menu do escritório contábil); grupo **Fiscal**: `fiscal.sped.profile` (A/B/C, empresa/filial, padrão A — o perfil é definido pelo fisco), `fiscal.sped.activity` (1 outros / 0 industrial), `fiscal.sped.recolhimento` (UF=CÓDIGO;DIA por linha — E116/E250/E316; dia ausente = 20), `fiscal.efd.activity` (IND_ATIV da Contribuições, padrão 2 comércio) e o contabilista do 0100: `fiscal.files.accountantName/Cpf/Crc/Cnpj/Email/Phone/Zip/Street/Number/District/CityCode` — no que faltar, o escritório vinculado pelo Portal do Contador (CNPJ, endereço, telefone e e-mail da empresa do escritório) e a integração "Área da contabilidade" (contato e e-mail).

**Permissão.** Operação nova **`fiscal.files`** "Gerar arquivos fiscais (SPED, EFD e Sintegra)" (`src/lib/permissions.ts`), exigida junto com a consulta do Fiscal para prévia, geração, histórico e download (`/api/files/[id]`, regra em `access.ts`). Modelos: **Fiscal**, **Administrador** (todas as operações de loja) e **Sócio/Administrador do escritório**; perfis já gravados recebem pela sincronização (`ACTIONS_ADDED_TO_TEMPLATES`). O escritório não gera arquivos do cliente pelo Portal do Contador (o vínculo é somente leitura — §21); recebe-os no pacote contábil entregue na caixa de entrada. A EFD Contribuições exige acesso a todas as filiais da empresa.

**Testes** (`tests/sped.test.ts`): parâmetros, permissões (Fiscal/Administrador sim; Gerente, Caixa e Estoquista não; download; sincronização) e recurso desligado; pacote sem arquivo igual ao anterior; arquivo do mês da demonstração com estrutura válida (blocos, 9900, 9990, 9999), 0000/0100, blocos vazios e indicadores; C100/C190 de NF-e e NFC-e = documentos (NFC-e sem C170 e sem participante); cancelada 02 e inutilizada 05; entradas dos recebimentos confirmados (nota a confirmar fora e na pendência); formato (ISO-8859-1, CRLF, vírgula decimal, DDMMAAAA); H010 = inventário em data-base; geração com pendência exige confirmação, idempotência e pacote com o arquivo; Simples bloqueado na Contribuições; regime normal: CT-e no bloco D, E110 = débitos − créditos com E116, ST (E200/E210/E250) e DIFAL (C101/E300/E310/E316), saldo credor; Contribuições cumulativa (0110, 0140, C170, C175, A100, M200/M210/M205/M600 = bases × alíquotas, idempotência) e não cumulativa (M100/M500 com crédito descontado).

**Fontes consultadas (20/10/2026):** leiaute 020 e NT 2025.001 (vigência 01/2026, Ato COTEPE/ICMS 79/2025): <https://blog.tecnospeed.com.br/novo-leiaute-do-sped-fiscal-para-2026/>, <https://fenacon.org.br/?p=44429>; Guia Prático EFD ICMS/IPI 3.2.2 (01/2026) e 3.2.3 (01/2027 — CNPJ alfanumérico no 0000): <https://documentacao.senior.com.br/exigenciaslegais/noticias/federal/2026/2026-03-26-sped-efd-icms-ipi-nova-versao-3-2-2-do-guia-pratico-da-efd-icms-ipi-para-2026>, <https://documentacao.senior.com.br/exigenciaslegais/noticias/federal/2026/2026-07-01-sped-efd-icms-ipi-publicada-a-versao-3-2-3-do-guia-pratico-da-efd-icms-ipi>; EFD Contribuições leiaute 006 (COD_VER "006") e Guia Prático 1.35: <https://netcpa.com.br/colunas/disponibilizada-a-versao-500-do-pge-da-efd-contribuicoes/9531>, <https://fenacon.org.br/noticias/nova-versao-do-guia-pratico-da-efd-contribuicoes/>, <https://www.vriconsulting.com.br/guias/guiasIndex.php?idGuia=351>; descontinuidade da EFD Contribuições para fatos geradores a partir de 01/2027 (reforma tributária): <https://www.reformatributaria.com/wp-content/uploads/2026/02/Descontinuidade_da_EFD_Contribui_es_1770165768.pdf>. **Não acessados diretamente (hipótese):** os PDFs oficiais dos guias no Portal SPED — o código de versão "020" segue a numeração do leiaute (tabela 3.1.1); a composição dos registros (C100 29 campos, C170 38 com VL_ABAT_NT, C190 12, D100 25, E110 15, E310 22, H010 11, 1010 14; na Contribuições C170 37, C175 18 e M210 16 do leiaute 006) foi montada pela documentação técnica conhecida e precisa da validação no PVA.

**Pendências / próximos passos:** validação no PVA (EFD ICMS/IPI e EFD Contribuições) com arquivo real e com a contabilidade; COD_GEN/COD_LST, 0400/COD_NAT e 0500/COD_CTA; ajustes de apuração (E111/E220/E311), CIAP (bloco G), bloco K para indústria; registro 0220 (fator de conversão) quando a unidade da nota difere da do estoque (hoje a quantidade sai na unidade interna); C113/C116 (referenciados/CF-e), C120 (importação) e regras estaduais; devoluções e ajustes de base na Contribuições; crédito do frete (D101/D105) e de serviços tomados (A170/F100) no não cumulativo; NAT_REC específica (M410/M810); a partir de 2027 a EFD Contribuições deixa de valer para novos fatos geradores (reforma — §37); o Sintegra (outra frente) deve reutilizar `files/common.ts`.
## 42. Arquivo SINTEGRA (Convênio ICMS 57/95) — FIS-23 [Decisão]

> **Validar no validador Sintegra da UF e com a contabilidade antes do primeiro envio.** O sistema gera o arquivo a partir dos documentos que já guarda; ele não substitui a conferência do contador nem o programa validador da SEFAZ (que também faz a assinatura/transmissão — TED/Sintegra da UF). Nada existente muda: livros, pacote, numeração e `fiscal_documents` (que continua com **só documentos emitidos**) são os de antes.

**Fonte do layout (pesquisa de out/2026).** Manual de Orientação anexo ao Convênio ICMS 57/95, **estrutura "3" = Convênio 57/95 com as alterações do Convênio ICMS 76/03** (versão vigente; código gravado no campo 10 do registro 10). O site do CONFAZ estava indisponível (HTTP 503) na pesquisa; as tabelas de campos foram conferidas na reprodução do manual no **RICMS/MG 2002, Anexo VII, Parte 2** (fazenda.mg.gov.br — parte 4/8: registros 10, 11, 50, 51, 53 e tabela de modelos; 5/8: 54, 61, 61R; 6/8: 70, 74, 75, 90), com apoio da Portaria SEF/SC 456/97 (histórico do registro 90) e de documentação de ERP (Senior, "detalhamento dos registros do Sintegra") para os itens 991/992/999. Pontos sem texto oficial claro estão marcados como **hipótese** abaixo.

**Onde fica.** Serviço `src/domain/fiscal/files/sintegra.ts` (`buildSintegra` — prévia, sem gravar; `generateSintegraFile` — grava; `sintegraHistory`; `latestSintegraFiles`) e utilidades próprias de formatação em `src/domain/fiscal/files/sintegra-common.ts` (a frente do SPED/EFD tem `common.ts`; unificar depois). Tela **Fiscal › Sintegra** (`/fiscal/arquivos/sintegra`, página própria; link no menu Fiscal).

**Formato.** Uma linha por registro, **126 posições** + CR/LF (inclusive a última), ASCII sem acentos (ç→c, ã→a, º→o; caracteres fora do ASCII imprimível viram espaço). N = só dígitos, alinhado à direita com zeros; X = alinhado à esquerda com espaços, truncado no tamanho. Valores com 2 casas implícitas (centavos) e quantidades com 3 (milésimos — o próprio inteiro do sistema); alíquotas em pontos-base (18% = 1800; 5 posições no IPI e na redução do 75). Datas AAAAMMDD. Valor negativo ou que não cabe no campo é **pendência bloqueante** (nunca truncado); número de documento com mais de 6 dígitos leva os 6 últimos (regra do manual). Mesmo período e mesmos dados → **mesmo conteúdo** (ordem estável, sem data/hora de geração no arquivo).

**Recorte.** Um arquivo por **estabelecimento (filial) e mês** (datas inicial/final = primeiro e último dia do mês; mês futuro é recusado). No contexto de uma filial, só ela; no consolidado, qualquer filial permitida ao usuário.

**Registros gerados.**
- **10** — CNPJ e IE da filial (senão da empresa), razão social da empresa, município, UF, fax (sem cadastro de fax: zeros), período, estrutura `3`, natureza (1/2/3) e finalidade (1 normal, 2 retificação total, 3 retificação aditiva, 5 desfazimento). A finalidade **3 não consta** da tabela vigente reproduzida pelas UFs (código revogado em versões posteriores) — a tela aceita com aviso para confirmar com a SEFAZ. **Finalidade 5 (desfazimento)**: arquivo só com 10, 11 e 90 (hipótese: o manual cita registros 10 e 90; o 11 foi mantido porque os validadores exigem o 11 após o 10). **Natureza 1/2**: só documentos com participante de outra UF (1 = só os com ICMS-ST destacado); NFC-e fora.
- **11** — logradouro, número (N: "S/N" vira zeros), complemento, bairro, CEP, contato (informado na tela; padrão = quem gera) e telefone da filial/empresa.
- **50** — NF-e modelo 55: **saídas e entradas emitidas pela empresa** (`fiscal_documents`, pela emissão; emitente `P`, participante = destinatário) e **entradas de terceiros** (`receipts` concluídos pela **data da entrada**; emitente `T`, participante = fornecedor do XML). Um registro por documento × **CFOP × alíquota**; valor total = produto − desconto + frete + seguro + outras + IPI + ICMS-ST + FCP-ST (frete/seguro/outras sem rateio nos itens são rateados pelo valor dos itens); base e ICMS somados; **isenta/não tributada** = valor − base nos CST 20/30/40/41 e CSOSN 103/203/300/400, **outras** = valor − base nos demais (ICMS-ST e FCP-ST sempre em "outras") — **hipótese**, conferir com a contabilidade. **Situação**: N autorizada; **S cancelada** (registro com valores zerados, sem 51/53/54 — hipótese corrente dos validadores); **2 denegada** (valores zerados); **4 inutilizada** — um registro por número da faixa homologada (registro de inutilização, `originType = disable`), participante = o próprio informante, CFOP `0000` e valores zerados (**hipótese**). E/X (extemporâneo) não são gerados: documentos de outro mês vão no arquivo daquele mês (retificação). IE ausente: "ISENTO" (aviso quando o participante tem CNPJ).
- **51** — IPI: **não gerado por padrão** (exigido só de contribuinte do IPI; o varejo do sistema não é). Marcando "Contribuinte do IPI" na tela, um registro por documento × CFOP com valor total, IPI e "outras" = total − base do IPI (isenta = 0 — hipótese).
- **53** — substituição tributária: um por documento × CFOP com base do ICMS-ST, ICMS retido (FCP-ST fora) e despesas acessórias dos itens com ST; código de antecipação em branco.
- **54** — itens de toda NF-e normal (N): CNPJ do participante, modelo, série, número, CFOP, **CST com 3 posições = origem + CST** (regime normal) ou **o CSOSN** (Simples — hipótese do manual "CSOSN quando aplicável"), número do item (sequência do documento, 001–990), código do produto, quantidade, valor bruto do produto, desconto, base do ICMS, base do ICMS-ST, IPI e alíquota. **991 (frete), 992 (seguro) e 999 (outras despesas — inclui II)**, um por documento, com o CFOP de maior participação, código em branco, quantidade/valor/bases zerados e o valor no campo 12 (itens 13.1.4.2 e 13.1.7.2 do manual). 993/997/998 não são gerados.
- **61/61R** — NFC-e (modelo 65) autorizadas, **somente com "incluir NFC-e"** ligado: 61 por dia × série × alíquota (números inicial e final, valor, base, ICMS, isenta, outras); 61R por mês × produto × alíquota (quantidade, valor e base). **Padrão desligado** (parâmetro `sintegra.includeNfce`, Parâmetros › Fiscal, empresa/filial, ou escolha na tela): muitas UFs dispensam a NFC-e do Sintegra — confirme na sua UF. Desligado, a prévia avisa quantas NFC-e ficaram fora. NFC-e canceladas não entram (o 61 não tem situação).
- **70** — CT-e de entrada registrados (`inbound_ctes`, pela data do registro = utilização): CNPJ/IE/UF da transportadora, modelo 57, série com **1 posição** (série maior: o último dígito, com aviso), CFOP de entrada, valor, base, ICMS, isenta/outras (mesma regra do 50), modalidade **2 = FOB** (o sistema só aceita CT-e com a empresa como tomadora) e situação N.
- **74** — inventário, **somente com "incluir inventário"** e a data-base informada (padrão 31/12 do ano anterior; não pode ser posterior ao fim do período; usualmente no arquivo de fevereiro/janeiro): `fiscalInventory` (§35) da filial, **saldos positivos somados por produto** (todos os depósitos, inclusive avarias), quantidade e valor pelo custo médio da data; código de posse **1** (próprio em poder do informante: CNPJ zeros, IE em branco, UF do estabelecimento). Saldos negativos ficam fora com aviso. Mercadoria de/em poder de terceiros e em trânsito não são distinguidas (§35).
- **75** — um registro por código referenciado em 54, 61R e 74 (e só esses), com validade = período do arquivo, NCM, descrição (53), unidade, alíquotas de IPI/ICMS e redução da base do grupo tributário do produto (sem grupo: a alíquota do item), base do ICMS-ST **unitária** do primeiro item com ST no período (senão zero).
- **90** — pares "tipo + quantidade" (8 posições) de cada tipo presente, **exceto 10, 11 e 90** (61R conta como 61), mais o par **99 = total geral de linhas, incluindo 10, 11 e 90**, no último registro 90; até 9 pares por registro (posições 31–120), brancos até 125 e, na **posição 126, o número de registros 90** do arquivo; mais tipos que pares → mais registros 90.

**Código do produto (14 posições).** O código do SKU; SKU com **mais de 14 posições** usa o **GTIN** cadastrado (item 13.1.7.1 do manual: sem código próprio, EAN) ou, sem GTIN, o SKU truncado — o mesmo código em 54, 61R, 74 e 75, com aviso. Dois produtos que resultem no mesmo código = pendência bloqueante. Item de nota sem estoque sem produto cadastrado: "F" + código do fornecedor.

**Entradas (receipts).** Valores do XML guardados por item (FIS-24, §34): vProd, vDesc, vFrete, vSeg, vOutro (+ vII), vIPI (+ vIPIDevol), vBC/pICMS/vICMS, vBCST/vICMSST, vFCPST, CST/CSOSN e origem. A diferença para o vNF (ex.: ICMS desonerado) vai para a maior linha (em "outras" se positiva, em desconto se negativa) com aviso — o documento soma o vNF. Recebimento importado antes dos valores por item: totais do XML rateados pelo valor dos itens (CST 090 assumido). Sem XML: valores do lançamento, sem base/ICMS, CST 090 assumido (aviso). Recebimento sem número da nota = bloqueante; sem série = aviso (em branco); sem chave = aviso (modelo 55 assumido). **Entrada com NOTA A CONFIRMAR (§40) fica fora do arquivo e aparece como pendência (aviso)** até a confirmação — depois entra pela data da entrada. Recebimentos em conferência com NF-e emitida no mês: aviso (fora até a conclusão). Nota sem estoque NFS-e/outro documento: fora (ISS), com aviso.

**Pendências antes de gerar (prévia).** Bloqueantes: estabelecimento sem CNPJ/IE/UF/município; participante sem CNPJ/CPF ou UF; documento sem número; CFOP inválido; mais de 990 itens; valor negativo/que não cabe; produto sem NCM ou unidade; código de produto ambíguo; soma dos itens diferente do total do documento; **conferência interna total do 50 = soma do 54 por documento** (produto − desconto + IPI + ST + 99x) e base do 50 = base dos 54. Avisos: participante PJ sem IE; documento sem série/chave; homologação/SIMULAÇÃO (não enviar); NF-e do mês ainda não autorizada; nota a confirmar; recebimento em conferência; NFC-e fora; saldo negativo no inventário; código truncado/GTIN; finalidade 3. Com bloqueantes, gerar exige marcar "gerar mesmo com pendências" (registrado na auditoria).

**Geração, histórico e pacote.** O arquivo vai para Arquivos (`kind = "sintegra"`, `entityType = "sintegra"`, `entityId = <filial>:<AAAA-MM>`, nome `SINTEGRA-<CNPJ>-<AAAAMM>-fin<finalidade>.txt`), com auditoria `sintegra.generate` (contagens, pendências, hash). Gerar de novo com o **mesmo conteúdo** devolve o último arquivo do período (não duplica). Download por `/api/files/[id]`: consulta do fiscal + **"Gerar arquivos fiscais"** (regra nova em `access.ts`). Histórico na tela. **Pacote contábil** (`buildAccountingPackage`): com `feature.arquivosFiscais` ligado, acrescenta `sintegra/<arquivo>` com o **último** Sintegra gerado de cada estabelecimento × mês do período do pacote e um bloco "SINTEGRA" no LEIA-ME (`PackageResult.sintegraFiles`); sem arquivo gerado, o pacote é idêntico ao de antes.

**Permissão e parâmetros.** Operação especial **`fiscal.files`** "Gerar arquivos fiscais (SPED, EFD e Sintegra)" — perfis **Fiscal** e **Administrador** (perfis já gravados recebem pela sincronização, `ACTIONS_ADDED_TO_TEMPLATES`); a mesma operação da frente do SPED/EFD (conflito de merge trivial). Prévia, geração, histórico e download exigem a operação. Recurso **`feature.arquivosFiscais`** (Parâmetros › Recursos, empresa/filial, **ligado**; `FeatureKey`): desligado, tela, menu e inclusão no pacote somem; arquivos gerados são mantidos. Parâmetro **`sintegra.includeNfce`** (grupo novo **Fiscal**, empresa/filial, **desligado**).

**Testes** (`tests/sintegra.test.ts`): formatação (zeros/espaços/datas/ASCII, valores negativos ou grandes recusados, CST e isenta/outras); todas as linhas com 126 posições e CR/LF; 10/11 campo a campo; NF-e de saída com 50 por CFOP × alíquota batendo com os 54 e 991 de frete; cancelada com situação S zerada e sem 54; entrada de recebimento confirmado (50 T por CFOP 1102/1403 a 18%, total = vNF, 53 da ST, 54 com IPI e base ST); nota a confirmar fora e listada; CT-e no 70; inventário no 74 = inventário em data-base (GTIN para SKU longo); 61/61R com e sem NFC-e (parâmetro); 75 para todo código referenciado; 90 com contagens reais e 99; 51 com "contribuinte do IPI"; natureza 2 e finalidade 5; pendência bloqueante (sem NCM) e geração forçada; idempotência (conteúdo e arquivo); pacote contábil com o último Sintegra; `fiscal_documents` intacto; permissões (perfis, sincronização, recusa, filial, download), parâmetros e menu.

**Pendências / hipóteses.** Conferir no validador da UF: situação S/2/4 (valores zerados e CFOP 0000 na inutilização), isenta × outras, CST do Simples (CSOSN), 61/61R para NFC-e, código 3 de finalidade, registro 11 na finalidade 5. Não gerados: 55 (GNRE), 56 (veículos), 57 (lote), 60 (ECF), 71, 76, 77, 85/86 (exportação), 88 (UF específicas); NF-e de entrada de **produtor/avulsa** sem XML; serviços de comunicação/energia (modelos 06/21/22). Inventário de terceiros (posse 2/3) e em trânsito não distinguidos.

## 43. Rede de certificação — etapa 1: hierarquia, preço em cascata e usuários por nível [Decisão]

Contexto (reunião com o dono): a Intercert é uma AC2 da ICP-Brasil sob as AC1 Soluti e Serpro e vai **substituir o InterSuite** (portal antigo, só dados de demonstração — não há migração). A distribuição comercial é uma **hierarquia COMERCIAL própria** (não a cadeia AC/AR/AGR do ITI): **Intercert (plataforma) → Master → Regional → Revenda → Contador → clientes**. Esta etapa entrega a hierarquia, o preço em cascata e os usuários por nível; financeiro em cascata e venda com o preço da rede vêm nas etapas seguintes.

- **Níveis.** Chaves internas fixas `master`, `regional`, `revenda`, `contador`; **rótulos configuráveis pela plataforma** (Rede › Rótulos dos níveis; padrão Master/Regional/Revenda/Contador; 2 a 40 caracteres, distintos; auditado `network.level_labels`). Mudar o rótulo não muda regra nenhuma.
- **Tipo de empresa novo `certification`** ("Parceiro da rede de certificação") para Master, Regional e Revenda; o **Contador é um escritório contábil** (`accounting`, §21). O parceiro nasce enxuto como o escritório: matriz, perfis próprios, contas caixa/banco, meios de recebimento (Pix, boleto, transferência, dinheiro), condições e **categorias de certificação** (receita de certificados, vendas aos parceiros abaixo, custo de certificados comprados do nível acima, comissões de vendedores, pessoal, despesas, tarifas, impostos) — sem depósitos, tabela de preço, unidades nem meios de PDV. Menu próprio (`navFor("certification")` → `NAV_CERTIFICATION`: Minha rede, Rede (plataforma) para quem gere a rede, financeiro completo — contas a pagar/receber, fluxo, conciliação, DRE e aging, fechamento —, fiscal de serviços e administração); `/dashboard` → `/rede/minha`. O tipo é definido na criação e não muda.
- **Perfis do parceiro** (`PARTNER_ROLES`, chaves `partner_*`): **Administrador do parceiro** (tudo, inclusive `network.children` e `network.prices`, usuários e financeiro), **Gestor** (rede abaixo e preços dos filhos; financeiro em consulta), **Vendedor** (consulta — o "vendedor de cidade" é um **usuário dentro da Revenda** com este perfil, não uma empresa), **Financeiro** (contas a pagar/receber, conciliação, fechamento, NFS-e).
- **Operações novas**: `network.manage` "Gerir toda a rede" (plataforma: administradores e perfil dedicado — **nenhum modelo de perfil a recebe**; fora dos perfis de varejo como `accounting.*`/`certification.*`); `network.children` "Cadastrar parceiros abaixo do próprio nó"; `network.prices` "Definir os preços dos parceiros abaixo". As três estão em `ACTIONS_ADDED_TO_TEMPLATES` (perfis de sistema já gravados recebem pela sincronização de modelos).
- **Nó = uma empresa** (`cert_network_nodes`, registros da plataforma com `companyId = "platform"` — o Store restrito de nenhuma empresa os enxerga; só o domínio `src/domain/network` lê/grava, com `unscoped()`): `nodeCompanyId` (único — uma empresa ocupa um só lugar), `parentNodeId` (nulo = direto abaixo da Intercert), `level`, **caminho materializado** `path` (ids dos ancestrais, da raiz ao pai) e `depth`, cidade/UF/região, responsável comercial, datas, situação (ativo/suspenso/encerrado com motivo, autor e momento) e **código sequencial** `RC-0001` da instalação.
- **Regras da hierarquia.** O nível do filho é **estritamente abaixo** do nível do pai (pode pular níveis: Master → Revenda); **Contador é sempre folha**; sem pai, qualquer nível. Pai suspenso/encerrado não recebe filhos. **Mover** (trocar de pai) só pela plataforma, com **motivo** (≥ 5 caracteres) e auditoria nos três nós (o movido, o pai anterior e o novo): recusa ciclo (novo pai igual ao nó ou descendente dele), confere a regra de níveis e **recalcula o caminho do nó e de todos os descendentes**. **Suspender** o pai não mexe nos filhos — eles continuam ativos e aparecem sinalizados ("acima suspenso"). **Encerrar** exige motivo e que **nenhum filho esteja ativo ou suspenso** (encerre ou mova antes); o encerramento é definitivo (para voltar, cadastra-se de novo). Reativar exige que o pai não esteja encerrado. Suspender, reativar, encerrar e mover são da plataforma.
- **Quem cria.** A plataforma cria qualquer nó; o **administrador de um nó** (`network.children`, nó ativo) cria **filhos diretos do próprio nó**. Criar parceiro = criar a empresa (validação do cadastro da Tela 38, `companyData`) com a parametrização do tipo + **convite do administrador** (fluxo existente de convite, com o perfil Administrador do parceiro — ou Sócio/Administrador no escritório novo). E-mail/login do administrador e CNPJ são conferidos **antes** de criar a empresa (nada fica órfão). **Quem cadastra não ganha acesso à empresa nova** (o convite é criado por um contexto delegado só para isso; a auditoria registra o autor). **Contador**: vincula um escritório (`accounting`) já existente pelo CNPJ ou cadastra um escritório novo com convite.
- **Visibilidade** (`visibleNodeIds(ctx)`/`computeVisible`, função pura testada): o usuário de um nó vê **o próprio nó e todos os descendentes** (dados de rede, somente consulta — não opera a empresa do parceiro); **nunca vê irmãos nem ancestrais**, apenas o **nome do pai direto** do seu nó; a plataforma vê tudo; empresa fora da rede não vê nada. Fora do visível, o nó responde como inexistente.
- **Preço em cascata** (`cert_price_rules`). Cada nível compra do de cima por um **custo** e vende ao de baixo; a Intercert compra da AC1 pelo **custo AC** do catálogo. Termos de uma regra: `cost` (quanto o nó paga ao pai), `minPrice` (mínimo ao cliente final), `defaultPrice` (sugerido), `canEdit` (o nó pode alterar o preço de venda dentro do mínimo). Duas formas: **tabela padrão por nível** do pai (`scope = "level"`, dono = nó pai ou plataforma, vale para todos os filhos daquele nível) e **exceção por filho** (`scope = "node"`). `effectivePrice(nodeId, productKey, data)` resolve: exceção do nó vigente → senão a tabela padrão do pai para o nível do nó → senão sem preço; devolve também o custo de cima e a **margem da camada** (`cost(nó) − cost(pai)`; para quem está direto abaixo da Intercert, sobre o custo AC).
- **Invioláveis** (conferidos no servidor e mostrados no formulário, que bloqueia o envio): `cost(filho) ≥ cost(pai)` — ninguém vende abaixo do próprio custo, margem nunca negativa (direto abaixo da Intercert: ≥ custo AC); `cost ≤ minPrice ≤ defaultPrice`; **[Decisão]** o mínimo do filho não fica abaixo do mínimo do pai (o piso ao cliente final não é rebaixado na descida); produto **não editável** no pai (ou `editable = false` no catálogo, como o BirdID) não fica editável no filho. Ao mudar o preço de um nó, a **camada de baixo precisa continuar válida** (tabela padrão do nó e exceções dos filhos diretos): se ficaria negativa, a alteração é recusada com a lista do que revisar. Quem define: **o pai** do nó (`network.prices`, nó ativo) ou **a plataforma** (qualquer nó, e a tabela padrão da Intercert para quem está direto abaixo dela).
- **Vigência e histórico.** `validFrom` é hoje ou futura (retroativo recusado — o histórico não é reescrito); a regra nova **encerra a anterior na véspera** (`validTo`); no mesmo dia, substitui (a anterior fica inativa, no histórico); com uma regra futura já gravada, não se cria outra antes dela. "Voltar à tabela padrão" encerra a exceção a partir de hoje (conferindo a camada de baixo). **Mover** o nó encerra as exceções definidas pelo pai anterior (passa a valer a tabela do novo pai); avisos de preço na camada aparecem no detalhe ("Preços a revisar").
- **Catálogo da plataforma** (`certificationSettings.catalog`, §22) estendido com campos opcionais `acCost` (centavos, custo pago à AC1 — ≤ preço), `type` (a1/a3/birdid/outro), `holder` (pf/pj), `supplier` (soluti/serpro) e `editable` (padrão "pode alterar o preço"). Catálogos salvos antes continuam válidos; salvar pelo formulário antigo (sem os campos novos) **preserva** os valores do mesmo produto. **Padrão só quando nada foi salvo**: e-CNPJ A1 · 12 meses (`ecnpj_a1_12m`, primeiro, mesmo preço de antes), e-CNPJ A3 · 36 meses, e-CPF A1 · 12 meses, e-CPF A3 · 36 meses e BirdID (nuvem) · 12 meses (preço fixo). A equipe de certificação ou a plataforma da rede (`network.manage`) editam o catálogo. `productByKey` inalterado. ~~A solicitação de certificado da Tela 67 ainda usa o preço do catálogo~~ — **feito na etapa 2 (§45)**: o escritório que é nó contador vende pelo preço da rede; fora da rede, o catálogo continua.
- **Telas** (`/rede`, Server Components + Server Actions, mobile): **plataforma** — `/rede` árvore navegável (expandir/recolher sem JavaScript, busca por nome/código/cidade/região/responsável, filtros nível/UF/situação mantendo os ancestrais no caminho, contadores por nível e suspensos), `/rede/[id]` detalhe (dados, filhos, contadores de descendentes, usuários em consulta, preços vigentes com exceções e histórico, tabela padrão do nó para os filhos, histórico/auditoria, Mover e Situação), `/rede/novo` (empresa nova com convite ou vínculo de escritório), `/rede/precos` (catálogo com custo AC, tabela padrão da Intercert por nível e histórico), `/rede/parametros` (rótulos). **Parceiro** — `/rede/minha` (meu nível, parceiro acima, diretamente abaixo e descendentes por nível, "Meus custos", árvore da minha rede, preços dos filhos por nível com a margem da camada e links para as exceções). **Escritório contador** — cartão "Minha rede de certificação" no painel da carteira (revenda acima e "Meus preços") e o item de menu "Minha rede".
- **Auditoria.** Criar/vincular, mover, suspender, reativar, encerrar, regras de preço (com antes/depois e margem), exceção retirada, rótulos e catálogo. O histórico do nó reúne os eventos com `entityType = "cert_network_node"` de qualquer empresa (quem agiu); a empresa do nó recebe uma cópia no próprio histórico (papel "Plataforma Intercert (rede)" ou "Parceiro acima na rede").
- **Recurso liga/desliga** `feature.redeCertificacao` (Parâmetros › Recursos, empresa): **padrão por tipo de empresa** (`KIND_FEATURE_DEFAULTS`/`featureDefaultFor`) — ligado em parceiros da rede e escritórios contábeis, **desligado no varejo** (não aparece na loja; a plataforma pode ligá-lo se operar de uma empresa de varejo). Desligado, menu e telas somem; nada é apagado.
- **Demonstração** (`src/domain/seed/modules/network.ts`, idempotente): empresa da plataforma "Intercert Certificação (DEMO)" com o usuário **rede** (perfil "Gestão da rede Intercert (DEMO)" com `network.manage`); **Master** Rede Nordeste → **Regionais** Ceará e Bahia → **Revendas** Juazeiro do Norte e Fortaleza (Ceará) e Salvador (Bahia), cada uma com um **vendedor** de cidade; o escritório de demonstração (Contábil Horizonte) como **Contador** abaixo de Juazeiro. Tabelas por nível definidas por cada parceiro de cima (ex.: e-CPF A1 — custo AC R$ 60, Master R$ 80, Regional R$ 95, Revenda R$ 110, Contador R$ 120, mínimo ao cliente final R$ 120, padrão R$ 150; BirdID com preço fixo). Acesso rápido: `rede`, `master`, `regional.ce`, `regional.ba`, `revenda.juazeiro`, `revenda.fortaleza`, `revenda.salvador`, `vendedor.juazeiro`, `vendedor.fortaleza`, `vendedor.salvador` (senha de demonstração). A atualização da demonstração (`demo-update`) passou a procurar a loja de demonstração pelo tipo varejo.
- **Testes**: `tests/network.test.ts` (tipo e perfis, permissões e sincronização, padrão do recurso por tipo, níveis, caminho e código, vínculo de escritório e unicidade, cadastro pelo administrador do nó e recusa ao vendedor, e-mail duplicado sem empresa órfã, visibilidade, mover com ciclo e recálculo do caminho, suspender/encerrar, rótulos, catálogo e preservação do custo AC, cascata com todas as recusas, exceção × tabela padrão, `canEdit`, vigência/histórico, camada de baixo, mover encerra exceções) e `tests/network-seed.test.ts` (demonstração completa e repetível).
- **Fica para as etapas seguintes**: ~~**2** — solicitação/venda de certificado pelo parceiro e pelo contador com `effectivePrice` (preço de venda entre mínimo e padrão conforme `canEdit`), vendedor atribuído~~ — **entregue no §45** (com retrato da cascata, vouchers, cupons, BirdID gratuito, aviso de venda repetida e o painel de renovações por camada, que adianta a parte de renovações da etapa 4); ~~**3** — financeiro em cascata: contas a receber/pagar automáticas entre as camadas, DRE em cascata (receita, custo do nível acima, custo AC na Intercert, margem da camada)~~ — **entregue no §46** (modalidades pré-pago/pós-pago/comissionado/split, carteira, fechamentos, custo AC, indicação, estorno em cascata, DRE por camada e “Resultado da rede”); **4** — ~~painel de renovações por vendedor/parceiro expandindo subordinados (como no InterSuite)~~ (feito no §45) e metas; **5** — comissões de vendedores e repasses; **6** — relatórios consolidados da rede (vendas, margem e ranking por nível/UF/região) e exportações; **7** — integração com as AC1 (Soluti/Serpro) para emissão e conciliação do custo AC, e portal do cliente final.
## 44. Ajustes das telas 01–48: autorização no PDV, autenticação em duas etapas, limite de devolução e em trânsito [Decisão]

> Ajustes apontados pela comparação com o PDF de telas comentadas (telas 04, 11, 27 e 36), aprovados pelo dono. Nada do que já existia muda de significado; as operações novas chegam aos perfis já gravados pela sincronização de modelos (§ perfis de sistema, `ACTIONS_ADDED_TO_TEMPLATES`).

**Operações especiais novas** (`src/lib/permissions.ts`): **`pdv.remove_item`** “Remover item já registrado no atendimento do PDV (sem autorização do supervisor)”, **`pdv.cancel_cart`** “Cancelar atendimento do PDV com itens (sem autorização do supervisor)” e **`sale.return_over_limit`** “Registrar devolução acima do valor máximo sem autorização do gerente”. Modelos: **Gerente** e **Administrador** (todas as operações de loja); **não** o Caixa. Não existe perfil “Supervisor” nos modelos: supervisor = qualquer usuário cujo perfil tenha a operação (Gerente por padrão, ou perfil criado pelo administrador). Na matriz de perfis, as operações `pdv.*` passam a aparecer no grupo do módulo PDV (antes caíam em Administração).

**Tela 04 — remover item e cancelar atendimento (PDV).**
- *Item já registrado* = item que está no atendimento gravado no servidor (o PDV grava a cada alteração). O autosalvamento (`saveCart`) **recusa** diminuir a quantidade de um SKU já gravado (código `remove_item_required`); toda remoção — linha inteira, tecla Del, botão −, quantidade menor no diálogo do item — passa por `removeCartItem` (ação `removeCartItemAction`), que confere permissão, parâmetro e exceção, e registra. A reimportação do mesmo orçamento/pedido no atendimento substitui os itens pelo documento (`saveCart(..., { replaceItems: true })`, registrada como importação).
- **Sem a permissão**, o servidor responde `approval_required` e o PDV abre o diálogo com **login e senha do supervisor** no próprio terminal — o mesmo mecanismo (`verifySupervisor`) e o mesmo padrão de tela do desconto acima do limite. Senha errada ou autorizador sem a operação: recusado e auditado (`supervisor.denied`).
- **Parâmetros** (Administração › Parâmetros › Vendas e PDV, empresa/filial): `pdv.removeItemRequiresAuth` “Exigir autorização para remover item já registrado” (**ligado**), `pdv.cancelCartRequiresAuth` “Exigir autorização para cancelar o atendimento” (**ligado**) e `pdv.removeItemGraceSeconds` “Remover item recém-lançado sem autorização” (**0 = sem exceção**, até 600 s). A exceção usa a **última inclusão do SKU** no atendimento (`carts.lastAddedAt`, gravada pelo servidor quando a quantidade do SKU aumenta) — aproximação deliberada: o tempo conta da última vez que aquele produto foi lançado.
- **Cancelar atendimento com itens** (inclusive **descartar pré-venda**) segue a mesma regra; atendimento vazio é descartado sem autorização (as substituições internas de atendimento vazio continuam iguais).
- **Registro.** Cada remoção vira um registro no atendimento (`carts.removedItems`: produto, quantidade removida e restante, valor proporcional ao total da linha — preço efetivo, descontos e acréscimos do item, sem promoções —, operador, quem autorizou, motivo opcional, se foi pela exceção) e na auditoria `cart.item_remove`; o cancelamento grava `cancelledBy`/`cancelApprovedBy(Name)` e a auditoria `cart.cancel` (valor, itens, quem autorizou). Ambos levam as referências `terminal:<id>` e `cash_session:<sessão aberta do terminal>`: aparecem no **histórico da sessão de caixa** e na seção **“Itens removidos e atendimentos cancelados”** da aba Vendas da sessão e do **relatório do caixa** (contagem e valor por operador, quantos com autorização, lista dos eventos) — `sessionPdvControls`.

**Tela 11 — devolução acima do limite.** Parâmetro `sales.returnMaxWithoutManager` “Valor máximo de devolução sem autorização do gerente” (Vendas e PDV, empresa/filial, **0 = sem limite**, padrão — o “vazio” do pedido). Comparado com o **valor dos itens da devolução** (`itemsTotal`, o mesmo exibido como “Valor da operação”). Acima dele, sem `sale.return_over_limit`, a devolução exige login e senha de quem tem a operação (campos na própria tela; `verifySupervisor`); sem autorização, `approval_required`. Quem autorizou fica na devolução (`returns.approvedById/approvedByName`, mostrado no comprovante) e na auditoria `sale.return`. Repetição da mesma devolução (idempotência) não pede autorização de novo.

**Tela 27 — “Em trânsito”.** **Não é um estado novo da máquina**: é um registro opcional sobre o pedido **enviado ou parcialmente recebido** (`purchase_orders.transitAt` + `transitInfo`: data de despacho, transportadora, código de rastreio, previsão de entrega, observação, quem registrou), feito pelo botão “Em trânsito” no pedido (`registerOrderInTransit`, permissão Compras/editar, filial do pedido; pode ser atualizado — auditoria `purchase_order.in_transit` e `purchase_order.transit_update`). Motivo: o status continua `sent`/`partial`, então recebimento, reposição, orçamento de compras, fornecedores e todas as listas que usam “aprovado/enviado/parcial” seguem funcionando sem mudança. Na lista `/compras/pedidos` há a etapa/filtro **“Em trânsito”** (`?status=in_transit`) entre “Enviados” (agora só os ainda não despachados) e “Parcialmente recebidos”, e o selo “em trânsito”. A **previsão do transporte**, quando informada, substitui a do pedido no atraso (`effectiveExpectedDate`): coluna Previsão, indicador de atrasados, aviso no pedido e rotina diária `purchases.followup` (“Entrega em trânsito atrasada”, com transportadora e rastreio). Previsão nova no futuro resolve o aviso de atraso anterior.

**Tela 36 — autenticação em duas etapas (TOTP).**
- **Algoritmo**: RFC 6238 sobre RFC 4226 com o `crypto` do Node (sem dependência nova) — HMAC-SHA-1, 30 s, 6 dígitos, janela ±1 intervalo; o intervalo aceito fica em `users.totpLastStep` e um código do mesmo intervalo (ou anterior) é recusado (sem reuso; trava de uso único por id determinístico em `operations`). Segredo de 160 bits em Base32; QR code `otpauth://totp/Intercert%20ERP:<login>?…` gerado com a biblioteca `qrcode` já usada no Pix/carnê.
- **Guarda**: segredo **cifrado** (AES-256-GCM, `src/lib/auth/secret-box.ts`) com a chave `AUTH_ENCRYPTION_KEY` (variável nova, recomendada em produção) ou, sem ela, derivada de `APPWRITE_API_KEY`; trocar a chave obriga recadastrar. Depois de ativado, o segredo **não é mais exibido**. **Dez códigos de recuperação** de uso único (formato `xxxxx-xxxxx`), mostrados uma vez (copiar/baixar) e guardados **só como hash** (SHA-256).
- **Cadastro pelo usuário** (menu do usuário › “Segurança (duas etapas)”, `/conta/seguranca`): gera o segredo como **pendente** (`totpPendingEnc`), mostra QR code e chave, e só ativa depois de um código válido. **Desativar exige senha + código** (do aplicativo ou de recuperação) e é recusado quando o perfil exige. “Gerar novos códigos de recuperação” exige um código válido. Tudo auditado (`user.2fa_enable`, `user.2fa_disable`, `user.2fa_recovery_codes`).
- **Por perfil**: opção “Exigir autenticação em duas etapas” no cadastro do perfil (`roles.requireTwoFactor`; entra no antes/depois da auditoria do perfil). Exigência no login = **algum perfil do usuário em qualquer empresa** exige. Usuário que exige e não cadastrou: depois da senha vai para o **cadastro obrigatório** (QR + confirmação) em `/login/duas-etapas`, sem acesso ao resto até concluir; sessão já aberta de quem passa a ser exigido (perfil da empresa ativa) deixa de valer e o próximo login leva ao cadastro. Administrador da instalação (`isAdmin`) não tem perfil: só usa 2FA se cadastrar.
- **Login**: senha correta ⇒ a sessão do provedor fica guardada **cifrada** num desafio (`auth_challenges`, coleção efêmera, 10 min; cookie httpOnly `ic_2fa`) e o navegador **só recebe o cookie de sessão depois do código** (ou do código de recuperação). “Manter conectado” vale para a sessão entregue depois da segunda etapa — não a dispensa. Senha correta fica no histórico como `auth.password_ok` (resultado “pending”, não zera o contador); **código errado conta como tentativa inválida no mesmo bloqueio** (5 tentativas em 15 min, `auth.2fa_failed`); na 5ª o desafio é descartado e a sessão guardada encerrada. Voltar ao login descarta o desafio. Uso de código de recuperação é registrado.
- **Redefinição pelo administrador** (usuário › “Redefinir duas etapas”, com motivo; mesmas regras de gestão da senha): apaga segredo e códigos, encerra sessões locais e audita `user.2fa_reset`. A tela do usuário mostra a situação do 2FA.
- **Demonstração**: usuários demo e perfis padrão sem 2FA nem exigência — o acesso rápido (`SHOW_DEMO_LOGIN`) continua entrando direto. Com o acesso rápido ligado, os usuários da lista nunca recebem a segunda etapa, mesmo que alguém ligue a exigência no perfil deles (§47). A autorização do supervisor no terminal (desconto, remoção, cancelamento, devolução) continua por login e senha (sem código).

**Testes** (`tests/ajustes-telas.test.ts`, `tests/role-sync.test.ts`, ajustes em `tests/sales.test.ts` e `tests/lots-reservations.test.ts`): permissões e sincronização; autosalvamento recusa remoção; remoção com autorização (senha errada, autorizador sem permissão), registro e auditoria com a sessão; gerente sem autorização; exceção de segundos e parâmetro desligado; cancelamento com/sem itens e parâmetro; contagem por operador no relatório; devolução abaixo/acima do limite, autorização e gerente; em trânsito (só depois do envio, datas, previsão efetiva, atualização auditada, recebimento a partir do pedido em trânsito); TOTP com os vetores do RFC 6238 (SHA-1), Base32, janela e reuso; cifra; login sem 2FA (direto) e com 2FA (sessão retida até o código, “manter conectado”), recuperação de uso único, desativação com senha + código, bloqueio após 5 códigos errados, redefinição pelo administrador, perfil exigindo (cadastro no login, não pode desativar) e usuários demo sem 2FA.

**Pendências / próximos passos:** autorização do supervisor no terminal com código TOTP (hoje só senha); “dispositivo confiável” para pular o código por N dias (não implementado — cada login pede o código); exceção de N segundos por linha (hoje por SKU); limite de devolução por valor compensado (hoje pelo valor dos itens); relatório consolidado de remoções/cancelamentos por período (hoje por sessão de caixa e pelo histórico); rastreio com link da transportadora.

## 45. Rede de certificação — etapa 2: venda com preço da rede, vouchers, cupons, duplicidade e renovações por camada [Decisão]

> Aprovado pelo dono. Referência funcional: o InterSuite (Nova venda, vendas Pendente/Validação/Emitido, BirdID gratuito, pacotes de vouchers, cupons e renovações por consultor) — sem repetir os defeitos dele: valores sempre em **centavos inteiros** (MoneyInput e `formatMoney`, nunca ×100 na tela), saldo de voucher **sempre calculado** (nunca “N/D”), **aviso de venda repetida**, situação “vencido/perdido” explícita e datas formatadas (`formatDate`).

**Venda = o mesmo ciclo da Tela 67 (§22), sem duplicar regra.** A venda do parceiro é uma `certificate_requests` com `channel = "network"` na empresa do parceiro (Master/Regional/Revenda), com o mesmo protocolo `CERT-0001` por empresa e as mesmas etapas (cobrança → confirmação do pagamento pela equipe → validação do titular → emissão → autorização/entrega → download protegido com senha). O domínio da Tela 67 foi generalizado por um único ponto: `isOwnerActor(ctx, r)` decide o “lado dono” — escritório (`accounting.certificates`, carteira visível) ou parceiro (`network.sell` e, para operar a venda de outro vendedor, `network.sales_all`). `getCertificateRequest`/`listCertificateRequests` (Tela 67) ignoram as vendas da rede; avisos ao dono apontam para `/rede/vendas/<id>`; a emissão de uma venda da rede grava o certificado em `accounting_certificates` da empresa do parceiro (`channel = "network"`, `customerId`, vendedor), que alimenta as renovações. Os formulários da Tela 67 (cobrança, cancelamento, autorização, emissão) passaram a aceitar a ação por propriedade — o padrão continua o do escritório. **Tela 67 inalterada** para escritórios fora da rede (testes existentes verdes).

**Preço da rede** (`quotePrice`, puro, e `cascadeChain` em `prices.ts`): preço padrão = `defaultPrice` do nó vendedor; outro valor só com `canEdit`; nunca abaixo do `minPrice`. A tela mostra custo e margem do vendedor. **Contador (Tela 67)**: quando o escritório é nó da rede, a nova solicitação usa o preço do nó contador com a mesma régua (produto sem preço na rede é recusado com mensagem; escritório suspenso não abre solicitação); fora da rede, o catálogo como antes. Produtos gratuitos não aparecem na Tela 67.

**Retrato imutável da cascata** (`CascadeSnapshot`, `src/domain/network/cascade.ts`): data, produto, **custo AC**, cada nível do caminho (nó, nome, nível, custo pago ao de cima), custo/mínimo/padrão/`canEdit` do vendedor, preço pedido, **preço final**, margem do vendedor, cupom (código, **emissor**, desconto, se foi limitado, quanto ficou abaixo do mínimo, **quem absorve**) e voucher (pacote, compra, lote, **preço unitário pré-pago**, quem vendeu o pacote, código, presente) e `costCovered`. [Decisão] **O retrato completo é registro da plataforma** (`cert_sale_cascades`, `companyId = "platform"`): a solicitação, o histórico e o backup da empresa guardam só a **visão do vendedor** (`sellerView`) — assim nenhum dado de custo acima do pai sai pela auditoria, exportação ou backup do parceiro. **Visibilidade** (`maskCascade`, puro e testado): a plataforma vê tudo; um nó vê o **próprio custo** (o que paga ao pai), quanto ele e os níveis **abaixo** ganham e só o **nome** do pai direto — nunca o custo do pai, os níveis acima dele nem o custo AC. Base do financeiro em cascata (etapa 3) e das comissões.

**Clientes de certificado do parceiro** (`cert_customers`, empresa do parceiro). [Decisão] Coleção própria em vez de `accounting_clients`: o cliente contábil carrega regime, vínculo com empresa do ERP, departamentos e responsáveis da carteira (§21) que não existem para o titular de um certificado vendido por uma revenda; o cadastro do parceiro é simples — PF/PJ, CPF/CNPJ **validado** e único no parceiro, contato, endereço, “tem BirdID?” (e validade), dono (vendedor que cadastrou). Código `CL-0001` por empresa. O vendedor vê os clientes que cadastrou ou para quem vendeu; quem tem `network.sales_all` vê todos; cadastrar CPF já existente de outro vendedor responde sem expor os dados.

**Visibilidade das vendas** (`listNetworkSales`/`getNetworkSale`): vendedor (sem `network.sales_all`) — só as próprias; gestor/administrador/financeiro do nó (`network.sales_all`) — todas do nó; **níveis acima** — consulta das vendas dos descendentes (inclusive as do escritório-contador pela Tela 67), sem operar; plataforma — todas. Fora disso a venda responde como inexistente. Filtros: situação (inclusive “cobrança vencida” e “emitidas”), parceiro, vendedor, produto, período e busca; progresso Pagamento → Validação → Emissão → Download.

**BirdID gratuito.** Catálogo ganha o campo opcional `free` e o produto padrão **“BirdID gratuito · 5 anos”** (`birdid_free_60m`, R$ 0, 60 meses, custo AC 0; produto gratuito exige preço e custo AC zerados). Venda gratuita só para **pessoa física**, sem cupom/voucher, **sem cobrança**: nasce em “validação do titular” (pagamento registrado como “SEM COBRANÇA”) e avisa a equipe. **Um BirdID gratuito ativo por CPF** (`cert_free_claims`, id determinístico por CPF — duas vendas simultâneas: só uma passa; ativa = em andamento, ou emitida e ainda válida); cancelar antes da emissão libera; a emissão grava a validade e marca o titular “tem BirdID” (qualquer venda de BirdID marca). Venda sem cobrança (gratuita ou voucher presente) pode ser cancelada enquanto está na validação.

**Vouchers** (`vouchers.ts`). **Pacote** (`cert_voucher_packages`, código `PV-0001`): criado por um nó (`network.vouchers`, não contador) ou pela plataforma — nome, vigência, itens produto × quantidade × preço unitário (**não abaixo do custo de quem vende**; plataforma: do custo AC), destinatário opcional (um nó abaixo). **Compra** (o nó de baixo compra) ou **atribuição** (quem vende escolhe o nó abaixo): idempotente pela chave do formulário; gera um **lote por produto** (`cert_voucher_lots`) e, se pedido, um código por unidade (`cert_voucher_codes`). **Financeiro**: como já existe `createTitle` idempotente, a compra lança **contas a receber** na empresa de quem vende (categoria “Vendas aos parceiros abaixo na rede”) e **contas a pagar** na do comprador (“Custo de certificados (compra do nível acima)”), vencimento em 7 dias; pacote da plataforma recebe na empresa de quem o criou se ela for parceira; falha de lançamento (ex.: período fechado) não desfaz a compra e fica anotada nela. **Saldo sempre calculado**: no lote, `committed` (resgatado + reservado em códigos) só cresce com **limite atômico** (`increment … max: qty` — resgates simultâneos nunca passam do comprado); disponível = comprado − comprometido enquanto vigente; depois da validade, o que sobrou aparece como **vencido** e nada é resgatado. **Resgate na venda** (saldo, do lote que vence primeiro; ou código): consome 1 unidade do produto do vendedor, **cobre o custo daquela unidade** (retrato: pacote e preço unitário; a margem do vendedor é sobre o preço unitário pago), registro único por venda (`cert_voucher_redemptions`, id determinístico). **Estorno** quando a venda é cancelada antes do pagamento: uma única vez (trava em `counters`), a unidade volta ao saldo ou o código volta a “disponível”. **Voucher presente**: código emitido pelo nó dono do saldo com “presente” — a venda com ele sai a **R$ 0** (sem cupom), direto à validação. Código cancelado devolve a unidade; código usado não reusa.

**Cupons** (`coupons.ts`, `cert_coupons`). Código **único na rede**, 3 a 20 letras/números, gravado em maiúsculas (id determinístico + índice único); desconto **% em pontos-base** ou **valor fixo em centavos** (percentual arredondado para baixo); produto opcional; nó atribuído (vale para ele e os de baixo; plataforma pode “toda a rede”) e vendedor opcional; validade; limite total e **por titular** (CPF/CNPJ); ativo/inativo com motivo. **Quem cria**: administrador/gestor do nó (`network.coupons`, operação nova) para o próprio nó e descendentes; a plataforma para todos; o vendedor não. Quem altera: o emissor (ou um nível acima dele); cupom de nível acima não é alterado por baixo. **Regra de preço**: com cupom o preço **nunca fica abaixo do custo do vendedor** (o desconto é limitado e a tela avisa); abaixo do **mínimo** só quando o cupom foi emitido por **nível acima** do vendedor (ou pela plataforma) — o emissor **absorve** a diferença (retrato: emissor, desconto, `belowMin`, `absorbedByNodeId`); cupom do próprio nó respeita o mínimo. **Uso** [Decisão]: **reservado na abertura da venda** (contadores atômicos com limite: total e por titular — dois vendedores não estouram o limite), **consumido** na confirmação do pagamento e **liberado** (uma única vez) no cancelamento antes do pagamento. Reservar em vez de contar só no pagamento evita vender acima do limite com cobranças em aberto.

**Proteção contra venda repetida** (`findDuplicates`): ao conferir a venda, se o titular (documento) já tem certificado do **mesmo tipo/titular** (A1/A3/BirdID × PF/PJ; certificado informado sem tipo compara só o titular) válido por **mais de 60 dias**, ou outra solicitação **em aberto do mesmo produto** (em qualquer canal da rede), a tela mostra os dados e a venda só é gravada com **motivo** (≥ 10 caracteres) — `duplicateAck` na venda e auditoria `network.sale_duplicate_ack`. Registros de outro canal aparecem sem protocolo (só produto e validade). Renovação antecipada (≤ 60 dias) não avisa.

**Renovações por camada** (`renewals.ts`, `/rede/renovacoes`). Fonte: `accounting_certificates` das empresas que são nós (emitidos pelas vendas dos parceiros + carteira dos escritórios-contadores, emitidos na Tela 67 ou informados); o certificado pertence ao nó da empresa em que está; vendedor = o da venda (no contador, o responsável do cliente). Situações (`renewalSituation`, puro): vence em 90/60/30/7 dias, **vencido** (até 30 dias — recuperável), **perdido** (mais de 30 dias sem renovação), **renovado** (nova emissão do mesmo titular e tipo em qualquer canal da rede). Painel: totais, **taxa de renovação do período** (renovados ÷ certificados com vencimento no período; padrão: de 30 dias atrás a 90 dias à frente), filtros (nível, nó, vendedor, produto, situação, período), **visão por camada** (o nó e cada filho com total, renovados, pendentes, perdidos, taxa e “ninguém agiu”, expandindo os descendentes e os vendedores de cada nó) e a lista com **Renovar** (abre a venda — ou a solicitação da Tela 67 — apontando o anterior) e **Registrar contato** (data, canal, resultado, próxima ação; `cert_renewal_contacts`, auditado). Visibilidade como nas vendas (vendedor só os dele; o contador com `accounting.certificates`, restrito à carteira visível); contato só pelo nó dono.

**Alerta “ninguém agiu”** (rotina diária `network.renewals`, `src/domain/routines/network.ts`): certificado a **≤ N dias** do vencimento (parâmetro da plataforma em Rede › Parâmetros, 1–30, **padrão 7**) — ou vencido há até 30 dias — **sem contato registrado** (nos 90 dias antes do vencimento) **e sem renovação aberta** avisa o **responsável do nó** (`network.sales_all`; no contador, `accounting.all_clients`) **e o nível imediatamente acima**; a **90/60/30 dias**, aviso ao vendedor (ou ao responsável do cliente no contador). Idempotente por certificado + vencimento + marco + destinatário.

**Permissões novas** (`ACTIONS_ADDED_TO_TEMPLATES`, chegam aos perfis já gravados): `network.sell` (Vendedor, Gestor, Administrador do parceiro), `network.sales_all` (Gestor, Administrador e Financeiro — consulta), `network.vouchers` e `network.coupons` (Gestor e Administrador), `network.renewals` (Vendedor, Gestor e Administrador). Perfis de loja e de escritório não recebem operações `network.*`; o contador mantém `accounting.certificates`. **Menu do parceiro**: Vendas de certificados, Clientes de certificado, Renovações, Vouchers e Cupons (item com “qualquer uma destas operações”, `anyAction`); escritório: “Renovações da rede”; plataforma vê tudo (inclusive no menu de uma empresa de varejo).

**Demonstração** (`seedSales` em `src/domain/seed/modules/network.ts`, marcador `demo.network.sales.done`): clientes em cada revenda; vendas aguardando pagamento, pagas/em validação e emitidas (com autorização registrada) em Juazeiro, Fortaleza e Salvador; pacote “Pacote Cariri — 10 e-CPF A1” da Regional Ceará comprado pela Revenda Juazeiro com 2 unidades resgatadas (e lançado no financeiro das duas); cupons **JUAZEIRO10** (10%, da própria revenda, 1 por titular) e **CEARA20** (R$ 20 da Regional para Fortaleza — nível acima absorve); BirdID gratuitos; certificados de vendas anteriores vencendo em 5, 7, 30 e 60 dias, vencido há 10 e perdido há 45, com contato registrado em dois (o de 7 dias fica sem ação, para o alerta).

**Testes**: `tests/network-sales.test.ts` (permissões e sincronização; retrato e visão do vendedor sem custos acima do pai; preço mínimo/`canEdit`/fixo; `quotePrice` com cupom limitado ao custo e abaixo do mínimo só de cima; mascaramento por nível; visibilidade de vendas e clientes; ciclo da Tela 67 reaproveitado; vouchers — custo do pacote, idempotência da compra e do resgate, financeiro nas duas pontas, estorno único, concorrência, presente, código não reusa, validade; cupons — quem cria, código, limites por titular e total sob concorrência, reservado/consumido/liberado, inativo; duplicidade com motivo e renovação antecipada; BirdID gratuito único, inclusive simultâneo; situações, painel por camada e alerta com destinatários e idempotência; Tela 67 com o preço da rede), `tests/network-seed.test.ts` (demonstração) e `tests/role-sync.test.ts`. Rodam também com `MEMORY_TX_MODE=deferred`.

**Pendências / próximas etapas**: ~~**3** — financeiro em cascata a partir do retrato (a receber/a pagar automáticos por venda entre as camadas, absorção do cupom pelo emissor, custo coberto por voucher não cobrado de novo)~~ — **entregue no §46**; **5** — comissões dos vendedores a partir do retrato; cupom/voucher na Tela 67 do contador (hoje só preço da rede); transferência de cliente entre vendedores; gateway de pagamento com confirmação automática (continua a confirmação pela equipe, §22); vencimento do título do pacote configurável (hoje 7 dias); exportação do painel de renovações; renovação “renovado” por outro emissor fora da rede (só dentro da rede).

## 46. Rede de certificação — etapa 3: financeiro em camadas (pré-pago, pós-pago, comissionado e split) e resultado por camada [Decisão]

> Aprovado pelo dono (reunião: “você pega o certificado comigo por um valor e vende por outro… ou eu te cobro — pós-pago, semanal, quinzenal ou mensal —, ou você insere créditos — pré-pago —, ou você é comissionado: no fim do período ou no split… cada camada tem contas a pagar e a receber… eu vendi para a AR mas comprei da AC1 — preciso de uma DRE para isso”). Dinheiro sempre em **centavos inteiros**; percentuais em pontos-base, arredondados para baixo. Base de tudo: o **retrato imutável da cascata** (§45).

**Modalidade comercial por relação pai→filho** (`cert_billing_agreements`, registro da plataforma): definida pelo **pai** (operação nova `network.billing`, nó ativo) ou pela **plataforma** (para quem está direto abaixo da Intercert, só ela), com **vigência** (hoje ou futura; a anterior termina na véspera; no mesmo dia substitui; com uma futura gravada não se cria outra antes) e **histórico** (auditado `network.billing_agreement` no nó e na empresa dele). Termos (`AgreementTerms`, `normalizeTerms`): modalidade, periodicidade do fechamento (**semanal** com dia da semana, **quinzenal** — dias 1 e 16, períodos 1–15 e 16–fim, alinhados ao mês —, **mensal** com dia 1–28), vencimento do título (0–60 dias após o fechamento), comissão (regra e liquidação), limite negativo e aviso de saldo do pré-pago e a comissão de indicação. [Decisão] **Relação sem modalidade definida = pós-pago mensal (dia 1), vencimento em 10 dias** — toda venda paga gera lançamentos, nunca “fica no ar”. A modalidade vale para a relação com o pai ATUAL (mover o nó volta ao padrão até o novo pai definir).

**Plano de liquidação** (`planSale`, função pura em `src/domain/network/billing-plan.ts`, testada): para cada venda, a partir do retrato e das modalidades vigentes **na abertura** (o plano é gravado com a venda em `cert_sale_finance` e não muda — mudar a modalidade vale para as vendas seguintes):
- Cada camada paga ao de cima o **seu custo do retrato**; o vendedor recebe o preço final; a Intercert recebe o custo do nível direto e paga o **custo AC** ao fornecedor (Soluti/Serpro, do catálogo). **Invariante (testada): preço pago pelo cliente = Σ resultado de cada camada (inclusive a Intercert) + custo AC** (`planCheck`).
- **Quem cobra o cliente final**: o vendedor no pré/pós-pago; se a relação do vendedor é **comissionada**, sobe até o primeiro nível acima cuja relação não é comissionada (ou a plataforma). [Decisão] **Regra principal da comissão = margem do filho pelo retrato**: o comissionado i recebe do de cima `c_i = preço final − custo_i` (opção: % do preço final), nunca menos do que repassa ao de baixo — o resultado de cada camada é exatamente o do retrato. Relação comissionada ACIMA de quem cobrou (o cliente pagou embaixo) é liquidada como custo acumulado no fechamento.
- **Cupom de nível acima** que deixou o preço abaixo do mínimo: o **emissor absorve** `belowMin` — o custo de cada camada entre o emissor e o vendedor cai nesse valor (o emissor ganha menos; ninguém mais muda). Cupom do próprio nó não chega abaixo do mínimo (§45).
- **Voucher**: o custo do vendedor já foi pago no pacote a quem vendeu (S): entre o vendedor e S nada é cobrado de novo (fluxo “coberto”, só informativo); de S para cima, a cascata segue (S paga o próprio custo). BirdID gratuito: tudo zero, nenhum lançamento.
- **Indicação do contador**: na venda, “Indicado por” lista os escritórios contadores **abaixo do vendedor** (ativos); o vendedor paga a comissão de indicação definida na modalidade dele (% do preço final ou valor fixo, **limitada ao resultado do vendedor** na venda), no fechamento ou no split. [Decisão] Mínimo correto: indicador = nó contador descendente do vendedor (respeita a visibilidade); indicação por escritório fora da subárvore fica para a etapa 5 (comissões).

**Liquidação por modalidade** (`src/domain/network/ledger.ts`):
- **Pré-pago** — carteira do filho junto ao pai (`cert_wallets`: saldo, reservado e **disponível = saldo − reservado**, extrato `cert_wallet_moves`). **Recarga** (pedida pelo pai/plataforma ou pelo próprio filho com `network.billing`): título **a receber no pai** e **a pagar no filho** (categorias “Créditos pré-pagos … (adiantamento)”, grupo do DRE **Adiantamentos** — fora do resultado); o crédito entra quando o **pai confirma o recebimento** (baixa do a receber dele na conta de recebimento + crédito, uma única vez — trava em `counters`); o filho baixa o a pagar dele no financeiro normalmente; recarga pendente pode ser cancelada (títulos cancelados). [Decisão] **Reserva na abertura da venda** (na MESMA transação da venda, incremento atômico com limite: disponível ≥ −limite negativo; sem limite = **bloqueia a venda** sem saldo, padrão) → **débito no pagamento** → **liberação** no cancelamento antes do pagamento; reserva/débito/liberação passam por uma trava única por venda e carteira. Reservar (como o cupom, §45) evita vender acima do saldo com cobranças em aberto e resolve a concorrência (testada: duas vendas simultâneas com saldo para uma — só uma passa). Venda bloqueada por saldo de um nível ACIMA mostra mensagem genérica (sem expor o ancestral). **Ajuste manual** (crédito/débito, motivo ≥ 10 caracteres, pai/plataforma, idempotente, débito respeita o limite). **Estorno** de venda paga recredita.
- **Pós-pago** e **comissão por período** — cada venda paga gera um lançamento **acumulado** (`cert_fin_entries`, status “a fechar”); o **fechamento** (`closeRelation`) junta os acumulados da relação até o corte e gera **UM título** a pagar de quem deve e a receber de quem recebe, com o extrato (`cert_closings`, código `FC-00001`): competência = fim do período (período financeiro fechado → competência de hoje, com nota), vencimento = data do fechamento + dias da modalidade. Corte = **véspera do dia de fechamento** (`closingCutoff`). Idempotente: id determinístico pela relação + corte + lançamentos; trava por relação contra fechamentos simultâneos (expira em 10 min); interrompido no meio, retoma; repetir não gera nada (os lançamentos já estão fechados). [Decisão] **Venda cancelada/estornada depois do fechamento entra como crédito no próximo** (lançamento negativo acumulado); saldo só de crédito não gera título — é **transportado**.
- **Split** (comissionado ou indicação “no pagamento”) — modelado sem credencial (Safe2Pay é a etapa 6): no pagamento, a ponta que repassa ganha um **a pagar já baixado** e a que recebe um **a receber já baixado** (“repasse do provedor de split”), lançamentos marcados **a conciliar** com o extrato do provedor; o título do cliente é baixado integral em quem cobrou (o repasse sai como pagamento — a conciliação do provedor mostrará o líquido).
- **Custo AC** (plataforma): cada venda paga acumula o custo AC devido ao fornecedor na **empresa da Intercert** (parâmetro novo em Rede › Parâmetros: empresa da plataforma, que não pode ser um nó; dia do fechamento mensal 1–28, padrão 1; vencimento, padrão 15 dias), fechado mensalmente como **a pagar ao fornecedor** (categoria “Custo AC”). A **receita da plataforma** = o que o Master (ou o nível direto) paga — fechada pela modalidade dele. Sem empresa da plataforma definida, os lançamentos dela ficam pendentes (aviso) e entram quando for definida.

**Cobrança do cliente final integrada à Tela 67/etapa 2 (sem quebrá-la)**: ao abrir a venda (`createNetworkSale`) ou a solicitação do contador na rede (`createCertificateRequest` → `createFirmNetworkRequest`, agora em transação com o retrato e o plano), o **título a receber do cliente** nasce na empresa de **quem cobra** (categoria “Receita de certificados digitais”, vencimento da cobrança); a **confirmação do pagamento** pela equipe baixa esse título (conta de recebimento: parâmetro `network.receivingAccountId` da empresa ou a primeira conta bancária ativa) e gera todos os lançamentos; o **cancelamento** antes do pagamento cancela o título e libera as reservas. Venda com preço da rede: o valor confirmado precisa ser o valor cobrado (o plano foi calculado sobre ele). Escritório fora da rede: Tela 67 inalterada (testes existentes verdes).

**Lançamentos idempotentes**: id determinístico por **venda + evento (pago/estorno) + fluxo** (`kind:pagador>recebedor`); títulos com `idemKey` por venda/fluxo/fechamento; a carteira só se move junto com o registro do movimento (id determinístico) na mesma transação. Falha de lançamento (ex.: período fechado, empresa sem conta) **não desfaz a venda**: fica em `issues` do plano (visível à plataforma na venda, com “Reprocessar lançamentos”) e a rotina diária reprocessa. Vendas anteriores à etapa 3 não têm plano e não geram lançamentos.

**Estorno de venda paga** (`reverseNetworkSale`, plataforma ou equipe de certificação, motivo ≥ 10 caracteres, só com o pagamento confirmado e **antes da emissão** — depois de emitido a revogação é com a AC): a venda vai a cancelada (`reversedAt/By/Reason`) e **cada lançamento recebe o inverso em cascata** — carteira recreditada; baixa do cliente e dos títulos do split estornadas (lançamentos inversos na conta) e títulos cancelados; acumulados com crédito negativo (mesmo fechamento, se aberto, ou o próximo); voucher volta ao saldo e o BirdID gratuito é liberado como no cancelamento. Idempotente (trava + ids determinísticos). A devolução do dinheiro ao cliente é feita por quem cobrou.

**Plano de contas da certificação** (`ensureNetworkCategories`, criadas na primeira movimentação em qualquer empresa da rede e na da plataforma; as já existentes de mesmo nome ganham o grupo do DRE se não tiverem): Receita de certificados digitais, Vendas aos parceiros abaixo na rede, Comissões recebidas da rede (Receita bruta); Custo de certificados (compra do nível acima), Comissões pagas na rede (repasses e indicações), Custo AC (grupo novo **Custo dos serviços**, que entra no lucro bruto — o grupo CMV continua sendo de mercadorias/estoque); créditos pré-pagos vendidos/comprados (grupo novo **Adiantamentos**, fora do resultado). Empresas parceiras novas já nascem com os grupos nas categorias padrão.

**DRE por camada**: a DRE existente (FIN-22) de cada empresa da rede mostra receita de certificados (clientes, vendas aos de baixo, comissões recebidas), **custo pago ao nível acima**, comissões e custo AC em “Custo dos serviços” e o **lucro bruto**; no **pré-pago**, o custo/receita é reconhecido a **cada venda debitada** (linhas “débitos de créditos pré-pagos”, na data do pagamento — `networkDreItems`) e a recarga fica em Adiantamentos (sem dupla contagem; a conferência da DRE continua zerando). **“Resultado da rede”** (`/rede/financeiro`, `networkResult`): para o nó e os descendentes, por período (data do pagamento) — vendas, receita (do cliente, dos de baixo, comissões), custo (pago acima, comissões, custo AC), margem por camada e por produto; a plataforma vê a cascata completa (custo AC → receita Intercert → margem de cada nível, com a conferência cliente = Σ margens + custo AC). Visibilidade (§45, `maskPlan`): um nó vê o próprio custo pago ao pai e os resultados dele e dos de baixo — **nunca** o resultado do pai, fluxos acima dele nem o custo AC. [Decisão] O resultado é a **visão econômica por venda** (voucher: o custo pré-pago no pacote conta na venda em que foi usado); a DRE é a visão contábil por competência dos títulos.

**Telas**: no detalhe do nó (`/rede/[id]`, aba **Financeiro**: pai, níveis acima com consulta, plataforma): modalidade e vigência (com histórico e o formulário “Definir nova modalidade”), saldo pré-pago (saldo, reservado, disponível), recargas (confirmar recebimento/cancelar), extrato, **prévia do próximo fechamento** (lançamentos acumulados e data do próximo fechamento automático) com **“Fechar período agora”** (confirmação com o total), “Ajuste” e os fechamentos. No parceiro (e no escritório contador): **“Meu financeiro com o nível acima”** (`/rede/minha/financeiro`) — modalidade, saldo, recarga, fechamentos e os títulos no próprio financeiro. **Fechamento** (`/rede/fechamentos/[id]`): período, partes, vencimento, link para o título da empresa de quem olha e as vendas incluídas, com **exportação CSV/XLSX** (`/api/export/network-closing`). Na venda (`/rede/vendas/[id]`): card “Financeiro em camadas” (fluxos mascarados, situação de cada lançamento, “a conciliar” do split, pendências) e o **estorno da venda paga** (plataforma/equipe). Nova venda: campo “Indicado por (contador)”. Parâmetros da rede: financeiro da plataforma. Menu: “Meu financeiro com o nível acima” e “Resultado da rede”.

**Rotina diária** `network.billing` (por empresa; idempotente): fecha as relações vencidas em que a empresa é a **pagadora** (pós-pago, comissão por período, indicação e, na empresa da Intercert, custo AC — pelo corte da modalidade), retoma fechamentos com título pendente, reprocessa lançamentos com pendência e avisa **saldo pré-pago baixo** (disponível abaixo do aviso da modalidade) ao filho (`network.finance_view`) e ao pai (`network.billing`) — uma vez por carteira e recarga (o aviso é resolvido na recarga seguinte).

**Permissões novas** (`ACTIONS_ADDED_TO_TEMPLATES`): `network.billing` “Financeiro com os parceiros abaixo: definir a modalidade, recarregar créditos, ajustar a carteira e fechar períodos” (**Administrador** e **Financeiro** do parceiro) e `network.finance_view` “Ver o financeiro da rede” (**Administrador, Gestor e Financeiro**). O vendedor não vê. Perfis de loja e de escritório não recebem; o escritório contador vê o próprio financeiro com a revenda pela permissão do módulo Financeiro. O financeiro do parceiro (`partner_finance`) aprova, baixa e concilia os títulos gerados pelo financeiro normal do ERP.

**Demonstração** (`seedBilling` em `src/domain/seed/modules/network.ts`, marcador `demo.network.billing.done`, roda antes das vendas da etapa 2 — só em demonstração nova, como a etapa 2): empresa da Intercert definida; Intercert → Master e Master → Regionais **pós-pago mensal**; Regional Ceará → Revenda Juazeiro **pré-pago** (recarga de R$ 1.000 confirmada, aviso abaixo de R$ 200, indicação de 10% ao contador — a venda da farmácia foi indicada pelo escritório de demonstração), com reserva da venda aguardando pagamento e débitos das pagas (as com voucher não debitam); Regional Ceará → Revenda Fortaleza **pós-pago quinzenal** (um fechamento feito — a venda da padaria — e o período seguinte aberto — a da Elisa); Regional Bahia → Revenda Salvador **comissionado por split** (o cliente paga à Bahia; a comissão de Salvador cai baixada nas duas pontas, a conciliar); Intercert com o custo AC acumulado.

**Testes**: `tests/network-billing.test.ts` (plano puro: pós-pago, pré-pago, comissionado com margem e % e comissão acima de quem cobra, cupom absorvido, voucher, indicação limitada, mascaramento e períodos; modalidade — quem define, vigência e histórico; pré-pago — bloqueio sem saldo, recarga com títulos e crédito só na confirmação, reserva/débito/liberação, idempotência do pagamento, concorrência, ajuste e limite, DRE com débito como custo/receita e recarga fora do resultado, aviso de saldo idempotente, estorno recreditando; pós-pago — fechamento único nas duas pontas, repetição sem título novo, estorno depois do fechamento como crédito transportado e abatido no próximo, rotina idempotente; indicação; Tela 67 do contador na rede; split com títulos baixados e estorno em cascata; comissão por período; custo AC e receita da plataforma; invariante preço = Σ margens + custo AC; visibilidade do resultado e do financeiro da relação), `tests/network-seed.test.ts` (demonstração) e `tests/role-sync.test.ts`. Rodam também com `MEMORY_TX_MODE=deferred`.

**Pendências / próximas etapas**: integração real do split e do pagamento do cliente pela **Safe2Pay** (etapa 6 — hoje a confirmação continua pela equipe e o split é modelado “a conciliar”); conciliação automática do extrato do provedor; mover um nó com saldo pré-pago (a carteira fica com o pai anterior — devolução/ajuste manual); indicação por escritório fora da subárvore do vendedor e comissões dos vendedores (etapa 5); limite de crédito do pós-pago (bloqueio por inadimplência do filho); fechamento quinzenal/semanal que cruza o mês reconhece a competência no fim do período; recarga confirmada automaticamente pela baixa do título no financeiro (hoje pela tela da rede); exportação do “Resultado da rede”.

## 47. Tela de login com o banco indisponível: motivo na tela e acessos da demonstração sempre visíveis [Decisão]

> **Atualização de 01/12/2026 (decisão do titular):** na entrada em produção o acesso rápido saiu da produção (`ERP_AMBIENTE=producao`; `SHOW_DEMO_LOGIN` ficou só na homologação) e a demonstração saiu do banco de produção (§54). O aviso de banco indisponível continua valendo.

> Origem: em 12/11/2026 ninguém conseguia entrar e a lista de acessos da demonstração tinha sumido da tela de login. Causa: o projeto do Appwrite Cloud (plano gratuito) estava **pausado por inatividade** — o serviço respondia `403 project_paused` a qualquer chamada. A tela engolia o erro (lista vazia, nenhum aviso) e o login terminava em exceção (“erro no servidor”), o que levava a procurar o problema no usuário e na senha.

**Regra do Appwrite (fonte: changelog oficial de 20/02/2026 e 29/06/2026).** Projeto do plano gratuito **sem atividade de desenvolvimento no console do Appwrite por 7 dias seguidos é pausado**; pausado, não atende ninguém nem roda tarefas; é reativado na hora pelo console; **90 dias pausado, é apagado com todos os recursos** (o Appwrite avisa por e-mail antes). Planos pagos não são pausados nem apagados por inatividade. **As chamadas da aplicação não contam como atividade**: o projeto foi pausado três vezes — 16/10, 27/10 e 10/11/2026 (avisos do Appwrite por e-mail) —, a última com a rota diária `/api/keepalive` (criada em 02/11 justamente para evitar isso) agendada todos os dias. A rota fica como **monitor** (banco pausado ⇒ `503` e registro nos logs da Vercel no mesmo dia), não como prevenção — ver `docs/pendencias-externas.md`, item 1.

**Segundo bloqueio: cota do plano.** Em 11/11/2026 o Appwrite avisou que a organização passou da cota de **leituras do banco** do plano gratuito — **675,63 mil de 500 mil no mês (135%)** — e que o acesso ficou restrito. A leitura é contada **por linha devolvida**, não por chamada (50 linhas numa consulta = 50 leituras; consulta vazia = 1); o gratuito inclui 500 mil leituras e 250 mil gravações por mês, sem excedente (as operações passam a ser limitadas até o período virar ou o plano subir); o Pro inclui 1,75 milhão de leituras e 750 mil gravações, com excedente de US$ 0,06 por 100 mil leituras e US$ 0,10 por 100 mil gravações. A cota é da organização (dois projetos no gratuito: este e outro do titular). Consequência prática: **reativar o projeto pausado pode não bastar** enquanto a cota não zerar. O volume vem do desenho das telas: indicadores e relatórios calculados dos registros (`listAll`, ~900 pontos no código, 367 nas páginas) e as cargas da demonstração — uso leve de demonstração já consumiu a cota de um mês.

**Classificação da indisponibilidade** (`src/lib/db/outage.ts`, `dbOutageOf`): `paused` (tipo `project_paused`), `quota` (limite do plano: 429 numa chamada do servidor — a chave de API não passa pelo limite de requisições por visitante — ou resposta que fale de uso, cota, plano, cobrança ou congelamento; o Appwrite não publica o tipo desse erro, por isso vale o conteúdo da resposta; estados do próprio usuário, `user_*`, não entram), `credentials` (demais 401/403: chave expirada, sem escopo ou de outro projeto — o texto do aviso também manda conferir se a organização está com o acesso restrito) e `unreachable` (rede, tempo esgotado, 5xx). O que não é indisponibilidade (404, consulta inválida, conflito, erro de programação) devolve `null` e segue o tratamento de quem chamou. O detalhe técnico vai só para o log do servidor.

**Tela de login** (`src/app/(auth)/login`): 
- `loginScreenState()` (`access.ts`) lê uma vez o estado: instalação vazia (continua indo ao primeiro acesso — **falha de leitura nunca é tratada como instalação vazia**), banco indisponível e acessos da demonstração. Erro não reconhecido ao ler os usuários também vira “banco fora do ar”: sem ler usuários não existe login.
- **Aviso no topo do cartão** (`outage-notice.tsx`): diz que **não é problema de usuário nem de senha**, o motivo e quem resolve. Pausado: como reativar, botão para o console do Appwrite, “Tentar novamente” e o alerta dos 90 dias. Limite do plano: ver o uso da organização no console; zera na virada do período ou com o upgrade. Acesso recusado: conferir a restrição da organização e as variáveis. Sem resposta: aguardar e tentar de novo. O aviso aparece **com ou sem** o acesso rápido (em operação real também): o texto não expõe nada além do que a tela já mostra (“Armazenamento: Appwrite”).
- **Acessos da demonstração sempre visíveis** no ambiente de teste (`SHOW_DEMO_LOGIN=1` ou memória): com o banco no ar, a lista vem do banco (somente `isDemo`, ativos, com acesso criado e não bloqueado, nunca o administrador geral); **sem resposta do banco, a tela mostra a lista de reserva** (`DEMO_DIRECTORY`: login e setor, na mesma ordem) com a senha de demonstração, e os botões “Entrar” ficam desligados enquanto o banco não volta. Falha que não é do banco só na montagem da lista: lista de reserva com os botões ligados e sem aviso de bloqueio.
- **Decisão do titular (13/11/2026): os logins de acesso ficam na tela inicial até ele mandar tirar.** Não desligar, esconder nem remover o acesso rápido por iniciativa própria — nem para “operação real”, nem por segurança (a senha da demonstração fica visível na tela e o titular sabe disso). Quem desliga é o titular: apagando `SHOW_DEMO_LOGIN` na Vercel ou pedindo para apagar.
- **Usuários da lista protegidos enquanto o acesso rápido estiver ligado** (`isQuickAccessUser`, `src/lib/auth/quick-access.ts`; só com `SHOW_DEMO_LOGIN=1` — a demonstração volátil em memória não trava nada). Como qualquer visitante entra como Administração, nenhum usuário da lista pode sair dela nem deixar de entrar pelo botão: inativar ou suspender é recusado; trocar a senha só é aceito para a própria senha da demonstração (conserta um acesso alterado antes da regra); e-mail e login não mudam; não vira administrador geral (que não aparece na lista); autenticação em duas etapas não se aplica — o cadastro é recusado, o perfil que exige não vale para eles e um autenticador antigo é ignorado no login (o aparelho de quem cadastrasse primeiro trancaria o botão de todos); tentativas erradas não bloqueiam (a senha está na tela; o bloqueio só serviria para um estranho trancar o acesso); “Esqueci minha senha” não gera link de troca (responde que a senha é a do acesso rápido). Valem para qualquer editor, inclusive o administrador geral. O resto do cadastro continua editável. A recusa diz o motivo (código `quick_access`). Desligado o acesso rápido, tudo volta às regras normais. Coberto por `tests/quick-access-pin.test.ts`, com contraprova de cada trava.
- A lista de reserva é a mesma tabela que dá o setor e a ordem de cada usuário; o teste confere **nos dois sentidos** que ela acompanha os usuários criados pela demonstração. A conferência já encontrou uma divergência antiga: `vendedora` (Vera Vendedora, comissionada) estava sem setor e aparecia no fim da lista com o próprio nome — agora “Vendas — vendedora comissionada”, depois do Caixa.
- A página é sempre montada no acesso (`force-dynamic`): o estado do banco é o do momento.

**Ações de acesso** (`src/app/actions/session.ts`): login, segunda etapa e pedido de recuperação de senha passam por `guardAccess` — banco indisponível vira a mensagem com o motivo (`code: db_paused | db_quota | db_credentials | db_unreachable`) e erro inesperado vira mensagem genérica (`unexpected`), **sem exceção e sem expor o erro interno**; redefinição de senha e aceite de convite deixam de culpar o link/convite quando o motivo é o banco. Senha errada continua sendo senha errada, e as respostas do provedor de autenticação não são confundidas com o banco: limite de tentativas continua “serviço de autenticação indisponível” e 401 na redefinição continua “link inválido ou expirado” (ali só pausa e falta de resposta contam como indisponibilidade).

**Fora do escopo desta decisão** (continua como estava): quem já está dentro do sistema e perde o banco no meio do uso pode ver uma tela de erro por até 1 minuto (tempo em que a sessão fica confirmada em memória) e depois é levado ao login, onde agora vê o motivo.

**Testes**: `tests/login-screen.test.ts` — classificação dos erros; tela com banco no ar, pausado, com a cota do plano atingida, fora do ambiente de teste, falha só na lista e erro desconhecido; instalação vazia; login com banco pausado (mensagem, sem sessão), login normal, senha errada, respostas do provedor de autenticação (limite de tentativas, pausa no meio do login, link de redefinição inválido) e falha inesperada sem vazar detalhe.

**Pendências / próximos passos**: decisão do plano do Appwrite (item 1 das pendências externas); **medir e reduzir as leituras por tela** (o diagnóstico `STORE_TRACE=1` já registra cada consulta — falta contar as linhas devolvidas; candidatos: totais pré-calculados para painéis e relatórios, filtros no servidor em vez de ler a tabela inteira, memória curta para a lista do acesso rápido) — vale em qualquer plano, porque o custo cresce com as linhas lidas; confirmar nos logs o tipo exato do erro de cota quando ele ocorrer e fixá-lo na classificação; aviso ativo ao responsável quando o monitor diário encontrar o banco pausado (depende do canal de e-mail, pendência 5); página de erro amigável para as demais telas públicas (`/selecionar-unidade`, `/login/duas-etapas`, `/convite`) quando o banco cai no meio do fluxo.

## 48. Banco, login e arquivos dentro da Vercel: Postgres no lugar do Appwrite [Decisão]

> Decisão do dono em 12/11/2026, depois do bloqueio de acesso (§47): **levar tudo para a Vercel e encerrar o Appwrite**. Motivos: o Appwrite gratuito pausa o projeto a cada 7 dias sem visita ao console e cobra por linha lida (a demonstração estourou a cota do mês); o dono quer uma conta só para cuidar. A troca foi possível sem tocar nas telas nem nas regras porque todo o acesso a dados já passava pela interface `Store`.

**O que muda de lugar.**
| Parte | Antes | Agora |
|---|---|---|
| Banco de dados | Appwrite TablesDB | **Postgres** conectado ao projeto na Vercel (Storage → Create Database; o provedor oferecido é o Neon). A conexão cria `DATABASE_URL` |
| Login | Appwrite Auth | **Próprio do ERP** (`LocalAuth`): senha com hash scrypt em `users.passwordHash`, sessões na tabela `sessions` (o navegador guarda o segredo; o banco, só o hash) |
| Arquivos | Appwrite Storage | **O próprio banco** (tabela `_intercert_files`) ou, quando conectado ao projeto, **Vercel Blob privado** (`BLOB_READ_WRITE_TOKEN`, caminho `<bucket lógico>/<id>`) |

**Escolha do armazenamento** (`configuredBackend`): `DATA_BACKEND` força; sem ele, `DATABASE_URL`/`POSTGRES_URL` ⇒ `postgres` (**tem prioridade sobre o Appwrite** — conectar o banco é o que faz a virada; remover a conexão volta atrás); senão `APPWRITE_*` ⇒ `appwrite`; senão `local` (desenvolvimento) ou `memory` (Vercel sem banco: a tela “configuração pendente” pede o Postgres).

**Modelo físico** (`src/lib/db/postgres/ddl.ts`): uma tabela por coleção do esquema único, com `"id"` (chave), `"createdAt"`/`"updatedAt"` (ISO-8601 UTC em texto) e `"_seq"` (ordem de inserção — a ordenação padrão e o desempate). Texto, datas e instantes: `text COLLATE "C"` (comparação e ordem por código do caractere, iguais às da referência dos testes; datas ISO e ids ordenam certo). Inteiros, centavos e milésimos: `bigint`. Booleanos: `boolean`. Listas de texto: `jsonb`. JSON: texto serializado, como já era gravado (`coluna::jsonb` quando uma consulta precisar olhar dentro). Índices do esquema viram índices do Postgres; **índice único ignora nulo e vazio** (índice parcial), como na referência. Buscas “contém”/“começa com” sem acento e sem maiúsculas usam a função `ic_norm`, gerada da mesma regra da aplicação (`normText`).

**Criação e atualização das tabelas: automáticas.** Na primeira consulta de cada instância o sistema confere se o esquema **desta versão** já foi aplicado (uma leitura curta numa tabela de controle); se não, cria o que falta — tabela, coluna e índice — **só acrescentando**, dentro de uma transação com trava (duas instâncias subindo juntas não se atropelam; ou o esquema fica completo, ou nada muda). Acaba o passo manual de “provisionar depois de atualizar” que existia no Appwrite. `npm run db:setup` e `/api/setup/run?step=provision` fazem o mesmo sob demanda. Mudança de tipo de coluna e remoção não são feitas sozinhas (continuam sendo migração explícita).

**Mesmo comportamento, conferido.** O `PostgresStore` (`src/lib/db/postgres/store.ts`) reproduz o contrato do armazenamento em memória, que é a referência de toda a suíte: igualdade estrita por tipo, “diferente” inclui nulos, nulos primeiro na ordem crescente, lista de textos casa por elemento, paginação por posição ou cursor, obrigatórios, incremento com limites (nulo conta como zero), conflitos (`duplicate_id`, `unique`, `bounds`, `tx_conflict`). Três conferências: (1) `tests/postgres-store.test.ts` roda as mesmas operações nos dois armazenamentos e compara resultado por resultado (55 cenários); (2) **a suíte inteira roda sobre o Postgres** com `TEST_STORE=postgres` (Postgres embutido): **955 de 955, igual à memória**; (3) a paridade e a suíte inteira também passam contra um servidor PostgreSQL de verdade pelo cliente de produção (`TEST_PG_URL`; versões 16 e 18.7), inclusive numeração de documentos sob concorrência real.

**Transações** (BEGIN … COMMIT numa conexão dedicada, **READ COMMITTED**): o modelo de concorrência do ERP é o de contadores atômicos, ids determinísticos e índices únicos (§ arquitetura), que esse nível atende sem abortar transações que disputam o mesmo contador (numeração de venda). Durante o `fn` da transação, **toda** operação do Store — inclusive pelo Store de fora — usa a conexão da transação: enxerga as próprias gravações e não espera por trava que a própria transação segura (a memória de leitura não guarda nada nesse intervalo). Conflito tratado dentro da transação não a invalida: a criação usa `ON CONFLICT DO NOTHING` e a atualização de campo com índice único usa ponto de salvamento. Impasse/serialização viram `tx_conflict` (repetição por `retryOnConflict`). `PG_TX_ISOLATION` permite REPEATABLE READ ou SERIALIZABLE. Dentro da transação as operações passam **uma por vez**, cada uma até o fim; as disparadas em paralelo (`Promise.all` dentro do `fn`) entram na fila — o banco atende um comando por vez em cada conexão, e a atualização de campo único usa um ponto de salvamento que outra operação não pode atravessar. **Transação que o banco abortou não é confirmada:** um erro do banco tratado dentro do `fn` (não os conflitos previstos, que nem chegam a virar erro do banco) deixa a transação abortada, e o Postgres responderia ao COMMIT desfazendo tudo **sem erro** — quem chamou receberia “feito” com nada gravado; por isso o erro que a abortou sobe. Operação disparada sem esperar termina antes da confirmação; e quando a transação é desfeita, o que ainda esperava na fila **não é executado** — nem depois, fora dela, como se fosse uma gravação avulsa. Esses pontos apareceram ao rodar a suíte num servidor de verdade (aviso do cliente `pg` sobre comandos simultâneos na mesma conexão) e têm teste com contraprova (`tests/postgres-store.test.ts`).

**Conexões**: `pg` com até 5 conexões por instância (`PG_POOL_MAX`), ociosas fechadas em 5 s e `attachDatabasePool` na Vercel (fecha antes de a instância ser suspensa). Usar o endereço padrão criado pela Vercel (o do agrupador de conexões do provedor).

**Na mesma versão do banco de produção.** O Neon entrega PostgreSQL 18.7. A suíte roda no Postgres embutido dos testes (PGlite, PostgreSQL 18.6) e rodou também num **PostgreSQL 18.7 de verdade**, pelo cliente de produção e com conexões concorrentes reais (`TEST_STORE=postgres TEST_PG_URL=…`): **955 de 955 nos três** — memória, Postgres embutido e PostgreSQL 18.7 (13/11/2026). A concorrência de verdade mostrou uma suposição de dois testes (metas e fechamento de comissão): duas confirmações simultâneas só “recebem o mesmo registro” quando passam juntas pela conferência de duplicidade; num banco real a segunda costuma chegar depois — ela abre uma conexão nova enquanto a primeira já grava — e é **recusada como duplicada** (“já existe”, “já foi fechada”). O que importa, um único registro, vale nos dois casos; os testes passaram a conferir isso. O comportamento do produto não mudou (era o mesmo no Appwrite).

**Região: funções junto do banco.** As funções da Vercel rodam na região fixada em `vercel.json` (`"regions": ["gru1"]`, São Paulo), a mesma do banco (`sa-east-1`). O projeto vinha de Frankfurt, onde ficava o Appwrite, e a primeira medição no banco novo deu **203 ms por consulta** só de viagem; com as funções em São Paulo, **2 ms** (12/11/2026; no Appwrite eram ~70 ms). Uma tela faz dezenas de consultas em sequência — a carga da demonstração faz 13,8 mil idas ao banco —, então região diferente é a diferença entre tela instantânea e tela de vários segundos. Quem criar o banco em outra região troca a região no `vercel.json` (o plano gratuito aceita uma só). Coberto por teste (`tests/postgres-wiring.test.ts`).

**Chave de cifra própria** (`AUTH_ENCRYPTION_KEY`, `src/lib/auth/secret-box.ts`): cifra o segredo do autenticador e a sessão pendente da segunda etapa (§44). Sem a variável, a chave era derivada da chave de API do Appwrite e, sem ela, de um texto fixo de desenvolvimento — remover as variáveis do Appwrite (último passo da virada) trocaria a chave **em silêncio** por uma que está no código-fonte, e os autenticadores já cadastrados deixariam de abrir. Regra: numa publicação com banco de verdade sem `AUTH_ENCRYPTION_KEY` (nem a chave herdada do Appwrite), **gravar um segredo falha dizendo o que falta** e nada é cifrado com chave conhecida; o que estava cifrado não abre. A chave fixa vale só em desenvolvimento, testes e demonstração em memória. A variável foi criada na Vercel em 12/11/2026, antes de existir usuário no banco novo. Trocar o valor obriga os usuários a recadastrar o autenticador.

**Banco em UTF-8, conferido na criação.** A criação das tabelas recusa banco em outra codificação **antes de criar qualquer coisa** e confere que a busca sem acento do banco (`ic_norm`) dá o mesmo resultado que a da aplicação (`normText`); se não der, desfaz tudo. Motivo: fora de UTF-8 o banco trata cada byte como uma letra, e “contém”/“começa com” deixam de achar nomes com acento **sem nenhum erro** — achado ao rodar a paridade num PostgreSQL 18 local criado sem UTF-8 (2 dos 51 cenários falhavam). A rota de instalação devolve o motivo da falha em vez de um erro mudo.

**Diagnóstico da instalação** (`GET /api/setup/run?step=diagnostico`, com o `SETUP_TOKEN`; só leitura, vale antes e depois de encerrar a instalação): região das funções e do banco e se coincidem, conexão pelo agrupador do provedor, tempo da primeira consulta (abrir a conexão e acordar o banco) e mediana de ida e volta, versão, codificação e tamanho do banco, esquema aplicado, busca sem acento conferida, onde ficam os arquivos e quanto do banco é conteúdo de arquivo (`dbFiles`), de onde vem a chave de cifra, a lista de avisos (`warnings`, o que precisa de correção) e a de notas (`notes`, o que está certo mas convém saber — por exemplo, arquivos no banco por não haver Blob). Do endereço do banco saem **só** a região e o uso do agrupador — nunca usuário, senha ou nome do servidor.

**Limites dos planos gratuitos** (lidos na documentação dos provedores em 12/11/2026 — conferir de novo na contratação; **decisão do titular em 13/11/2026: começar nos planos gratuitos e contratar os pagos depois**). *Neon:* 100 horas de unidade de processamento por projeto por mês (≈ 400 horas de banco acordado no tamanho mínimo, 0,25 CU), 1 GB por projeto; o banco adormece depois de 5 minutos ocioso (no gratuito isso não se desliga) e acorda sozinho na consulta seguinte — a abertura da conexão levou 23 a 47 ms com o banco acordado. Segundo a documentação, estourada a cota de processamento o banco fica suspenso até o mês seguinte: a tela de login reconhece e explica (§47, “limite do plano”). O que mantém o banco acordado é consulta, não leitura por linha: os dois agendamentos diários somam minutos por dia, e não há consulta periódica nas telas (a única é a do Pix pendente no PDV, que para quando a cobrança expira). *Vercel Blob (Hobby), se for conectado:* 1 GB, 2.000 gravações/listagens e 10.000 leituras por mês; estourado um limite, o Blob fica **inacessível por 30 dias** — por isso ele não é exigido e, quando recusa uma gravação, o arquivo vai para o banco. A carga da demonstração de 7 dias grava 63 arquivos (0,25 MB). Em operação, cada documento fiscal grava um XML — cerca de 2.000 documentos por mês seria o teto do Blob gratuito. Operação comercial pede os planos pagos (pendências externas, itens 1 e 2).

**Login próprio em produção**: o mesmo provedor que os testes sempre usaram. Bloqueio por tentativas, segunda etapa (§44) e histórico de acesso já eram da aplicação. Sem canal de e-mail, o link de redefinição **não vai para o log em produção** (é uma credencial) — quem redefine é o administrador. **Senhas não migram do Appwrite**: os usuários da demonstração são recriados com a senha de demonstração e o administrador geral é criado de novo (`/api/setup/run?step=owner` ou a tela de primeiro acesso).

**Arquivos: só o banco é obrigatório** (decisão de 13/11/2026). Sem Blob conectado, o conteúdo dos arquivos — XML, anexos, certificados, cópias de segurança — fica no próprio banco, na tabela `_intercert_files`: a instalação funciona com um único serviço e a demonstração carrega sem nenhum outro passo. A gravação segue o caminho das operações do Store: dentro de uma transação o arquivo entra nela (desfeita, não fica para trás; confirmada, o registro em `files` nunca aponta para um conteúdo que não existe). Com um **Blob privado** conectado ao projeto, os arquivos novos vão para ele (nada sai por endereço público); se o Blob recusar a gravação — fora do ar, ou bloqueado pelo limite do plano —, o arquivo vai para o banco e a operação segue: uma venda ou uma nota não param por causa do armazenamento de arquivos. O identificador em `files.storageId` diz onde o conteúdo está (`db:<id>` = banco; sem prefixo = Blob), então os dois destinos convivem, antes e depois de conectar o Blob. As telas continuam baixando por `/api/files/[id]`, que confere empresa e permissão. **Por que o Blob deixou de ser exigido:** o titular começa nos planos gratuitos, e o Blob gratuito aceita 2.000 gravações por mês e fica **inacessível por 30 dias** se passar disso (cada documento fiscal grava um XML); além disso, criar o armazenamento era um passo manual a mais, que estava segurando a instalação. **Custo da escolha:** os arquivos ocupam o espaço do banco (1 GB no plano gratuito) e as cópias de segurança ficam no mesmo banco que copiam — baixar as que se quer guardar fora, ou conectar o Blob. Nos planos pagos conectar o Blob é o recomendado (armazenamento mais barato e fora do banco); levar os arquivos antigos do banco para o Blob fica como rotina a fazer nessa hora. Coberto por `tests/postgres-files.test.ts`, inclusive a demonstração inteira carregada só com o banco.

**Indisponibilidade** (§47): erros do Postgres entram na mesma classificação — classe 28/banco inexistente = acesso recusado; classes 08/53/57 e queda de conexão = sem resposta; mensagem de cota/suspensão do provedor = limite do plano. O aviso da tela de login fala do banco na Vercel quando é esse o armazenamento.

**Conexão com SSL explícito (18/11/2026).** O endereço do Neon traz `sslmode=require`. O cliente `pg` 8 trata `prefer`, `require` e `verify-ca` como `verify-full` (confere o certificado e o nome do servidor), mas avisa a cada processo novo — o aviso aparecia como “erro” no painel da Vercel e poderia esconder um erro de verdade — que, na próxima versão principal, esses modos passarão à semântica do libpq, mais fraca (`require` deixará de conferir o certificado). O sistema escreve `verify-full` no endereço antes de conectar (`withExplicitSslMode`, `src/lib/db/postgres/driver.ts`): a mesma conexão de hoje, sem o aviso e sem afrouxar numa atualização do cliente. Quem escolheu outro modo (`disable`, `no-verify`) ou a compatibilidade com o libpq (`uselibpqcompat=true`) fica como está; o resto do endereço não é relido nem regravado. Teste: o cliente monta a mesma configuração de SSL antes e depois, e o aviso só aparece no endereço original (`tests/postgres-ssl-mode.test.ts`).

**Medido** (PostgreSQL 16 local, build de produção): instalação do zero com as 122 tabelas e 495 índices criados no primeiro acesso; **carga completa da demonstração (7 dias de histórico, todos os módulos) em 14,8 s numa única chamada** — no Appwrite eram várias chamadas de até 150 s; login e senha errada conferidos pela rota de instalação; varredura de navegação como administrador: 287 páginas, 173 padrões de rota, todas com resposta 200 e nenhuma tela de erro. A primeira varredura mostrou, em ~2% das cargas, erro de hidratação do React (418) com a página refeita no navegador — só com banco de verdade, quando a resposta chega em partes. Causa e correção abaixo; depois dela, 300 visitas à tela mais pesada e nova varredura completa sem nenhum erro.

**Medido na Vercel** (publicação de teste da branch, Neon em São Paulo, PostgreSQL 18.7, 13/11/2026): demonstração de 7 dias carregada **em 67 s, numa chamada só** (13,8 mil idas ao banco a 2–3 ms cada); banco em 24 MB, com 63 arquivos (0,3 MB) guardados nele; tela de login com os 21 acessos da demonstração, no computador e no celular; entrada pelo acesso rápido; XML fiscal baixado por `/api/files/[id]` direto do banco; varredura como administrador — **287 páginas, 173 padrões de rota, todas com resposta 200**, sem erro de console e sem erro de montagem (hidratação); mediana de 1,1 s por página medida de fora do Brasil (inclui a distância até São Paulo).

**Moldura das telas como componente de cliente** (`src/components/shell/app-shell.tsx`). O React embutido no Next 15.5 (19.2 canary de 08/2025) tem um defeito na montagem da tela vinda do servidor: quando um elemento HTML tem um filho que chega numa linha posterior do fluxo de dados, ele reinicia o elemento, perde a posição de leitura e descarta tudo (erro 418; a página é refeita no navegador). O servidor adia elementos depois de ~3,2 KB na mesma linha, e o menu lateral passa disso — a caixa principal da moldura ficava nessa condição. Com o armazenamento em memória tudo chega junto e o defeito não aparece; com qualquer banco real (Appwrite inclusive) aparece de vez em quando. Regra adotada: **o layout do servidor não envia elementos HTML da moldura** — envia o componente `AppShell` com os dados (menu filtrado, unidades, usuário, notificações), e a página é a **primeira** propriedade (`page`), antes dos dados grandes, para não ser adiada. O HTML final é o mesmo. Pode voltar ao servidor quando o Next for atualizado para uma versão com o React corrigido (melhoria: Next 16).

**O que não entra nesta etapa.** (1) **Dados do Appwrite**: não são copiados — a instalação nova começa pela demonstração. **Decisão do titular em 13/11/2026: não há dado a preservar e o Appwrite pode ser desligado**; o roteiro de cópia não será feito. (2) **Restauração em nova base** (era “nova base Appwrite”): no Postgres fica indisponível na tela; restauração em base de teste continua, e o provedor do banco tem cópia/ramificação própria. (3) **Código do Appwrite**: permanece até a virada ser confirmada em produção (volta rápida); depois sai junto com a dependência. (4) **Ordem alfabética com acento** (“Óleo” depois de “Zíper” na ordenação pelo banco): igual à referência dos testes; ordenação linguística pt-BR fica como melhoria. (5) **Leituras por tela**: deixam de custar por linha, mas reduzi-las continua valendo pelo desempenho (§47).

**Passos da virada** (o que depende do dono está em `docs/pendencias-externas.md`, item 1): criar o Postgres na Vercel conectado ao projeto (o Blob é opcional) → publicar → conferir o esquema e carregar a demonstração → criar o administrador → testar o acesso → só então remover as variáveis `APPWRITE_*` e encerrar o projeto no Appwrite.

**Produção virada em 13/11/2026** (PR #1, autorizado pelo titular): funções em São Paulo (`gru1`), banco principal do Neon em `sa-east-1` (4 ms por consulta), arquivos no próprio banco. **Bancos separados por ambiente:** a integração do Neon dá a cada publicação de teste uma ramificação própria do banco — a produção começou vazia (a primeira consulta criou as tabelas) e a demonstração foi carregada nela pela rota de instalação em 65 s. Conferido no endereço oficial: 21 acessos rápidos na tela de login (computador e celular), entrada pelos botões, XML baixado do banco, sete senhas erradas seguidas sem travar o botão e varredura como administrador — 287 páginas, 173 padrões de rota, todas 200, sem erro de console nem de hidratação. Falta: administrador geral (e-mail do titular) e remover o Appwrite.

**Retirada do Appwrite (26/11/2026).** O titular desligou o serviço e o código dele saiu do sistema — armazenamento, login, arquivos, e-mail pelo Appwrite Messaging, provisionamento (`npm run appwrite:setup` e o painel do primeiro acesso), restauração em “nova base Appwrite” e a dependência `node-appwrite`. `DATA_BACKEND` aceita postgres, local ou memory (outro valor, como o antigo `appwrite`, é ignorado); sem ele, `DATABASE_URL`/`POSTGRES_URL` ⇒ Postgres. As variáveis `APPWRITE_*` que restam na Vercel não têm efeito — nem como chave de cifra (vale só `AUTH_ENCRYPTION_KEY`) — e continuam recusadas como credencial de integração; o titular as apaga em Settings → Environment Variables. Restos tratados: e-mail gravado com o Appwrite Messaging vale como “não configurado”; restauração registrada com destino “nova base” falha dizendo que o armazenamento antigo foi desligado; o aviso de banco indisponível perdeu o motivo “pausado” (só o Appwrite o produzia). Os limites herdados (100 escritas por transação, ids curtos) continuam, conferidos pelo modo `MEMORY_TX_MODE=deferred`.

## 49. Comércio digital: loja virtual nativa por empresa (Telas 49–64, guia v2.0) [Decisão]

> Decisões do titular em 18/11/2026: o guia de **64 telas (v2.0)** é a referência oficial; **cada empresa cliente tem a própria loja, com domínio próprio**; **Gateway Intercert e Banco Intercert entram depois** — o ambiente fica pronto para recebê-los; **loja própria primeiro** (marketplaces depois); entrega por **retirada, entrega própria, entrega de terceiros e transportadora**. Especificação completa e lacunas: `docs/referencia/telas/comercio-digital.md`.

**Uma operação, não um sistema paralelo.** A loja não tem cadastro próprio de produto, preço ou estoque: lê `products`/`skus`/`prices`/`stock_balances` do ERP e guarda só o complemento comercial (`store_products`). O pedido on-line (`online_orders`) reserva estoque no depósito padrão da filial que atende, gera o recebível no financeiro quando o pagamento é aprovado, origina a NF-e e baixa o estoque na saída — a mesma referência atravessa pagamento, nota, expedição e recebível (guia, p. 123). O PDV (`finalizeSale`) não é reaproveitado: exige terminal e caixa aberto, que não existem na venda pela internet.

**Estados separados** (guia, p. 123): criar o pedido ≠ pagamento aprovado ≠ nota autorizada ≠ saída ≠ entrega ≠ crédito no banco ≠ conciliação. A expedição exige pagamento aprovado **e** NF-e autorizada (Tela 54). A NF-e é modelo 55 com presença 2 (operação pela internet), com efeitos de estoque e financeiro travados — o pedido já cuida deles (sem duplicidade).

**Idempotência por chave externa** (Tela 60): cada evento de pagamento, fiscal, estoque, entrega, crédito ou domínio vira um registro do monitor com chave única; a repetição só incrementa as tentativas. Saída de estoque usa marcador único (`applyOnce`); recebível e transação do gateway têm id determinístico; o carrinho vira no máximo um pedido (marcador na mesma transação); reenvio do checkout com a mesma chave devolve o mesmo pedido; evento antigo não faz o pedido retroceder; aprovação depois do cancelamento vira estorno pendente.

**Serviços externos por conectores, com simulação no lugar.** Gateway (`store_gateway`), Banco (`store_bank`), logística (`store_logistics`) e domínios (`store_domains`) entraram na Central de integrações, sempre por empresa. Cada frente tem uma interface única em `src/domain/ecommerce/providers.ts`; até a ligação, a simulação responde com a mesma forma de dados (Pix com código sem valor, cartão de teste sem número, boleto sem validade, crédito no prazo do meio, frete por tabela de referência). Os avisos do Gateway Intercert já são recebidos e conferidos (HMAC-SHA256 do carimbo de tempo + corpo, janela de 5 minutos) em `POST /api/loja/gateway/intercert/<loja>`; o contrato do aviso está documentado no código e será ajustado à documentação oficial na integração. Credenciais só por nome de variável (`GATEWAY_INTERCERT_*`, `BANCO_INTERCERT_*`, `FRETES_*`, `ENTREGAS_*`, `DOMINIOS_*`); variáveis da hospedagem (`VERCEL*`) e do sistema continuam recusadas.

**Cartão sem dado no servidor.** Na integração, o componente do gateway gera um token no navegador e só o token chega ao ERP; na simulação, o checkout não pede número de cartão (“Cartão de teste”). O monitor salva o payload saneado (sem token, segredo, senha, cartão).

**Domínio próprio.** O middleware reescreve para a vitrine qualquer host que não seja do ERP (localhost, `*.vercel.app`, `APP_URL`, hosts da publicação e `APP_HOSTS`); a vitrine só abre a loja cujo domínio foi **verificado**: apontamento (CNAME ou A) **e** registro TXT `_intercert.<domínio>` com o código da loja. O TXT impede que uma empresa “reserve” o domínio de outra dentro da plataforma: enquanto não verificado, o mesmo domínio pode estar cadastrado em mais de uma loja e só a que comprovar ativa. Host desconhecido mostra “endereço não ligado a uma loja”. **Risco aceito:** se o ERP ganhar domínio próprio, ele precisa entrar em `APP_HOSTS` (senão aquele host vira vitrine); o endereço `*.vercel.app` continua funcionando como ERP. Com a integração da hospedagem, o domínio é cadastrado no projeto pela API (certificado HTTPS pela hospedagem).

**Proteção do estoque.** O estoque fica reservado do checkout até a saída. Pedido não pago vence (Pix no prazo da loja, boleto um dia após o vencimento) e libera a reserva — pela rotina diária e, de forma oportunista, a cada checkout e na gestão (o plano gratuito da Vercel só agenda 1×/dia). Com gateway real há 30 minutos de folga para aviso atrasado. Limite de pedidos não pagos simultâneos: 3 por acesso (IP) e 2 por e-mail na mesma loja.

**Obrigações legais tratadas** (não estavam no guia): identificação do fornecedor no rodapé (razão social, CNPJ, endereço, contato — Decreto 7.962/2013), termos, privacidade e trocas obrigatórios para publicar, com textos iniciais preenchidos com os dados da empresa (revisão jurídica é do lojista); arrependimento em 7 dias do recebimento (CDC art. 49) pela página do pedido, com devolução ao estoque e estorno; consentimento para mensagens separado do aceite dos termos (LGPD) — a recuperação de carrinho só lista contato de quem consentiu e a mensagem fica em rascunho; cliente localizado pelo CPF/CNPJ, e cadastro existente nunca é alterado pela vitrine.

**Permissões.** Seis operações especiais no módulo Vendas (`ecommerce.manage`, `.catalog`, `.orders`, `.cancel`, `.marketing`, `.finance`) entram nos perfis padrão e nos perfis já existentes (sincronização de perfis). Recurso `feature.comercioDigital`, ligado por padrão no varejo; desligado, a vitrine da empresa sai do ar junto.

**Demonstração.** “Loja Modelo” publicada (modelo Essencial, Azul Intercert), 11 produtos (o Cinto com “Peso pendente”, como no guia), cupom BEMVINDO10, conta preparada no Mercado Livre, carrinhos parados e 7 pedidos pelo checkout real (IC-1041 a IC-1047) em todas as etapas, inclusive um crédito do gateway conciliado.

**Prévia fiel (18/11/2026).** A miniatura da loja na Central, no editor e na galeria de modelos mostra os produtos, preços, categorias e a ordem da vitrine — a mesma consulta da loja pública (`storePreviewData`) —, e no modelo Campanha o produto da oferta escolhido. Só a loja sem produto vendável vê exemplos, rotulados “Produtos de exemplo” (antes, a miniatura mostrava sempre produtos ilustrativos, que não existiam no catálogo). As fotos vêm pela rota de imagens da vitrine, que só entrega a identidade da loja e fotos de produtos do catálogo dela; foto que não abre volta para a ilustração da categoria, sem o ícone de imagem quebrada do navegador. A ilustração por categoria é a mesma na vitrine e no ERP (`src/components/storefront/product-icon.ts`).

## 50. Multiempresa: várias empresas contratantes isoladas, provisionadas e acompanhadas pelo Interos [Decisão]

Pedido do titular em 25/11/2026. Documentação: `docs/multiempresa/arquitetura.md`, `administracao.md`, `migracao.md`,
`homologacao.md` e `docs/interos/contrato-interos-erp-v1.md`.

**Isolamento no servidor, num ponto único.** Toda leitura e gravação passa por um Store restrito à empresa do
contexto, que o servidor determina pela sessão e pela unidade, nunca por parâmetro do navegador. As gravações levam a
condição de dono dentro do próprio SQL. As portas entre empresas são explícitas (`unscoped`) e conferem a autorização
antes. Padrão `estrito`. `observar` e `legado` existem para a ativação gradual e para o rollback.

**Empresa nova nasce pelo Interos ou pela plataforma.** O administrador de uma empresa cliente não cria outras
empresas: no produto multiempresa, cada empresa é um contrato. A conta do Interos identifica a empresa contratante, e
uma conta corresponde a uma empresa, garantido por índice único.

**Empresa que já usa o ERP só é vinculada com consentimento.** O administrador dela gera um código de uso único que
vale 72 h; o ERP guarda só o hash. O Interos informa ID ERP, CNPJ e código. Qualquer divergência tem a mesma resposta,
para não permitir descobrir empresas por tentativa.

**Senha nunca passa pelo Interos.** O administrador inicial recebe um convite de uso único com validade (padrão 7
dias) e define a própria senha. O link é devolvido uma única vez, na primeira resposta, e nunca é gravado. Na
repetição idempotente, ele volta redigido.

**Suspensão pelo contrato, em dois modos.**
- `bloqueio`: ninguém entra, as sessões são encerradas, tarefas e rotinas ficam retidas e a loja sai do ar.
- `somente_leitura`: a equipe entra, consulta e exporta, sem gravar.

Nada é apagado, e a reativação devolve a situação anterior.

**Torre de Controle sem fórmulas próprias.** Cada indicador sai da mesma função da tela do ERP, para que o número do
Interos seja o número que o cliente vê. Sem dados pessoais de clientes: pessoas aparecem só por id. Credenciais da
Torre são separadas das de provisionamento.

**Plataforma.** As operações da rede inteira e da equipe de certificação só têm efeito na empresa marcada como
plataforma. Fora dela, não podem ser concedidas e são mascaradas.

**Administração pelo cliente, sempre dentro do próprio escopo.**
- Quem administra usuários só concede o acesso que tem.
- Só assume a conta (senha, recuperação, e-mail/login, duas etapas) de quem não tem acesso maior que o dele.
- Não deixa a empresa sem administrador.
- Vê o impacto antes de salvar um perfil compartilhado.

**Credenciais de demonstração só no ambiente de teste** (`ERP_AMBIENTE`). A publicação atual continua em `teste`
porque o titular decidiu manter o acesso rápido na tela de login até ordem em contrário (§47). Uma produção com
empresas contratantes reais deve rodar em `producao`, e essa troca depende do titular.

## 51. Habilitação de módulos por empresa contratante e integração com o Interos [Decisão]

- **Três camadas independentes.** A habilitação (contrato, `company_modules`; o ERP é a fonte oficial e o Interos altera), a configuração (`feature.<chave>` e pré-requisitos) e a permissão de perfil. O isolamento continua o mesmo. A interface só mostra um recurso quando habilitação e configuração valem; as regras de domínio seguem só a configuração.
- **Catálogo único** em `src/lib/modules/catalog.ts` (versão 1.0.0, chaves estáveis). O JSON `docs/modulos/catalogo-modulos-erp-v1.json` é gerado dele, e o teste confere que está em dia.
- **Toda server action declara o módulo** (`runAction({ entitlement, action })`). Toda tela, rota, exportação, rotina, tarefa, recurso e permissão tem dono no catálogo. Os testes recusam o que não tiver.
- **Migração aditiva.** Toda empresa existente recebe uma linha de base em modo `legacy` (comportamento anterior). O controle só passa a valer por decisão explícita, em dois passos: `shadow` e depois `enforced`. Passar a `enforced` exige revisar as divergências da linha de base. Empresa nova nasce `enforced` com os módulos selecionados.
- **Desligamento.** Pode ser `immediate`, `drain` (conclui pendências e desliga sozinho, sem interromper obrigações mesmo depois do prazo) ou `scheduled` (lotes). Nada é apagado, e reativar reaproveita a configuração. Tarefas da fila, avisos do gateway e rotinas que encerram obrigações nunca são bloqueados.
- **Revogação.** Na hora, na instância que aplicou; em até 15 segundos nas demais (memória curta por empresa).
- **Restauração de backup** não altera a habilitação.
- Detalhes em `docs/modulos/README.md`. O contrato da integração está em `docs/modulos/contrato-interos-erp-v1.md`.

## 52. Licenciamento comercial pelo Interos (contrato v2) [Decisão do titular, 26/11/2026]

- O Interos envia o **retrato completo e versionado** da licença: `PUT /api/interos/v2/companies/{id}/license`, assinado com HMAC e protegido por `X-Interos-Event-Id`.
- **Versão menor ou igual à aplicada:** é ignorada (`stale`). **Mesma versão repetida:** devolve `duplicate`.
- **Datas resolvidas localmente pela rotina `licenses.maintenance`:** fim de teste, ativação e suspensão programadas, vigência.
- **Carências:** 7 dias depois do vencimento da vigência (depois, somente leitura) e 7 dias depois do fim do teste (depois, suspenso).
- **Homologação:** unidade dependente de integração externa ou em desenvolvimento não é ativada para empresa nova (`not_homologated`). Quem já tinha mantém o acesso (`preserved_access`).
  - Consequência: a Loja virtual depende de NF-e e também aguarda a homologação para vendas novas.
- **Limites contratados:** usuários, dispositivos e filiais barram só novos cadastros. Documentos fiscais nunca bloqueiam: só geram o evento `limit.reached`.
- **Exibição do não contratado:** oculto para os clientes atuais e "oportunidade" (Solicitar contratação) para empresas novas. O Interos pode fixar `display` (padrão da empresa).
  - **Por unidade (fase A, 27/11/2026):** `displays` escolhe a exibição de cada unidade e vence o padrão só para ela. Fica fora de `items` para servir também a unidade nunca contratada, sem criar item `inactive`, que encerraria direito preservado. Tela que mais de uma unidade libera segue a mais visível entre elas. "Solicitar contratação" só vale para unidade em `upsell`. [Decisão]
  - Função dentro da unidade ainda não tem exibição própria (fase B): vale a da unidade, com aviso `display_not_supported`. [Decisão]
- **Reconciliação:** o ERP consulta o Interos todo dia (`INTEROS_LICENSE_URL`) e o Interos reenvia quando diverge.
- **Retrato envelhecido:** sem retrato novo há mais de 3 dias, gera o evento `sync.stale`, e a última licença válida continua valendo.
- **Migração sem bloqueio:** sem retrato, a empresa segue o runtime atual. O controle só passa a bloquear quando o retrato traz `controlMode: "enforced"`.
- **Cargo, departamento e função** são atributos do usuário. A regra `access.attributeRoles` aplica o perfil quando nenhum é escolhido; o perfil continua sendo o único contêiner de permissões.

## 53. Integração Interos unificada: uma versão, um esquema de credencial, um vocabulário [Decisão, 26/11/2026]

Resposta às pendências do Interos (`docs/interos/pendencias-integracao.md`).

- **Uma versão.** Provisionamento, Torre, módulos (v1) e licenças (v2) no mesmo ERP e endereço (`/api/interos`).
- **Um esquema de credencial** (`docs/interos/credenciais.md`):
  - registro único `INTEROS_CREDENCIAIS`, só hashes, e token `Bearer <id>.<segredo>` nas três APIs;
  - famílias de escopo separadas: uma credencial que misture famílias é recusada inteira;
  - `empresas` restringe a credencial a uma lista de empresas em todas as APIs (homologação: a de licenças, com o
    piloto). Sem lista, cada API só alcança as empresas ligadas ao Interos. [Decisão, 27/11/2026: vale também para a API
    de licenças e módulos, que antes alcançava todas; a não vinculada responde `404 company_not_found`.]
  - `assinatura` (HMAC) obrigatória para gravar licença;
  - rotação com o novo e o antigo valendo juntos.
- **Contrato da empresa no isolamento.** Os registros de módulos e licença (`company_modules`, `module_changes`,
  `module_baselines`, `company_licenses`, `license_history`) são **só leitura** para a empresa (`CONTRACT_READONLY`):
  só a plataforma grava. `module_operations` e `interos_events` são da plataforma.
- **Vocabulário único.** As unidades v2 são a referência. O módulo amplo do provisionamento e a chave v1 são
  traduções, publicadas no catálogo. Empresa criada pelo provisionamento nasce com a habilitação traduzida (só
  vendáveis). Com licença aplicada, o contrato amplo é derivado dela e `PUT /modulos` responde `409 licenca_governa`.
- **Transições na hora.** Teste, carência, agendamento, vigência e operações agendadas valem na primeira requisição
  depois do instante, inclusive nas listas do Interos. O Interos não consulta as empresas de tempos em tempos (12/12):
  sem acesso, vale a rotina diária, que é a rede de segurança e só roda na produção (rotina de hora em hora depende do
  plano da Vercel; a aplicação no acesso não depende).
- **Teto da empresa sobre tudo.** Suspensa, somente leitura ou vigência vencida desligam também as unidades
  preservadas, que voltam na reativação.
- **Obrigação declarada.** As devoluções no prazo do CDC (90 dias) seguram o desligamento: função opcional em conclusão
  continua mesmo com o pai desligado.
- **LGPD.** O Interos recebe quem pediu uma contratação como identificador pseudônimo e perfil, nunca o nome.
- **Catálogo v2 validado** pelo titular em 11/12/2026 e publicado como `2.0.0` (ver §55).

## 54. Remoção da demonstração do banco de produção [Decisão do titular, 01/12/2026]

> Origem: na entrada em produção o titular mandou tirar a marcação de teste, desligar o acesso rápido e apagar os dados fictícios. `ERP_AMBIENTE=producao` já recusava as credenciais de demonstração; os dados continuavam no banco.

- **Etapa** `GET /api/setup/run?step=remover-demonstracao` (`src/domain/seed/removal.ts`):
  - `modo=simular` (padrão) só lê e devolve o plano: empresas de demonstração e reais, usuários, registros por tabela, arquivos, numeradores, bloqueios e avisos;
  - `modo=aplicar` apaga. Só roda com `ERP_AMBIENTE=producao` (na homologação a demonstração é a base de testes) e vale também depois de `finish`.
- **Credencial:** `SETUP_TOKEN`, ou o token próprio e temporário `REMOCAO_DEMO_TOKEN`, que só abre esta etapa. O prefixo `REMOCAO_` é reservado: nenhuma tela de integração o aceita como credencial. Envie no cabeçalho `x-setup-token` (o endereço vai para os logs). Depois do uso, apague a variável e publique de novo.
- **O que sai:**
  - todo registro das empresas `isDemo` (qualquer tabela com `companyId`), com o conteúdo dos arquivos;
  - a rede de certificação inteira (escopo `platform`), quando nenhum nó é de empresa real e nenhuma empresa real é a plataforma. As configurações da rede e da certificação voltam ao padrão;
  - registros marcados `isDemo` fora de empresa real;
  - os numeradores das empresas, filiais e registros apagados;
  - os rastros da plataforma sobre elas: solicitações do Interos, vínculos, revisões e observações da migração;
  - os usuários da demonstração, com sessões, logins pendentes e preferências. Contam como demonstração:
    - os marcados `isDemo`;
    - os com e-mail `@demo.intercert.local`;
    - os criados por um usuário da demonstração. Na falta de quem criou, vale quem convidou, porque o convite reenviado troca `invitedBy`. Exemplo: logins criados por visitantes do acesso rápido no período de teste, que não têm a marca mas teriam senha válida.

    Nunca o administrador geral. Cada usuário é relido antes de sair: quem virou administrador ou ganhou empresa real durante a execução fica, e a remoção não termina.
  - por último, as próprias empresas.
- **O que fica:**
  - empresas reais;
  - usuários reais, que perdem só as referências às empresas, filiais e perfis apagados. Exceção: a lista antiga de filiais (`branchIds`, vazia = todas) que só tinha filiais da demonstração não é esvaziada, senão abriria todas as filiais da empresa real. A pessoa continua sem filial liberada até o administrador definir;
  - o histórico de login de pessoas reais, que fica sem empresa (o login é registrado na primeira empresa da lista da pessoa);
  - chamados da tela de login (`companyId = "public"`);
  - conteúdo global e o marco da instalação;
  - o registro diário de funcionamento (`keepalive`);
  - numeradores globais da rede sem o escopo `platform` na chave (ex.: `network:node`, `cert_closing`), que seguem de onde pararam. Os com o escopo na chave (ex.: `cert_voucher_package:platform`) saem com a rede;
  - o histórico das migrações.
- **Falha fechada (nada é apagado) quando:**
  - um registro de empresa real aponta para a demonstração, ou o contrário (campos `…CompanyId` e `company_relations`);
  - há registro `isDemo` dentro de empresa real;
  - uma empresa marcada como demonstração tem sinal de empresa real: ligada ao Interos, implantada por ele ou com licença aplicada;
  - um usuário da demonstração está ligado a empresa real. Exemplo: login criado na demonstração e depois vinculado pelo Interos como administrador de empresa real; a senha pode ter sido definida por um visitante;
  - não sobraria administrador real ativo com senha.
- **Retomável e repetível:**
  - a aplicação para num ponto seguro antes do limite da função e devolve `done: false`; repita até `done: true`;
  - as empresas saem por último, só depois de conferir que nenhuma tabela ainda tem registro delas;
  - arquivo cujo conteúdo não sai do armazenamento (ex.: Blob desconectado) mantém o registro, e a remoção não termina até isso ser resolvido;
  - erro no meio: os numeradores do que já saiu saem, e a execução fica registrada como `falhou`;
  - repetir depois de concluída não apaga nada.
- **Registro:** cada execução fica em `migration_runs`, tipo `remocao-demonstracao`, com o relatório. Uma linha de resumo, sem nomes, vai para os logs da função. Na simulação, os numeradores contados são os das empresas, filiais e do escopo da rede; a aplicação também tira os de caixas, terminais e demais registros apagados.
- **Consequências:**
  - a empresa da plataforma da demonstração sai junto. Até a Intercert real ser cadastrada e marcada como plataforma, a rede de certificação e a equipe de certificação ficam sem efeito;
  - sem nenhuma empresa, o login com senha correta não abre sessão e explica na tela. Ao administrador: as empresas chegam pelo Interos. Aos demais: procurar o administrador. Essa recusa não conta para o bloqueio por tentativas.

## 55. Catálogo de módulos v2 validado: versão 2.0.0 [Decisão do titular, 11/12/2026]

> Origem: pendência 5 do Interos. O titular conferiu as 67 unidades comerciais da proposta numa página de validação, com a decisão registrada unidade por unidade.

- **Resultado:** 67 de 67 unidades aprovadas como estavam, sem ajustes. O catálogo sai como `2.0.0`, sem "proposta".
- **Pontos confirmados** (a página os destacou para decisão):
  - 02.09 (substituição tributária), 02.14 (IBS e CBS), 12.01 (loja virtual) e, por tabela, 12.09 (cupons promocionais) continuam dependendo da emissão de NF-e ou NFC-e. Até a emissão ser homologada, só empresas que já emitem as contratam;
  - 18.22 (fechamento consolidado) e 46.01 (balanças etiquetadoras) seguem vendáveis pelo que existe, pela regra de 26/11/2026 (parcial é vendável). No catálogo ficam com `availability: indisponivel` enquanto forem parciais;
  - 04.01, 04.02 e 04.03 (emissão de NF-e, NFC-e e NFS-e), 35.18 (hub multicanal) e 36.17 (conciliação do Banco Intercert) ficam fora da venda até a homologação. Quem já usa mantém o acesso;
  - as quatro regras "basta uma": 02.09, 02.14, 06.12 e 22.21.
- **A versão fixa o conteúdo comercial.** [Decisão] Nome, vendável, pacote do módulo, classe, tipos de empresa e dependências de cada unidade ficam fixos na versão publicada. Mudou algum deles, a versão sobe, porque o Interos usa a versão como ETag do catálogo. Vale também quando a mudança vem da auditoria, como a NF-e homologada passando a vendável. O teste "versão publicada" (`tests/modules-catalog-v2.test.ts`) barra conteúdo novo com versão antiga.

## 56. Modo piloto para o teste real [Decisão do titular, 16/12/2026]

- Problema: unidade não vendável não é ligada para nenhuma empresa (decisão anterior do titular), e o teste real que a
  torna vendável precisa dela ligada numa empresa — inclusive a NF-e (04.01), base de MDF-e, CT-e e CIOT.
- Decisão: **modo piloto no ERP**, sem mexer no Interos e sem marcar nada como vendável. Só o administrador da
  plataforma liga, empresa por empresa, com motivo; só unidades ainda não vendáveis; só homologação (recusa com fiscal
  em produção e recusa ir para produção durante o piloto); tudo auditado. A licença do Interos não desliga a unidade
  piloto; encerrar o piloto desliga o que continua em teste e encerra o direito que ele criou.
- Alternativa recusada: marcar a NF-e como vendável antes do teste real (quebraria a regra do titular).

## 57. IPI na emissão da NF-e [Regra assumida, 17/12/2026 — validar com a contabilidade]

O CST, a alíquota e o enquadramento legal (cEnq) do IPI do grupo tributário passam a ir para a NF-e (antes eram
cadastrados mas não usados — item 02.07 do catálogo). Código: `src/domain/fiscal/ipi.ts`.

- Só **NF-e** (modelo 55) de empresa do **regime normal**, em operações de saída (venda, transferência, outras) e só
  quando o grupo tem CST do IPI. NFC-e não leva IPI; o Simples Nacional recolhe o IPI no DAS, sem destaque.
  Devoluções e entradas ficam como antes (o IPI devolvido usa outro grupo da NF-e — fora deste ajuste).
- CST tributados (00, 49, 50, 99): base = valor do item (produtos − desconto + frete + seguro + outras despesas);
  IPI = base × alíquota. Demais CST (01–05, 51–55): grupo IPINT, sem valores. cEnq vazio = 999.
- O IPI **soma no total da nota** (vNF); entra na base do ICMS próprio quando o destinatário é consumidor final ou não
  contribuinte (CF art. 155 §2º XI) e na base da ST (com a tributação completa ligada). PIS/COFINS não mudam.
- Os pagamentos da nota precisam incluir o IPI; quando não incluem, a pendência explica que o total tem o IPI destacado.
- SPED Fiscal: o IPI do item e do documento passam a ser levados (antes, zero).
- Ajustes da revisão (17/12): nota de entrada ou natureza de operação de entrada nunca leva IPI; CST conferido pelo tipo
  da nota (saída 50–55/99, entrada 00–05/49); Sintegra (50/51/54/75) e a redução de base do SPED consideram o IPI;
  DANFE e detalhe da nota mostram o IPI. NF-e gerada de venda do PDV, pedido on-line ou pedido de venda traz os
  pagamentos da origem (sem IPI): a pendência explica, e “Usar o total da nota” ajusta. Ainda não há apuração do IPI
  (registros E500–E530 do SPED) — necessária para indústria; fica para uma próxima entrega.

## 58. Fechamento consolidado do caixa [Regra assumida, 17/12/2026]

- Gravar (registrar e revogar) exige filial ativa; o contexto "todas as filiais" é só consulta. Trava `lockKey` evita registro duplo.
- O consolidado só lê o que cada fechamento de caixa gravou (previsto, informado, diferença vinculante e totais do
  histórico "closed"); nunca recalcula a diferença. Caixas abertos ficam fora das somas (o previsto deles muda e pode
  estar oculto pela conferência cega).
- Período pelo dia de abertura do caixa (fuso da loja), como a lista de caixas. Registro só por filial, só com todos os
  caixas do período fechados, só para dias que já chegaram, e sem sobrepor outro registro ativo da mesma filial.
- Caixa reaberto depois do registro marca o registro como desatualizado (não bloqueia a reabertura, para não mudar
  o fluxo existente); o gerente revoga com motivo e registra de novo.

## 59. Análises de estoque [Regra assumida, 17/12/2026]

- Giro: custo das vendas = saídas por venda − cancelamentos − devoluções de cliente (custo gravado no movimento);
  estoque médio = média do saldo no tempo dos depósitos de venda/almoxarifado da filial, a custo médio atual.
  Faixas (ao ano): parado (sem venda), lento (< 2×), normal, rápido (≥ 12×).
- Contagem cíclica: classe ABC da reposição (sem receita = C); "última contagem" = inventário concluído que contou o
  item naquele depósito; nunca contado = vencido.
- Endereço: até 4 partes de 1 a 4 letras/números; número de 1 dígito ganha zero à esquerda (A-3 → A-03).
- Rastreio de lote: compara o lote sem diferenciar maiúsculas; a consulta é auditada.
- Quarentena: depósito de tipo `blocked`; saldo físico existe, mas fica fora do disponível (como avarias).
- FIFO: a ordem de chegada de cada lote é a do primeiro movimento de entrada dele naquele saldo; lotes sem entrada
  conhecida vão para o fim, em FEFO. O padrão da empresa continua FEFO.

## 60. Financeiro — recorrentes, empréstimos, orçamento, tesouraria e rateio [Regra assumida, 17/12/2026]

- Recorrente: vencimento no dia escolhido (1 a 28, existe em todo mês); competência = 1º dia do mês; conta a pagar
  gerada entra como "pendente de autorização", como qualquer outra. Modelo é da filial em que foi criado.
- Empréstimo: juros do mês = saldo devedor × taxa (arredondado no centavo); Price com parcela constante e a última
  parcela acerta o saldo; SAC com amortização igual. Cada parcela vira dois títulos a pagar (amortização e juros) com
  competência no vencimento; o principal usa categoria do grupo Investimentos (fora do resultado).
- Orçamento: valor sem sinal; despesa acima de 110% = fora do orçado (100–110% atenção); receita abaixo de 90% = fora.
- Rateio: 2 a 20 centros de custo, somando 100%; sem rateio vale o centro de custo do título. O resultado por centro de
  custo usa a mesma base e os mesmos grupos do DRE (compras de mercadoria, investimentos e adiantamentos ficam fora).
- Tesouraria: posição = saldo atual das contas + a receber − a pagar em aberto por faixa; vencidos aparecem à parte.

## 61. Correções da Etapa 4 — empresas reais [Decisão do titular, 17/12/2026]

- **Modo de teste `MEMORY_TX_MODE=deferred`**: vale só para o armazenamento global do ERP (o de `getStore`/`setStore`,
  onde rodam as regras de negócio). Um `MemoryStore` avulso — como a referência com que o PostgresStore é comparado em
  `tests/postgres-store.test.ts` — segue sempre a semântica do Postgres (banco de produção). Antes, a referência também
  virava a simulação do Appwrite (desligado em 26/11), que por construção difere do Postgres em três pontos: conflito
  tratado dentro da transação, leitura das próprias gravações e numeração concorrente dentro de transação.
- **Permissões novas para perfis já gravados — por equivalência** (`ACTIONS_BY_EQUIVALENCE` em `role-sync.ts`): cada
  uma vai só para o perfil que já tinha a equivalente, de sistema ou criado pela empresa, nunca para todos:
  fechamento consolidado do caixa ← reabrir caixa; análises de estoque e endereço ← ajustar estoque; recorrentes,
  empréstimos, orçamento, tesouraria e rateio ← autorizar contas a pagar. Avaliada uma vez por perfil
  (`roles.equivalenceApplied`): retirada depois não volta; perfil criado de agora em diante nasce com a regra avaliada
  (vale o que o administrador marcar). Cada acréscimo é auditado (`role.equivalence_grant`). O modelo padrão deixa de
  acrescentar essas operações por fora da regra.
- **Empréstimo = financiamento**: grupo novo "Financiamento" no plano de categorias, fora do resultado (linha
  "Financiamentos" no DRE). Valor recebido e amortização ficam nele; juros são despesa financeira (sem categoria
  escolhida, vão para Despesas financeiras). Sem categoria do principal, o sistema usa "Empréstimos e financiamentos"
  (grupo Financiamento), criada na primeira vez (só acrescenta; auditada). Empréstimo lançado antes, com categoria de
  Investimentos, continua válido e aparece como financiamento (origem "loan"), sem alterar dado gravado.
- **Fluxo de caixa por atividade**: cartão novo "Por atividade" — operacional, investimento (grupo Investimentos) e
  financiamento (grupo Financiamento e principal de empréstimo); juros no operacional; transferências fora.
- **Tesouraria**: posição de hoje = saldo das contas − vencidos a pagar (é dinheiro que vai sair); a projeção parte
  dela. Vencidos a receber ficam fora da posição e aparecem à parte.

## 62. Catálogo público (11.01) e Loja virtual [Decisão do titular, 17/12/2026]

- A Loja virtual (12.01) inclui o Catálogo público (11.01). No catálogo v2 a 12.01 exige a 11.01; no ERP a chave
  `ecommerce.loja` implica `ecommerce.catalogo` (campo `impliedBy`): o Catálogo vale como ligado no mesmo nível da Loja,
  sem registro próprio. Assim nenhuma empresa que já tem a Loja perde a vitrine nem precisa de ação.
- Modo da vitrine: Loja ligada → loja com carrinho (como sempre); sem a Loja ligada e com o Catálogo ligado → só
  catálogo; Loja em conclusão ou consulta sem o Catálogo → em pausa (como antes); nenhum dos dois → fora do ar.
- No modo catálogo o pedido é feito pelo WhatsApp da loja (obrigatório para publicar); não há carrinho, checkout,
  pagamento, frete nem NF-e. Pedidos antigos da Loja continuam acompanháveis pelo link do pedido.
- Item "fora de unidade" (sem-unidade.tsv) continua no catálogo com as chaves v1 de origem, mas sem "incluído em":
  não é licenciado por nenhuma unidade.

## 63. Embalagem, unidade da nota, ficha complementar e mapa de endereços [Regra assumida, 17/12/2026]

- Embalagem = conversão "1 <embalagem> = N <unidade do produto>" com código de barras (N > 1). O código vale só para
  produto sem variação (aponta para um único item) e não pode repetir código de item, código adicional, GTIN ou outra
  embalagem da empresa. Na leitura, vem depois do código do item, do SKU, dos códigos adicionais e do GTIN, e antes da
  etiqueta de balança.
- 09.07 (venda fracionada) é alias do 46.08: a venda acontece sempre na unidade do produto; a caixa é só uma forma de
  ler N unidades. A validação de casas decimais por unidade não foi ligada, para não mudar vendas atuais.
- Entrada pela nota: a conversão automática é opcional por conversão ("usar na entrada de nota"); o vínculo do
  fornecedor com fator próprio (diferente de 1) continua mandando, como antes. Unidades comparadas sem diferença de
  maiúsculas e com UN = UND = UNID = UNIDADE.
- Conferência fiscal: diferença de origem só é apontada quando o produto tem origem cadastrada (na revenda de
  importado a origem pode mudar legitimamente). Copiar da nota altera só NCM e CEST.
- Ciclo de vida vazio = como antes. Dimensões em milímetros no produto; no frete, arredondadas para cima em cm.

## 64. Grade, balcão, políticas comerciais, envio da nota e impressora pelo conector [Regra assumida, 17/12/2026]

- Todos os recursos do grupo 2 começam desligados; a impressora pelo conector é opção por terminal, também desligada.
- Grade: a primeira característica cadastrada vira linha; as demais, juntas, viram coluna. Cadastro ambíguo (duas
  variações na mesma célula) não monta grade: o PDV segue com a escolha item a item.
- Balcão: a pré-venda usa o preço da tabela padrão da filial no momento do registro; o caixa confere e recebe como
  qualquer venda em espera (preço e desconto são recalculados na finalização, como hoje).
- Política comercial: um cliente tem no máximo uma política. Política inativa não vale. O limite de desconto da
  política se soma ao do perfil (vale o mais restritivo); a permissão "desconto acima do limite" ou a autorização do
  gerente liberam só o desconto.
- Link da nota: 30 dias, token aleatório de 128 bits, só a nota autorizada. Cada envio cria um link novo (o anterior
  continua até vencer ou ser revogado). Abrir o link não exige login e não mostra nada além do documento auxiliar e do
  XML daquela nota.
- Monitoramento: "atenção" quando há venda sem internet pendente, conector nunca testado ou sem teste há 30 dias, ou
  caixa aberto há mais de 24 horas; "problema" quando o último teste do conector falhou. Aparelho de consulta de
  preços "em uso" com contato nos últimos 10 minutos.
- Conector: a chamada `POST /print` sai do navegador do caixa (o servidor nunca acessa a URL do conector); o conector
  precisa aceitar a chamada do endereço do ERP (CORS).
- Permissões novas `pdv.counter` e `sales.policies`: perfis criados depois as recebem do modelo; perfis já gravados não
  as recebem sozinhos (`ACTIONS_NOT_SYNCED` em `src/lib/auth/role-sync.ts`) — o administrador marca na tela de perfis.

## 65. Limpeza do Financeiro parte 1 e permissões de plataforma fora do catálogo servido [Regra assumida, 18/12/2026]

- A limpeza só considera a janela 14h33–17h49 UTC de 17/12/2026 (11h33–14h48 em Brasília, com folga de 1 minuto no
  fim) e só auditorias `role.template_sync`. "Editado por uma pessoa" = qualquer auditoria `role.*` de usuário que
  não seja o sistema depois da primeira sincronização da janela: esse perfil fica como está.
- Uso das funções = auditorias de recorrência, empréstimo, orçamento e rateio de títulos desde 11h33; a tesouraria é
  só consulta e não gera auditoria, por isso não entra na contagem.
- A lista `permissions` do catálogo servido não traz as permissões de plataforma (`PLATFORM_ACTIONS`); elas continuam
  no código e só valem na empresa da plataforma.

## 66. Contatos, carteira, consentimentos, transportadoras, prorrogação e régua de cobrança [Regra assumida, 18/12/2026]

- Contatos: o cargo continua texto livre (como no cadastro). A remoção confere o nome do contato para não apagar outro
  se a lista mudou. O e-mail de cobrança é o do contato marcado como cobrança; sem ele, o e-mail do cliente.
- Consentimento: vale o registro mais recente de cada finalidade × canal; nada é apagado. A finalidade "promoções"
  mantém em dia os campos antigos `acceptsPromotions`/`promoChannels`.
- Carteira: "sem comprar" = sem venda concluída nos últimos 90 dias. Transferir não muda vendas já feitas.
- Transportadora: RNTRC com 8 ou 9 dígitos; placa no padrão antigo ou Mercosul; até 50 veículos. Desmarcar não apaga
  o fornecedor.
- Prorrogação: desloca todas as parcelas em aberto pelo mesmo número de dias (por dias, ou pela nova data da 1ª
  parcela), até 365 dias. Usa a mesma alteração de parcela de antes (motivo e auditoria por parcela). O boleto já
  registrado no banco não muda (é o 19.16).
- Régua:
  - passos de 30 dias antes a 120 dias depois do vencimento, no máximo 8;
  - um envio por parcela × passo × canal; se a rotina falhar, o passo ainda sai nos 3 dias seguintes;
  - e-mail: modo padrão "só para quem aceitou"; a empresa pode escolher "todos, menos quem recusou";
  - sem canal de e-mail configurado, o envio fica como "falhou" e nunca é presumido;
  - WhatsApp: a régua só separa a lista ("Enviar pelo WhatsApp").

## 67. Fiscal: complementar e ajuste, remessas, notas recebidas e contingência [Regra assumida, 18/12/2026]

- Regra geral: nada muda na emissão de hoje. As novidades só aparecem com o recurso ligado e a permissão própria
  (`fiscal.derived_nfe`, `fiscal.shipments`, `fiscal.dfe`, `fiscal.dfe_manifest`, `fiscal.contingency_monitor`, fora da
  sincronização automática de perfis).
- Complementar (04.15) e ajuste (04.16): só a partir de NF-e **autorizada**, com chave, da filial ativa. O sistema cria
  um rascunho avulso pelo mesmo caminho do assistente: chave referenciada, finalidade 2 ou 3, sem pagamento, sem
  estoque e sem financeiro. Os itens vêm copiados da nota de origem; quem emite deixa só a diferença. Duplo clique
  devolve o mesmo rascunho aberto; depois de descartado, o próximo é outro documento. A nota de origem não é alterada.
- Remessas (04.08): reconhecidas pela natureza cadastrada (conserto, demonstração, consignação, bonificação, outras
  saídas) ou, sem ela, pelo CFOP do 1º item (5/6.915, 912, 917, 910, 949). "Aguardando retorno" só para conserto,
  demonstração e consignação. Destaque a partir de 60 dias; o prazo legal é do estado e não é presumido. Marcar o
  retorno não emite nota nem mexe em estoque; desfazer só marca (com motivo), nada é apagado.
- Notas recebidas (03.03): consulta só pelo botão (nenhuma chamada automática), pela Focus NFe da filial, com a mesma
  credencial e as mesmas regras do vínculo de hoje; até 10 páginas por clique, a partir da maior versão já guardada.
  Guarda só o resumo (chave, emitente, valor, data, situação). "Abrir recebimento" usa o caminho de hoje (XML pela
  chave); o XML completo depende da ciência antes.
- Manifestação (03.04): ciência, confirmação, desconhecimento e operação não realizada (esta com justificativa de 15
  a 255 caracteres). Só grava quando o provedor confirma o registro do evento; recusa fica guardada como erro e na
  auditoria. Depois de manifestação conclusiva, ciência não é aceita. Fica dentro do 05.06, junto do 03.03.
- Contingência (04.13): fica dentro do 04.02 (NFC-e) — é a única contingência do sistema (fila retida, offline do
  provedor e tpEmis 9 no SEFAZ direto). Não há EPEC nem contingência de NF-e. O monitor só lê: NFC-e em contingência
  ainda não autorizadas, com destaque a partir de 20 horas (prazo usual de 24 horas; confirmar o do estado).
- 04.06 (devolução) e 04.07 (transferência) já estavam prontas; continuam EXT. Tudo o que depende de certificado ou
  credencial real fica EXT até o teste final.
- (Complemento, 18/12/2026) O rascunho de complementar/ajuste criado pelo botão nunca aceita efeitos de estoque ou
  financeiro: o servidor força "sem efeitos" mesmo se a edição no assistente pedir (o assistente mostra os efeitos
  bloqueados). Vale só para essas referências (`nfe-complementar-…`, `nfe-ajuste-…`); as outras NF-e não mudam.
- Estoque das remessas: a NF-e de remessa só baixa estoque se, no assistente, "Movimentar estoque" for marcado (vem
  desmarcado). Na volta, o estoque entra por um destes caminhos de hoje: (a) Recebimento da nota de retorno emitida
  por quem estava com a mercadoria (XML ou chave), com entrada no estoque na confirmação; ou (b) NF-e de entrada própria
  com a natureza "Retorno de mercadoria remetida para conserto" e "Movimentar estoque" marcado. Marcar "retornou" na
  tela de Remessas não mexe em estoque. Só dar entrada na volta se a saída foi baixada.

## 68. Composição: combos na nota, ficha técnica, multinível, simulação e variações [Regra assumida, 18/12/2026]

Tudo dentro de `produtos.kits`, em Produto › Componentes › “Composição avançada” (`/produtos/[id]/composicao`). Cada
parte tem recurso próprio (desligado em todas as empresas) e permissão própria (fora da sincronização por tipo de
perfil). Código: `src/domain/composition-plus.ts`.

- **09.09 Combos** (`feature.combos`, permissão `products.combo_fiscal`):
  - Ligado, por padrão o kit sai na NF-e e na NFC-e como os seus componentes: cada um com o próprio NCM.
  - O preço do kit é rateado pelo preço de tabela dos componentes (sem preço, pelo custo; sem custo, pela
    quantidade). O total do item é exatamente o do kit (o centavo do arredondamento vai para o desconto da linha).
  - O estoque baixa cada componente (como na venda de kit de hoje; na NF-e avulsa com estoque, cada componente).
  - O kit sai como um item só se a empresa cadastrar assim: NCM do kit preenchido e escolha “NCM próprio”.
  - Linha de pedido de venda (xPed) e linha com lote não são divididas. A natureza (CFOP) escolhida vale para os
    componentes; grupo tributário e CST vêm do cadastro de cada componente.
  - Desligado: o kit sai como hoje (um item). Fica EXT até a emissão real no teste final.
- **15.03 Ficha técnica** (`feature.fichaTecnica`, permissão `products.tech_sheet`): rendimento, tempo e modo de
  preparo e perda por componente (0% a 50%). Com o recurso ligado, a montagem baixa o insumo com a perda (arredondada
  para cima). Desmembramento e venda de kit não usam a perda. Desligado: a montagem baixa como hoje.
- **15.04 Multinível** (`feature.composicaoMultinivel`, permissão `products.structure`): estrutura aberta até a
  matéria-prima (até 6 níveis), necessidade de insumos somada e custo por nível. Só consulta. Composição circular é
  recusada no cadastro em qualquer nível (antes só o ciclo direto era recusado).
- **15.16 Simulação de custos** (`feature.simulacaoCustos`, permissão `products.cost_simulation`): custo com valores
  hipotéticos (custo e quantidade de cada insumo) e preço sugerido = custo ÷ (1 − margem). Não grava nem audita.
- **15.19 Composição por variação** (`feature.composicaoVariavel`, permissão `products.variable_composition`): numa
  variação, trocar a quantidade de um componente geral ou tirá-lo. Ajuste = linha `override` em
  `product_components`. Remover o componente geral remove os ajustes dele. Sem ajustes, tudo igual a antes.
- Campos novos (só acrescentados): `products.kitFiscalMode`, `products.techSheet`, `product_components.lossBps`,
  `product_components.override`, `product_components.excluded`.
- O recurso antigo `feature.kits` (venda de kit baixando componentes, 15.01) continua ligado por padrão como sempre;
  não foi mexido.

## 69. Pix integrado (36.04 com 07.13, 18.06, 18.12 e 19.10) [Regra assumida, 18/12/2026]

- **Dinheiro direto na loja.** O Pix é criado com a credencial do Mercado Pago da própria loja. A Intercert não
  recebe nem repassa dinheiro de cliente.
- **Credencial no cofre.** A credencial (e o segredo de assinatura dos avisos) fica na tabela do cofre fiscal
  (`fiscal_secrets`), cifrada com AES-256-GCM (`AUTH_ENCRYPTION_KEY`). A tela só mostra “cadastrada / não
  cadastrada”; o campo é só de escrita. A auditoria registra quem cadastrou, nunca o valor. Permissão `pix.configure`.
- **Só o aviso conferido vale.** Endereço de aviso: `/api/pix/notificacao/<chave aleatória>` (revogável). O corpo do
  aviso nunca é aceito como prova: o ERP consulta o pagamento no provedor pelo id, com a credencial da loja, e só
  então dá o Pix como recebido. Com o segredo cadastrado, aviso sem assinatura válida (`x-signature`, janela de 10
  minutos) é recusado. Valor diferente do cobrado não baixa. Cada pagamento é aplicado uma vez (`pix_events` e chave
  de idempotência da baixa); avisos repetidos não têm efeito.
- **Pix manual no caixa (07.13).** Com o recurso ligado, Pix sem confirmação do provedor só fecha com quem tem
  `pix.manual_confirm` ou com login e senha de um gerente com essa permissão; fica na auditoria (`pix.manual_confirm`).
  Exceção: venda feita sem internet não é bloqueada (o caixa não tem como consultar), mas fica na auditoria.
- **Cobrança de títulos (18.06).** Pix por parcela em aberto (`pix.charge`, `feature.cobrancaPix`), validade de 7
  dias; a baixa usa a conta do meio de pagamento Pix ativo. Cancelar só marca depois do provedor confirmar.
- **Conciliação (18.12).** Financeiro › Pix: lista Pix do PDV, cobranças e Pix manuais com a situação (ok,
  confirmado sem venda, pendente, manual, encerrado, divergente) e reconsulta as pendentes (`pix.reconcile`).
- **Tudo desligado.** `feature.pixIntegrado`, `feature.cobrancaPix`, `feature.conciliacaoPix` começam falsos; com eles
  desligados o PDV e o financeiro funcionam como hoje. Permissões novas fora da sincronização por tipo de perfil.
- O 36.04 só vira unidade depois do teste final com credencial real.

## 70. App do gestor no celular (37.05) [Regra assumida, 18/12/2026]

- **Mesmo login, mesmas permissões.** O app é o próprio ERP aberto no celular (instalável pela tela de início),
  com a sessão de sempre. Entrar no app exige a permissão `mobile.use`; ver e desconectar os celulares de todos exige
  `mobile.devices`. As duas ficam fora da sincronização por tipo de perfil: só entram num perfil se o administrador
  marcar. Dentro do app valem as permissões de sempre (o painel mostra vendas, caixa e financeiro só para quem já vê
  esses blocos no computador).
- **Telas.** `/celular` (painel do dia: vendas, caixas abertos, a receber vencido, a pagar hoje e vencido,
  aprovações e avisos não lidos), `/celular/aprovacoes`, `/celular/avisos`, `/celular/aparelho` (cadastro, PIN,
  avisos e desconexão) e `/administracao/celulares` (todos os aparelhos).
- **Aparelho cadastrado.** O cadastro grava um cookie protegido (`ic_device`, só o navegador lê) com a chave do
  aparelho; o banco guarda só o hash (`mobile_devices`). O aparelho fica ligado à sessão em uso.
- **Aprovar pelo celular.** Compras (alçadas da política, `purchase.approve`) e autorização de contas a pagar
  (`finance.approve_payable`), as mesmas regras do computador. Exige o aparelho cadastrado e pede a senha (ou o PIN de
  6 números do aparelho) a cada decisão; a permissão e a alçada são conferidas antes de pedir a senha. 5 senhas erradas
  em 15 minutos bloqueiam a confirmação; 5 PINs errados bloqueiam o PIN até confirmar com a senha. PIN fácil
  (repetido ou em sequência) é recusado; criar ou trocar o PIN pede a senha. A decisão segue o fluxo de sempre e
  ganha a linha `mobile.approval` na auditoria com o aparelho (nome, tipo) e o meio usado (senha ou PIN).
- **Avisos sem dado pessoal.** O aviso que chega ao celular tem texto fixo por tipo (por exemplo, “Compra aguardando
  análise. Abra o app para ver o detalhe.”); nunca usa o título ou o texto da notificação. O conteúdo vai cifrado
  (RFC 8291) e só é enviado para serviços de aviso conhecidos (Google, Apple, Mozilla, Microsoft). O detalhe só abre
  dentro do app, com login, e o aviso fica lido ao abrir. A pessoa escolhe quais tipos vão para o celular. Serviço
  respondendo “não existe mais” apaga a inscrição.
- **Chave dos avisos (VAPID).** Gerada pelo próprio sistema na primeira vez que alguém ativa os avisos, uma por
  empresa, e guardada cifrada no cofre (`fiscal_secrets`, como a credencial do Pix). Só a parte pública sai do
  servidor (é ela que o celular usa). Ninguém vê a parte secreta; a auditoria registra que foi gerada, sem o valor.
- **Celular perdido.** Quem tem `mobile.devices` desconecta o aparelho com motivo: a sessão dele é encerrada na hora,
  a inscrição dos avisos e o PIN são apagados e ele não aprova mais nada (cadastrar de novo exige outra chave).
  A própria pessoa também pode desconectar o seu. Tudo na auditoria (`mobile.device_register`, `mobile.device_revoke`,
  `mobile.pin_set`, `mobile.push_on`, `mobile.push_off`, `mobile.approval`).
- **Tudo desligado.** `feature.appGestor` (app) e `feature.avisosCelular` (avisos) começam falsos. Desligados: nenhuma
  tela nova aparece e nenhum aviso é enfileirado.
- O 37.05 fica EXT e só vira unidade depois do teste final num celular real (Android e iPhone).

## 71. Pix de venda sem internet: aviso ao gerente em 24 h; empresa da plataforma logo depois da publicação [Regra assumida, 18/12/2026]

Pedido do titular (18/12/2026). Tudo aditivo; nada muda para quem não liga o Pix integrado.

- **Quando vale.** Só com o Pix integrado ligado (`feature.pixIntegrado`): é ele que registra o Pix que o caixa marca
  sem a confirmação do provedor numa venda feita sem internet (§69). Desligado, a venda sem internet segue como hoje.
- **"Casar com um recebimento".** O lançamento do Pix da venda no Financeiro ficar conciliado com o extrato do banco
  (Financeiro › Conciliação bancária). O prazo de 24 horas conta da hora da venda no caixa, não da sincronização.
- **Quem é avisado.** Quem tem a permissão de gerente do Pix (`pix.manual_confirm`) ou de conciliação
  (`pix.reconcile`), da filial da venda — um aviso por pessoa, prioridade alta. Aparece no Painel do gestor (alerta),
  na Central de notificações (tipo novo “Pix sem recebimento”), no painel do celular e, com os avisos do celular
  ligados (§70), no próprio celular.
- **Sem dado de cliente.** O aviso traz número da venda, valor e horário; nunca nome, CPF ou telefone do cliente. No
  celular, o texto é fixo (“Pix de venda sem internet não conferido”) e o detalhe só abre dentro do app, com login.
- **Quando se encerra.** Sozinho, quando o extrato casa (a conferência diária e a tela conferem na hora) ou quando a
  venda é cancelada. Ou por quem confere o Pix, em Financeiro › Pix, com “Marcar como conferido” e observação
  obrigatória — fica na auditoria (`pix.offline_confirm`).
- **Rede de segurança.** Se o registro da conferência falhar na hora da sincronização, a conferência diária
  (`pix.offline_recheck`) o refaz a partir da auditoria do Pix manual dos últimos 3 dias. Repetir não duplica nada.
- **Empresa da plataforma logo depois da publicação.** A criação da “Intercert (plataforma)” e a linha dos números
  (§ da autorização de 18/12/2026, `platform-setup.ts`) rodam também logo depois da publicação, sem esperar o ciclo
  diário: a primeira página aberta no servidor novo (por exemplo, a tela de login) agenda a tarefa para depois da
  resposta. Só em produção com o banco de verdade — nunca em prévia, no build ou nos testes. A marca no banco garante
  uma execução no sistema inteiro; se falhar no meio, a marca é liberada e a próxima página tenta de novo. A linha
  traz também a conferência da empresa nova: usuários vinculados, CNPJ vazio ou preenchido, e quantos clientes,
  produtos e vendas ela tem — só números, nenhum nome.

## 72. Pix de venda sem internet casa também com o Mercado Pago da loja [Regra assumida, 18/12/2026]

Pedido do titular (18/12/2026): quem não tem a conciliação bancária (18.10, fora do pacote varejo) não pode receber
aviso falso. Tudo aditivo; só com o Pix integrado ligado.

- **Com o que casa.** Além do extrato conciliado (§71), com um Pix **aprovado** do **mesmo valor** no Mercado Pago da
  loja, criado até 2 horas antes ou depois da hora da venda no caixa (o relógio do caixa pode variar). A consulta usa a
  credencial da própria loja, do cofre (§69). Loja sem credencial gravada: nada é consultado fora e tudo segue como no §71.
- **Condição para funcionar.** O cliente precisa pagar numa chave Pix ou QR Code **da conta Mercado Pago da loja**.
  Pix pago numa chave de outro banco não aparece no Mercado Pago: casa só pelo extrato (18.10) ou por “Marcar como
  conferido”. O teste final confirma que o Pix recebido na chave aparece na consulta de pagamentos do Mercado Pago.
- **Um Pix, uma venda.** Cada pagamento do Mercado Pago casa com uma venda só (reserva com chave única por pagamento) e
  nunca com um Pix já usado pelo ERP (cobrança Pix do caixa ou de título). Havendo mais de um candidato, vale primeiro o
  que tem o código da transação igual ao comprovante digitado no caixa; depois, o mais perto no horário. Duas vendas
  sem internet de mesmo valor e no mesmo horário podem trocar de Pix entre si; o total conferido continua certo.
- **Quando consulta.** No vencimento das 24 horas (se o Mercado Pago estiver fora do ar, a tarefa tenta de novo; se
  continuar fora, a conferência diária avisa dizendo que a consulta falhou), na conferência diária para os já avisados
  (por até 7 dias depois da venda; depois, só o extrato) e no botão “Procurar agora no Mercado Pago”, em Financeiro ›
  Pix — quem confere o Pix (`pix.manual_confirm` ou `pix.reconcile`), na auditoria (`pix.offline_recheck`). Antes das
  24 horas o botão casa o que achar, mas não avisa ninguém.
- **Sem dado do pagador.** Da consulta só se usa número do pagamento, valor, horário e códigos da transação. Nome, CPF e
  e-mail do pagador não são lidos nem gravados; o registro de erro traz só o código HTTP. A tela mostra “Recebido no
  Mercado Pago da loja” e o número do pagamento lá, para achar no aplicativo do Mercado Pago.
- **Hoje.** O PDV sem internet (07.18) só aceita dinheiro e cartão em maquininha avulsa (`OFFLINE_METHOD_KINDS` em
  `src/domain/pdv-offline.ts`): venda sem internet com Pix ainda não acontece. O aviso do §71 e esta conferência ficam
  prontos, sem uso, até o titular decidir liberar o Pix no PDV sem internet. O texto do §69 (“venda feita sem internet
  não é bloqueada”) vale só para esse caso futuro.
  **Atualização (19/12/2026):** o titular decidiu liberar, com limite — ver §74.

## 73. Crediário vendido à parte: 18.25 dentro do 07.27 [Decisão do titular, 19/12/2026]

Etapa 8, item 5. A produção tem uma empresa (a Quantso, de teste); a conferência de uso está feita.

- **Unidade.** O 18.25 Crediário sai do 07.01 Frente de caixa e passa a vir dentro do 07.27, que muda de nome para
  “Crediário: venda e recebimento de parcelas no PDV” (mesmo código, mesmo slug e mesma chave `pdv.recebimento_crediario`;
  exige 07.01 e 18.02). O slug publicado fica fixo no gerador (`PINNED_SLUGS`), para o Interos não perder a ligação.
- **No PDV.** Sem o 07.27 habilitado, a forma de pagamento crediário não aparece na tela de pagamento e a conclusão da
  venda recusa o crediário (`crediarioPdvOn`, `src/lib/server/modules.ts`). Boleto e as outras formas não mudam.
- **O que não muda.** Empresa sem controle de módulos (anterior ao contrato por unidade) segue como estava. Parcela já
  vendida continua sendo recebida em Financeiro › Contas a receber. Nenhum dado é apagado nem alterado.
- **Atalho amplo do provisionamento.** O módulo amplo “pdv” do contrato antigo continua incluindo a chave do 07.27
  (`CONTRACT_MODULE_V1_KEYS`); o contrato de referência são as unidades, e nelas o 07.27 é adicional. Não foi mexido para
  não mudar o Interos nem os testes existentes.

## 74. Pix no PDV sem internet com limite (“Pix a conferir”) [Decisão do titular, 19/12/2026]

Etapa 8, item 4, opção (a). Tudo aditivo; começa desligado em todas as empresas.

- **Recurso próprio, por filial.** PDV › Venda sem internet › “Pix sem internet (“Pix a conferir”)”. Só quem gerencia a
  venda sem internet (`pdv.offline_manage`) liga, e fica na auditoria (`pdv_offline.pix_settings`). Ligar ou desligar a
  venda sem internet não mexe nesta opção.
- **Sem valor não liga.** Para ligar, a loja define o **valor máximo por venda**; sem valor (ou zero) o sistema recusa.
  Acima do valor, o caixa não registra Pix sem internet — nem no aparelho, nem na sincronização (a venda vira pendência
  para o gerente, com o motivo “acima do valor máximo”). A venda sem internet tem uma forma de pagamento só; por isso o
  limite vale para o total da venda.
- **Precisa do Pix integrado ligado.** É ele que faz a conferência de 24 horas (§71) e o casamento com o Mercado Pago ou
  com o extrato (§72). Sem ele, o sistema não deixa ligar — para não existir “Pix a conferir” que ninguém confere.
- **No caixa.** O cliente paga na chave ou no QR Code fixo da loja; o caixa confere o comprovante no celular do cliente
  e registra como “Pix a conferir” (o código do comprovante é opcional e ajuda o casamento). O ERP não gera QR Code sem
  internet.
- **O limite viaja no pacote do caixa.** O valor é gravado no pacote baixado em “Preparar este caixa”. Depois de ligar ou
  mudar o valor, o caixa precisa preparar de novo. Pacote antigo, sem Pix, continua recusando Pix; pacote já baixado
  continua valendo com o valor dele até vencer (24 h), mesmo que a loja desligue depois — a venda já foi feita.
- **Quando a internet volta.** A venda sobe com o Pix marcado como “a conferir” (`toVerify` em `sale_payments`), entra
  na lista “Pix de venda feita sem internet” de Financeiro › Pix e segue as regras dos §71 e §72. Não pede gerente na
  sincronização (a venda já aconteceu); fica na auditoria como Pix manual de venda sem internet.
- **No fechamento do caixa.** “Pix a conferir” sai em linha separada, sem se misturar com dinheiro nem com Pix
  confirmado; não entra no dinheiro esperado da gaveta.
- **O que não muda.** Loja que não ligar continua com dinheiro e cartão em maquininha avulsa. A filial que emite NFC-e
  de verdade continua sem venda sem internet (§ do 07.18): esta opção não muda isso.

## 75. Notas recebidas e manifestação direto na SEFAZ [Decisão do titular, 19/12/2026]

Etapa 8, item 3, opção (b): direto na SEFAZ, com o certificado A1 do cofre fiscal da loja, sem provedor. Aditivo; atrás
do recurso `consultaDfe` (desligado por padrão). Código: `src/domain/fiscal/dfe-sefaz.ts` e
`src/domain/fiscal/sefaz/dist-dfe.ts`.

- **Caminho padrão.** Havendo certificado A1 no cofre (da filial; senão, o da empresa), a consulta e a manifestação vão
  direto à SEFAZ. O caminho pela Focus NFe continua existindo: vale quando não há certificado no cofre e a Focus está
  configurada, ou quando a loja escolhe “Focus NFe” na configuração da tela. Nota que veio pela Focus é manifestada
  pela Focus enquanto ela estiver configurada.
- **Consulta.** Serviço nacional de distribuição de documentos (NFeDistribuicaoDFe, Ambiente Nacional). O último NSU
  fica guardado por CNPJ e por ambiente (`dfe_nsu_state`) e **nunca anda para trás nem volta ao zero**: a gravação
  fica sempre com o maior, mesmo que a SEFAZ responda um número menor. O NSU só é gravado depois de guardar as notas
  do lote.
- **Limite da SEFAZ.** Sem documento novo, o ERP só consulta de novo depois de 1 hora — dentro da hora ele nem chama a
  SEFAZ. Resposta “consumo indevido” (656): o ERP para por 1 hora, explica na tela e registra na auditoria
  (`dfe.blocked`). A tela mostra a última consulta e quando a próxima fica liberada; o botão “Consultar agora” fica
  travado até lá. Se outro sistema consulta as notas do mesmo CNPJ (contador, outro ERP), os dois dividem o limite.
- **Busca automática diária.** Opcional, por filial, **começa desligada**. Rotina `fiscal.dfe_daily`; respeita a
  espera de 1 hora; filiais com o mesmo CNPJ consultam uma vez só.
- **Manifestação.** Ciência (210210), confirmação (210200), desconhecimento (210220) e operação não realizada (210240,
  com justificativa de 15 a 255 caracteres), assinadas com o certificado do cofre e enviadas ao Ambiente Nacional
  (órgão 91). **Só grava depois que a SEFAZ registra o evento** (135/136); a prova do evento fica guardada. Evento
  repetido conta como já feito: o mesmo evento já gravado não é reenviado, e a duplicidade respondida pela SEFAZ (573)
  vira “feito”. Queda de conexão: nada é gravado e tentar de novo é seguro.
- **XML completo.** A SEFAZ só entrega o XML completo depois da manifestação. O caminho na tela é “Dar ciência e baixar
  o XML” e depois “Abrir recebimento”. A tela avisa que a ciência é um **evento fiscal** (não pode ser desfeito) e
  lista as notas que ainda pedem a manifestação final, com o prazo. Se a SEFAZ ainda não liberou o XML na hora, a
  ciência fica registrada e o botão “Baixar o XML” tenta de novo depois.
- **Prazos mostrados (regra geral, NT 2020.001 v1.60).** Ciência em até 10 dias e manifestação final em até **90
  dias**, contados da autorização da nota (eram 180 dias até o Ajuste SINIEF 14/26, em produção desde 01/06/2026).
  Fora do prazo a SEFAZ recusa o evento (596) e a tela mostra a resposta. Operações com prazo próprio (por exemplo,
  combustíveis): conferir com o contador.
- **Evento repetido e manifestação feita fora do sistema.** O 573 (evento repetido) não troca uma manifestação final
  diferente que já esteja gravada. Se a SEFAZ responde 655 à ciência (a nota já tem manifestação final feita por
  outro sistema, por exemplo pelo contador), o ERP não inventa a ciência: marca a nota como “Manifestada fora do
  sistema” e libera o download do XML.
- **Filiais com o mesmo CNPJ.** O NSU é do CNPJ e cada nota fica na filial que consultou. Se duas filiais usam o
  mesmo CNPJ (ou nenhuma tem CNPJ próprio), a primeira que consultou é a dona das notas: a outra vê o aviso e não
  consulta. Dona desativada perde a vez. Filial inativa não entra na busca diária.
- **Consultas ao mesmo tempo.** Uma trava de 6 minutos por CNPJ impede duas consultas juntas (dois cliques ou clique
  junto com a busca diária); a que perde desiste sem chamar a SEFAZ.
- **Limites conhecidos.** A busca diária tenta uma vez por dia: se cair dentro da espera de 1 hora (por exemplo, logo
  depois de uma consulta manual), fica para o dia seguinte. A SEFAZ guarda as notas por 90 dias e limita o download
  pela chave a 20 por hora (acima disso, 656 e 1 hora de espera). Nota em que a loja aparece só como transportadora
  ou como terceiro autorizado também chega pela distribuição; o recebimento só abre se a loja for a destinatária.
- **Ambiente da consulta.** Por padrão, o mesmo da configuração fiscal da filial. A tela permite escolher “Produção” ou
  “Homologação” só para as notas recebidas (permissão própria, na auditoria) — nota de fornecedor de verdade só existe
  em produção, e consultar não emite nem altera nada.
- **Permissões e auditoria.** `fiscal.dfe` (consultar e baixar XML), `fiscal.dfe_manifest` (manifestar) e a nova
  `fiscal.dfe_configure` (caminho, ambiente e busca diária) — nenhuma entra sozinha nos perfis. Auditoria:
  `dfe.query`, `dfe.blocked`, `dfe.manifest`, `dfe.manifest_rejected`, `dfe.xml_download`, `dfe.settings`.
- **Segurança.** Senha do certificado, chave privada e XML nunca vão para log nem para a auditoria. O XML completo
  (tem dados pessoais) fica só no armazenamento de arquivos da empresa, como o XML importado no recebimento.
- **Banco (só acrescenta).** Tabela nova `dfe_nsu_state`; campos novos em `dfe_documents`: `source`, `environment`,
  `nsu`, `authorizedAt`, `xmlFileId`, `xmlAt`, `manifestFileId`.
- **Teste real.** Em homologação dá para testar a consulta (certificado, conexão, NSU e a espera de 1 hora), mas a
  SEFAZ de homologação só entrega nota emitida em homologação contra o CNPJ da loja — normalmente não há nenhuma. A
  manifestação de verdade só se prova em produção: só a consulta e, no máximo, a ciência de **uma** nota que a loja
  reconhece.

## 76. Etapa 8: maquininha, WhatsApp, impressora e unidades novas [Decisão do titular, 19/12/2026]

Catálogo 2.8.15-proposta. Continuam 73 unidades comerciais e 63 vendáveis. Nada muda para as empresas: as opções novas
começam desligadas.

- **07.24 (maquininha).** Sem integração agora. O 07.24 passa a ser “PDV no celular ou tablet, pelo navegador, com
  cartão em maquininha avulsa (NSU digitado)”. É a mesma tela do PDV (`/pdv`), que se ajusta ao tamanho da tela: no
  celular os itens viram cartões. Conferido em 390 × 844 (celular) e 820 × 1180 (tablet): abre sem erro, sem rolagem
  lateral, e a venda vai até o pagamento. Não há leitura do código de barras pela câmera no PDV (usa leitor ou
  digitação). Segue PARC até o teste em aparelho de verdade (bloco F); depois vira OP. O nome da taxonomia (“PDV
  móvel”) não muda; a definição fica na nota do item.
- **07.29 (item novo, PLAN, sem unidade).** “Maquininha integrada ao PDV (TEF ou smart POS)”, fora do 07.01.
- **38.01 (WhatsApp).** Fica definido como régua por e-mail e aviso na tela (OP). O envio automático pelo WhatsApp vira
  o **18.47** (item novo, PLAN, sem unidade, fora do 18.02). O 18.41 segue com envio manual.
- **23.01 (impressora).** Descrito como “impressão pelo navegador”. O programa do conector local não existe: vira o
  **23.17** (item novo, PLAN, sem unidade). O 23.01 segue EXT até o teste com a impressora.
- **Impressão direta (Chrome com `--kiosk-printing`).** O passo a passo está na ajuda “Terminais do PDV, impressora,
  leitor e TEF”. Aberto assim, o Chrome imprime direto na impressora padrão, sem a janela. O recibo da venda
  (`/vendas/{id}/recibo`, 80 mm) já sai sozinho quando o caixa escolhe “Imprimir recibo ao concluir”. O DANFE da NFC-e
  (`/fiscal/nfce/{id}/imprimir`, página de 80 mm) pedia dois cliques; agora há a opção por terminal **“Imprimir o
  DANFE da NFC-e sozinho quando a nota for autorizada”** (`terminals.autoPrintDanfce`, **desligada**): ligada, a
  conclusão da venda manda o DANFE para a impressão assim que a nota é autorizada (ou emitida em contingência) — uma
  vez por nota, e só nos 10 minutos seguintes à venda (reabrir uma venda antiga não reimprime). O endereço
  `/fiscal/nfce/{id}/imprimir?print=1` abre a impressão sozinho. O recibo do navegador é fixo em 80 mm.
- **Como o 36.04 e o 37.05 vão entrar no catálogo (ainda não entram).** Os testes do projeto fixam 73 unidades; as
  duas viram unidade depois do teste final, com a autorização do titular para ajustar esses testes.
  - **36.04 — “Pix integrado”** (hoje “Pagamento por PIX”). Área: módulo 36, Pagamentos. Pacote base. Kinds:
    `["retail"]`. `requiresAny`: 07.01 (PDV) ou 18.02 (Contas a receber) — basta um. Inclui 07.13, 18.06, 18.12 e
    19.10 (hoje apelidos dele). Precisa de uma chave comercial nova (hoje ele usa a chave técnica `tec.pagamentos`),
    dona das telas Financeiro › Pix e Administração › Integrações › Pix.
  - **37.05 — “App do gestor no celular”** (hoje “Aplicativo do gestor”). Área: módulo 37, Aplicativos. Adicional.
    Kinds: `["retail"]`. Sem `requires` (o painel é da plataforma); as aprovações de compras e de contas a pagar só
    aparecem para quem tem esses módulos. Precisa de uma chave comercial nova (hoje usa `plataforma.painel`), dona
    das telas `/celular` e Administração › Celulares.
- **Ajustes da revisão do “Pix a conferir” (§74).** “Aceitar o valor cobrado” não vale para pendência de Pix acima do
  valor máximo nem de forma de pagamento barrada: o limite não se fura pela pendência. Se o Pix integrado for
  desligado depois que o caixa foi preparado, a venda com Pix a conferir fica na pendência (`pix_feature_off`) até
  religarem — sem o Pix integrado não há conferência de 24 horas.
- **Regra proposta para as UFs (ainda não programada).** O “SEFAZ direto” tem os endereços das 27 UFs para NF-e e
  NFC-e, mas só foi provado contra uma SEFAZ de teste. Para a primeira loja de cada UF ainda não testada: “Testar
  conexão” e uma nota autorizada em homologação (NF-e e, se a loja usa, NFC-e) antes de liberar a produção daquela
  loja.

## 77. Caixa preparado × NFC-e [Decisão do titular, 19/12/2026]

- **O problema.** O preparo do caixa para vender sem internet vale 24 horas. Se a filial habilitasse a NFC-e nesse
  intervalo, o caixa preparado antes seguia vendendo sem internet — venda sem nota no dia em que a loja liga a NFC-e.
  E a venda que chegava depois entrava calada: o servidor concluía como venda normal e emitia a NFC-e com a data e a
  hora do envio (horas depois da venda), sem avisar ninguém.
- **Revogação.** Ao gravar a configuração fiscal (`saveFiscalConfig`), se a filial passa a emitir NFC-e de verdade
  (NFC-e habilitada e provedor que não é o simulado), todo preparo ainda válido dos caixas dela é revogado
  (`pdv_offline_packages.revokedAt` e `revokedReason = "nfce_enabled"`), com auditoria `pdv_offline.revoke`.
  Configuração da empresa vale para as filiais sem configuração própria. Mudança que não liga a NFC-e de verdade não
  revoga nada.
- **No aparelho.** O PDV sem internet pergunta a situação do preparo a cada contato com o servidor
  (`GET /api/pdv-offline/situacao`, a cada ciclo de envio e ao abrir). Revogado: apaga o preparo do aparelho, não
  baixa outro sozinho e mostra o aviso “Este caixa não pode mais vender sem internet”, com o caminho (PDV on-line;
  internet reserva). As vendas já guardadas não se perdem: seguem para o servidor. Enquanto o aparelho estiver sem
  internet ele não tem como saber — por isso vale a regra seguinte.
- **Venda que chega de filial com NFC-e.** Nunca entra calada. Vira pendência `nfce_branch`, com o motivo, na tela
  PDV › Venda sem internet (e na contagem de pendências). Vale também para a venda feita depois da revogação, mesmo
  que a filial tenha desligado a NFC-e. “Tentar de novo” e “Aceitar valor cobrado” não resolvem. O gerente decide:
  **“Concluir e emitir a NFC-e agora”** (motivo obrigatório; a nota sai com a data e a hora da emissão, não as da
  venda — decisão a tomar com o contador) ou **“Descartar”**. A decisão fica gravada na pendência
  (`nfceAckBy`, `nfceAckAt`) e na auditoria (`pdv_offline.nfce_ack`).
- **Ajustes da revisão independente.** (1) A decisão do gerente vem do navegador: só as quatro ações da lista valem;
  valor desconhecido é recusado (antes caía numa conclusão sem conferência). (2) “Filial com NFC-e de verdade” usa a
  mesma regra da emissão: a NFC-e só deixa de sair quando está **explicitamente desmarcada**; campo vazio (empresa
  nova que nunca salvou a aba de documentos) conta como NFC-e ligada. (3) O gerente decide na filial da pendência; no
  consolidado é recusado, a pendência nunca muda de filial e o envio sem filial fica no aparelho. (4) “Concluir e
  emitir a NFC-e agora” só vale para pendência `nfce_branch`. (5) O aparelho só decide baixar outro preparo depois de
  ler o que está guardado; confere a situação também ao guardar uma venda; e descarta o preparo quando o servidor
  recusa o novo por NFC-e (`offline_blocked_nfce`).
- **Limite conhecido.** O aparelho confere a situação a cada 30 segundos e a cada venda: entre um contato e outro o
  preparo revogado ainda pode ser usado. A venda feita nesse intervalo cai na pendência do gerente.
- **O que não muda.** Filial sem NFC-e de verdade: tudo como antes. Banco: só os campos novos
  `pdv_offline_packages.revokedAt`/`revokedReason` e `pdv_offline_sales.nfceAckBy`/`nfceAckAt`.

## 78. PDV no celular: conclusão da venda e leitura pela câmera [Decisão do titular, 19/12/2026]

- **Tela de conclusão da venda.** Tinha 501 px de largura numa tela de 390 px (a tabela de itens e a de pagamentos não
  encolhiam). Pelo critério do próprio teste F6 (sem rolar para o lado), reprovava. Agora, no celular, itens e
  pagamentos aparecem em lista, com o mesmo conteúdo da tabela; a tabela fica da tela média para cima. Medido no
  navegador em 390, 360 e 820 px: a largura da página é igual à da tela.
- **Leitura pela câmera.** O PDV usa o mesmo leitor da consulta de preços (`src/components/barcode-camera.tsx`), com os
  mesmos limites: só aparece onde o navegador tem leitor embutido (Chrome no Android) e a tela é de toque; lê um código
  por vez (EAN-13, EAN-8, UPC-A, UPC-E e Code 128) e desliga a câmera ao ler, ao fechar e ao sair da tela. No iPhone e
  no computador o botão não aparece: segue o leitor de mão ou a digitação.
- **O código lido segue o caminho do leitor de mão**: produto exato, etiqueta de balança ou embalagem. Código
  desconhecido avisa “Nenhum produto com o código …” e não mexe no campo de busca.
- **O que não muda.** Nada no banco, nenhuma permissão nova, nenhuma regra de venda. O 07.24 segue PARC até o teste em
  aparelho de verdade (F6).

## 79. Regra por UF e liberação da produção no SEFAZ direto [Decisão do titular, 19/12/2026]

- **Padrão fechado.** Sem liberação, a produção continua recusada, como antes. A chave geral
  (`SEFAZ_PRODUCTION_RELEASED`) segue desligada; nenhuma empresa ganha produção por causa desta mudança.
- **A liberação é por filial e por modelo** (NF-e e NFC-e separadas), feita pelo administrador da plataforma na tela
  Administração › Liberação da produção fiscal, com a empresa cliente escolhida no topo. Não se mexe em código a cada
  cliente. Permissão própria, só da plataforma: `fiscal.production_release` (fora de todos os modelos de perfil).
- **O sistema confere sozinho; ninguém digita "passou":**
  1. a filial usa o SEFAZ direto e o modelo está habilitado;
  2. "Testar conexão" responde 107 para o modelo — o teste roda **na hora da liberação**, com o certificado da filial,
     no ambiente em que a filial está (normalmente homologação);
  3. na **primeira filial de cada UF** (olhando todas as empresas), existe uma nota daquele modelo **autorizada em
     homologação por aquela filial**, pelo SEFAZ direto. A chave da nota é conferida: UF, CNPJ da filial e modelo. Nota
     de simulação não vale. Da segunda filial da UF em diante, basta o teste de conexão;
  4. só na NFC-e: nome do contador que deu o OK e a data (não pode ser futura). É a única coisa digitada.
- **Fica registrado** (`fiscal_production_releases` e auditoria): quem liberou, quando, a UF, o resultado do teste e
  as notas que serviram de prova (número, chave e protocolo — nunca o XML). Na NFC-e, também o contador e a data.
  Recusa de liberação também vai para a auditoria, com o que faltou.
- **Revogar** exige motivo, fica registrado e a produção volta a ser recusada na hora. Liberar de novo guarda o
  histórico. Liberação revogada não conta como "UF já liberada".
- **Filial que muda de UF** depois da liberação: produção recusada até nova liberação.
- **Santa Catarina.** NFC-e recusada pelo SEFAZ direto, nos dois ambientes, com mensagem clara, enquanto não houver
  programa de caixa homologado no estado (lista `NFCE_BLOCKED_UF`). A liberação também recusa, e o teste de conexão
  avisa. A NF-e de SC não é afetada. O caminho pela Focus NFe não foi tocado.
- **Primeira nota de produção de cada UF.** O resultado (autorizada, ou rejeitada com o código) avisa o administrador
  da plataforma. Se a primeira foi rejeição, a primeira autorizada avisa de novo. As seguintes não avisam. O aviso leva
  empresa, filial, número da nota e código — nunca XML nem dado do destinatário. O primeiro resultado de cada filial
  fica guardado na liberação.
- **O que "OP" quer dizer no 04.01 e no 04.02 depois dos testes:** homologação provada; produção liberada por loja.
- **O que não muda.** Homologação segue como antes. Cancelamento, carta de correção e consulta de nota já emitida não
  dependem da liberação. Inutilização de numeração em produção segue a mesma liberação do modelo.
- **Ajustes da revisão independente** (todos com teste):
  1. o portão da produção vale para o ambiente da configuração **e** para o ambiente em que a nota foi preparada: nota
     de produção pendente não é reenviada depois de revogar a liberação, mesmo com a filial de volta em homologação;
  2. o ambiente do documento passa a ser o da transmissão de verdade (um rascunho criado em homologação e transmitido
     em produção não fica rotulado como homologação), e a prova é conferida no estado gravado pelo emissor: nota
     transmitida em produção ou gravada por fora não serve de prova;
  3. a liberação guarda o CNPJ: filial que troca de CNPJ precisa de nova liberação;
  4. em Santa Catarina o teste de conexão só avisa da NFC-e — não reprova, e a NF-e não é afetada;
  5. filial sem CNPJ próprio usa o da empresa (como na emissão); com a configuração fiscal da empresa, a filial é
     achada pelo CNPJ quando é uma só — na dúvida, recusa;
  6. na NFC-e, o teste de conexão só vale se o QR Code estiver pronto (versão 2 sem CSC não libera);
  7. a tabela de liberações é do contrato da plataforma: a empresa só lê a própria, só a plataforma grava e ela fica
     fora do backup da empresa (restaurar uma cópia antiga não devolve liberação revogada);
  8. filial inativa com liberação em vigor continua na tela, para poder revogar; data inexistente é recusada; se o
     aviso da primeira nota não chegar a ninguém, a auditoria diz isso.
- **Nota de contingência da NFC-e já entregue ao consumidor** é transmitida mesmo depois de uma revogação: é
  obrigação fiscal (24 horas) e a nota nasceu com a liberação em vigor.
- **Limite conhecido.** O teste de conexão roda no ambiente em que a filial está (normalmente homologação); o
  endereço de produção só é exercitado na primeira nota de produção — por isso o aviso da primeira nota de cada UF.

## 80. QR Code da NFC-e: versão 3 nos dois ambientes [Decisão do titular, 19/12/2026]

Etapa 9, item 2.4. Vale só para o SEFAZ direto (na Focus NFe o QR Code é gerado pelo provedor).

- **QR Code da NFC-e: versão 3 nos dois ambientes.** A versão 3 (NT 2025.001, sem CSC) passa a ser o padrão em
  homologação e em produção (`nfceQr` em `src/domain/fiscal/sefaz/qrcode.ts`). Antes, a produção usava a versão 2 por
  causa da tabela de endereços. Com isso, o teste A13 (NFC-e em homologação) prova o mesmo caminho da produção: só
  mudam o ambiente (`tpAmb`) e o endereço da consulta.
- **A versão 2 não foi apagada.** Fica como opção da filial (`fiscal_configs.nfceQrV2`, Fiscal › Configurações
  fiscais › aba "Conexão e ambiente", desmarcada por padrão), para o estado que recusar a versão 3. Vale **só em
  produção**: em homologação a opção não tem efeito, porque o CSC guardado é um só, o de produção (cofre fiscal).
  Nenhuma empresa existente muda sozinha para a versão 2.
- **Trocar a opção pede teste novo.** A situação da conexão volta para "configurada sem teste"; o "Testar conexão"
  confere o ID do CSC e o CSC no cofre quando a versão 2 está marcada. Sem CSC, a NFC-e é recusada antes de ir à
  SEFAZ, com a mensagem do que falta. A troca fica na auditoria (`config.save`, com o antes e o depois). O CSC nunca
  aparece em log, auditoria, estado do emissor nem no XML.
- **Endereços.** Continuam vindo da tabela de web services (`nfceUrls`, que não mudou). A coluna de versão da tabela
  passa a ser só informativa. Hipótese: o endereço de consulta do QR Code em produção é o mesmo nas versões 2 e 3
  (é assim na tabela de referência do NFePHP); a primeira NFC-e de produção de cada UF confirma — o resultado dela
  avisa o administrador da plataforma (§79).
- **Até quando a versão 2 é aceita.** Pelo que foi possível apurar, a NT 2025.001 **não fixa data para o fim da versão 2**
  para emitente com CNPJ ("sem data definida"). Ela proíbe a versão 2 só para emitente pessoa física (produtor rural
  com CPF, rejeição 444) e pôs as regras da versão 3 da NFC-e em produção no segundo semestre de 2025 (as fontes
  divergem entre 08/09/2025 e 03/11/2025, conforme a versão da nota técnica). **Atenção:** essas datas vieram de
  fontes secundárias (publicações de fornecedores de software fiscal), não do texto oficial lido aqui. Por isso a
  mensagem ao contador pede a confirmação, por UF, de que a versão 3 é aceita em produção.
- **Se um estado recusar a versão 3 em produção:** a primeira nota volta rejeitada, o administrador da plataforma é
  avisado com o código (§79), a filial marca a opção da versão 2, grava o CSC de produção e testa a conexão.
- **Limite conhecido.** O QR Code versão 3 em contingência off-line (assinado com o certificado) segue a leitura do
  NFePHP para o campo do destinatário; a homologação real confirma (já anotado em `docs/fiscal/sefaz-direto.md`).
- **Testes:** `tests/etapa9-qr-v3.test.ts`.

## 81. NFC-e sem internet: internet reserva agora, programa de caixa depois [Decisão do titular, 19/12/2026]

Etapa 9, item 2.5, e ajustes de catálogo (04.07 e 38.01).

- **Regra de implantação (vale agora).** Loja com NFC-e precisa de **internet reserva (chip ou roteador 4G)**. Com a
  NFC-e habilitada, o caixa não vende sem internet (§77). A regra está escrita: na ajuda (venda no PDV e
  configurações fiscais), no aviso "Indisponível nesta filial" de PDV › Sem internet (que antes não dizia a saída),
  na aba onde a loja habilita a NFC-e, e nas notas do 07.18 e do 04.02.
- **Programa de caixa (depois).** Fica registrado como item **07.30 — Programa de caixa (instalado no computador do
  caixa)**, PLAN, sem unidade. É projeto próprio, só depois do teste final. O mesmo programa vai servir aos três:
  NFC-e sem internet (contingência no próprio caixa), impressão direta (23.17) e maquininha integrada (07.29). As
  notas do 23.17 e do 07.29 dizem isso. **Nada do programa foi começado.** Depois do teste final, o plano do projeto
  (etapas, prazo, estados, riscos) vai ao titular para aprovar.
- **Nunca** a alternativa de guardar a venda e emitir a NFC-e depois sem contingência legal (venda sem nota).
- **04.07 (NF-e de transferência entre filiais).** Aprovada pelo titular junto com o teste A1 da NF-e, sem teste
  próprio, com a ressalva: a primeira loja com duas filiais faz uma transferência em homologação antes de usar.
  A situação no catálogo só muda no PR do bloco em que o A1 passar.
- **38.01 (régua de cobrança).** A nota ficou limpa: e-mail com consentimento e aviso na tela; os outros canais são
  citados só pelo código (18.41 manual, 18.47 planejado).
- **Testes:** `tests/etapa9-catalogo-textos.test.ts`.

## 82. Trava de produção na Focus NFe [Decisão do titular, 20/12/2026]

- **Regra.** A mesma liberação do SEFAZ direto (§79) vale para a Focus NFe: NF-e e NFC-e em produção pela Focus só
  com a liberação daquela filial, daquele modelo, daquela UF e daquele CNPJ. Sem liberação, o envio é recusado antes
  de qualquer chamada à Focus (`focusProductionRefusal` em `src/domain/fiscal/production-release.ts`, usada no envio
  e na inutilização em `src/domain/fiscal/service.ts`). A recusa fica no documento e na auditoria
  (`fiscal.document.production_refused` e `fiscal.numbers.disable_refused`).
- **Conferência antes de programar (só leitura).** Em 20/12/2026 a linha `[focus_producao]` do servidor de produção
  mostrou zero: nenhuma configuração, empresa, filial ou nota da Focus em produção. A trava não muda nada de quem já
  emite.
- **O que não muda.** Homologação pela Focus (nada é recusado lá). Cancelamento, carta de correção e consulta de nota
  já emitida. Nota que a Focus já recebeu: a consulta prévia de sempre vem antes da trava, então nada fica perdido.
  NFS-e fica fora (a liberação é só da NF-e e da NFC-e). Os textos do SEFAZ direto continuam iguais.
- **Liberação.** Mesma tela (Administração › Liberação da produção fiscal), só o administrador da plataforma. A filial
  pode usar o SEFAZ direto ou a Focus NFe. Teste de conexão: no SEFAZ direto, 107; na Focus, a Focus precisa aceitar a
  credencial da filial na hora (a Focus não devolve o 107 da SEFAZ). O registro guarda o caminho (`provider`).
- **Prova.** Vale por filial e modelo, qualquer que seja o provedor do teste: NF-e/NFC-e autorizada em homologação
  pela filial, pelo SEFAZ direto ou pela Focus (nota de simulação ou de produção não vale; chave com a UF, o CNPJ e o
  modelo da filial). Na Focus não há estado próprio do emissor: vale o ambiente do documento, que agora o emissor
  acerta para o ambiente em que a Focus de fato enviou. Da segunda filial da UF em diante, basta o teste (regra igual).
- **Ambiente do envio.** No envio pela Focus o documento grava `sentEnvironment` (o ambiente para onde a Focus de fato
  enviou). Só nota com esse campo em homologação vale como prova pela Focus; nota antiga da Focus (sem o campo) não
  serve, porque antes o documento podia guardar o ambiente do rascunho. Se o servidor trocar o endereço da Focus por
  variável (`FOCUSNFE_BASE_URL`), o ambiente é o do endereço: apontar para a produção da Focus conta como produção.
- **Santa Catarina.** A NFC-e em SC continua sem liberação possível (§79), então a NFC-e de produção pela Focus em SC
  fica recusada. A homologação em SC pela Focus não muda. Inutilização pela Focus só aceita NF-e ou NFC-e.
- **Primeira nota de produção.** O aviso ao administrador da plataforma (§79) vale também para a Focus, só para nota
  enviada de fato em produção depois desta trava (consulta de nota antiga não conta).
- **Ponto de atenção.** O token da Focus é diferente em homologação e em produção. Resolvido na etapa 11 (§83): a
  liberação testa as duas chaves.
- **Testes:** `tests/etapa10-focus-trava.test.ts` (Focus falsa: nenhuma chamada sai do teste).

## 83. Liberação pela Focus testa a chave de produção [Decisão do titular, 20/12/2026]

- **Regra.** Ao liberar uma filial e um modelo para produção pela Focus NFe, o sistema testa a chave de homologação
  (no endereço de homologação da Focus) e a chave de produção (no endereço de produção). Se a chave de produção faltar
  ou for recusada, a liberação não é concluída e a tela diz o motivo. Só a conferência da chave (consulta de uma
  referência que não existe): nenhuma nota é emitida.
- **Onde fica a chave de produção.** Campo novo e opcional "Focus NFe — variável da chave de produção" em Fiscal ›
  Configurações fiscais › Conexão e ambiente (`fiscal_configs.tokenRefProducao`): só o NOME da variável do servidor,
  com a mesma regra de nome da variável de sempre. Vazio: em produção vale a variável de sempre, exatamente como antes
  (`focusTokenRefFor` em `src/domain/fiscal/providers.ts`); aí o teste da liberação confere se ela vale na produção da
  Focus — a chave de homologação é recusada lá, e a liberação para.
- **Na tela, antes de liberar.** Sem chamar a Focus, a tela já mostra se a variável da chave falta, tem nome não
  permitido ou não está definida no servidor (condições "chave de homologação" e "chave de produção").
- **Registro.** O resultado dos dois testes fica na liberação (`fiscal_production_releases.focusKeyTests`: ambiente,
  aceita ou não, mensagem, código HTTP e hora — nunca a chave) e na auditoria. Recusa: auditoria
  `fiscal.production.release_refused` com o motivo.
- **Emissão.** Com a variável preenchida, a nota de produção pela Focus usa a chave de produção; as consultas de notas
  recebidas e de XML pela chave também. Homologação e SEFAZ direto não mudam.
- **Testes:** `tests/etapa11-focus-chave-producao.test.ts` (Focus falsa: nenhuma chamada sai do teste).

## 84. Pagamento simulado só em empresa de demonstração [Decisão do titular, 22/12/2026]

- **Problema.** A Loja virtual ainda não tem gateway de verdade. Numa empresa real, qualquer visitante podia clicar em
  "Simular pagamento aprovado" e o pedido ficava pago, com recebível no financeiro, sem dinheiro nenhum.
- **Regra.** Cobrança simulada só na empresa marcada como demonstração (`onlinePaymentStatus` em
  `src/domain/ecommerce/providers.ts`). Na empresa real sem gateway de verdade, o servidor recusa fechar o pedido, gerar
  cobrança, simular retorno de pagamento e simular crédito do banco. Os simuladores ficam proibidos na empresa real
  mesmo depois de ligar um gateway de verdade.
- **O que continua.** A loja real não sai do ar e a publicação não é bloqueada: vitrine, carrinho, cupom e entrega
  funcionam. No carrinho, o botão final é "Pedir pelo WhatsApp", com os itens, o cupom, a entrega e o total. Sem
  WhatsApp no cadastro, o cliente vê os contatos da loja. Esse caminho não grava pedido nem reserva estoque.
- **Pedido antigo com pagamento simulado em loja real.** Nada é apagado nem alterado. O cliente ainda cancela; a rotina
  de vencimento continua. As páginas do pedido avisam que nenhum valor foi cobrado pela internet.
- **Demonstração.** Igual a antes.
- **Conferência só de leitura.** Depois da publicação, cada servidor escreve a linha `[pagamento_simulado]`, só com
  números (`src/domain/maintenance/simulated-payment-census.ts`).
- **Testes:** `tests/fase0-pagamento-simulado.test.ts`.

## 85. Food, fase 1: cardápio, horários, pausa e prévia [Decisão do titular, 22/12/2026]

- **O que é.** Só a montagem do cardápio e a prévia. Ainda não há pedido, entrega nem pagamento (fases 2 e 3). Nasce
  desligado (`feature.cardapioFood`) e vale só para empresa de varejo.
- **Um cardápio, várias filiais.** Itens e preços são da empresa. Por filial: horário, pausa e o que ela vende. A tabela
  de preço já tem o campo da filial (hoje sempre vazio), e a leitura já prefere o preço da filial quando existir.
- **Tamanhos.** Cada tamanho tem o próprio preço. Sabor e adicional têm um preço geral e, se for diferente, o do tamanho.
- **Meio a meio.** A loja escolhe entre "sabor mais caro" (padrão) e "média dos sabores", no mesmo tamanho. A regra
  aparece para o cliente. A média arredonda meio centavo para cima. Até 4 sabores.
- **Quantidade da mesma opção.** Cada repetição conta: 2x bacon são 2 escolhas no mínimo e no máximo do grupo. Além do
  limite do grupo, cada opção tem o próprio limite.
- **Pausa × não vende.** Pausa é falta do momento (hoje, algumas horas ou até alguém voltar) e o item aparece como
  indisponível. "A filial não vende" tira o item do cardápio daquela filial.
- **"Hoje"** vai até o fim do expediente em curso, mesmo depois da meia-noite, no fuso da filial. A volta é calculada na
  leitura: não depende de rotina diária.
- **Adicional pausado** não pausa o item. Grupo obrigatório sem opção disponível tira o item do cardápio.
- **Sem horário** a filial aparece como "horário não definido", nunca como aberta. Dia especial da filial vale antes do geral.
- **Preço só no servidor.** A prévia manda as escolhas e recebe o preço de `quoteItem` (`src/domain/food/engine.ts`), a
  mesma conta que a loja vai usar na fase 2.
- **Produto do ERP** é obrigatório no item e opcional no tamanho e na opção (servirá para nota e estoque na fase 5).
- **Preço vazio.** Item ou tamanho sem preço próprio usa o preço do produto do ERP; com sabores, vale só o do sabor (não
  soma os dois). Tamanho que fica sem preço não é vendido.
- **Duas pessoas editando.** Quem salva por último com a tela antiga recebe aviso para recarregar; nada é desfeito.
- **Horário de categoria e de item** faz parte do cardápio único: quem monta o cardápio muda para todas as filiais.
- **Permissões.** "Montar cardápio" (`food.menu`) e "Pausar item" (`food.pause`, sem ver preço). Nenhum perfil existente
  as recebe sozinho. Nada é apagado, só desligado; criação, preço, pausa e volta ficam na auditoria.
- **Catálogo.** As unidades do Food ficam numa lista à parte (`plannedUnits`), não vendáveis, até o teste real.
- **Testes:** `tests/food-fase1.test.ts`.

## 86. Food, fase 2: pedidos — decisões aprovadas, ainda sem programar [Decisão do titular, 22/12/2026]

Programação só depois dos testes reais do pacote Varejo e de nova aprovação.

- **Aceite** em 10 minutos, ajustável por loja; depois disso o pedido expira sozinho. Sem tela aberta, o cardápio não
  recebe (tolerância de 2 minutos) e a loja é avisada.
- **Enviar para o caixa.** O pedido vira pré-venda com itens e preços calculados pelo sistema. O operador não muda item
  nem preço vindo do pedido; promoção do caixa não entra por cima; um pedido gera uma venda só. Loja sem Food: nada muda.
- **Pronto para o caixa.** O cardápio mostra, por item e tamanho, se está pronto ou o que falta: produto ligado, NCM e
  estoque. Item incompleto não pode ser colocado à venda.
- **Mudança depois do envio.** Pedido cancelado ou bebida retirada muda a pré-venda junto. Venda já cobrada: a tela
  orienta a fazer a troca ou o cancelamento no caixa.
- **Dependências da 14.36:** 14.01, 07.01 (traz 07.02 e a pré-venda) e 04.02 (NFC-e).
- **Recusa** exige motivo e o cliente vê o motivo. Na retirada, o final se chama "Não retirado".
- **Perto do fechamento** vale a hora em que o pedido chega ao sistema, no horário da loja.
- **Bebida alcoólica.** A loja marca o item, o cliente declara ter 18 anos ou mais e a tela lembra de conferir o documento.
- **Prazos.** Dados do pedido por 90 dias; telefones bloqueados por 180 dias; os dois com limpeza automática.
- **2A (retirada) e 2B (entrega).** A 2B só começa depois de a 2A funcionar em loja piloto e de o contador responder se a
  taxa pode sair como frete na NFC-e.

## 87. NFC-e: hora da nota guardada, contingência com QR Code, mercadoria que já saiu e inutilização [Decisão do titular, 22/12/2026]

- **Hora de emissão.** NFC-e que esperou para sair (fila manual, tarefa atrasada) ou foi recusada pelo atraso (704) leva a
  hora do envio. A hora da venda não muda; a hora anterior fica no histórico da nota. Nota já emitida em contingência
  off-line nunca tem a hora trocada, porque o cliente já recebeu o impresso.
- **Mercadoria vai sair: contingência com QR Code** (tpEmis 9), opção padrão ao ativar a contingência no SEFAZ direto
  (`fiscal_configs.contingencyQr`). A fila manual continua como segunda opção e avisa que o cliente está SEM nota válida.
  Nota que já estava na fila tem o botão "Emitir agora com QR Code". Nos outros provedores só existe a fila, com o aviso.
- A venda mostra e imprime a nota emitida em contingência com QR Code, inclusive na impressão automática.
- **Cancelar NFC-e** (na nota ou pela venda) pergunta se a mercadoria já saiu. Se saiu, o sistema recusa em qualquer prazo
  e orienta a devolução. Se não saiu, fica gravado quem declarou.
- **Inutilização** na BA, em SP e no AC: aviso na tela, sem bloquear o pedido, e teste A4 não exigido nesses estados (NF-e e
  NFC-e). Fonte oficial: NT 2023.002 v1.02, item 2.5. No Ceará continua valendo (Decreto 35.061/2022, art. 86).
- Devolução registrada antes de a SEFAZ autorizar a NFC-e: o rascunho da nota de entrada nasce quando ela é autorizada.
- Nota com QR Code recusada depois, com a mercadoria na rua: não pode ser descartada; corrige e reenvia com a mesma chave.
- Testes: `tests/nfce-hora-saida.test.ts` e `tests/nfce-contingencia-qr.test.ts`.

## 88. IBS e CBS: alíquota por data, nota de serviço e fim do PIS/COFINS [Parte 1 aprovada pelo titular, 22/12/2026]

- **Tudo desligado.** Só age na empresa que ligou o recurso `reformaTributaria` E marcou a adesão, na data de início.
- **A data manda.** NF-e, NFC-e e CT-e: data de emissão. Nota de serviço: competência. Até 31/12/2026, nada muda (alíquotas
  de teste do grupo tributário). Nota montada em 2026 e emitida em 2027 é ajustada antes do envio e isso fica no histórico.
- **Alíquotas de 2027** (tabela da plataforma, tela "Alíquotas do IBS e da CBS", permissão `fiscal.reform_rates`, auditada):
  IBS 0,05% + 0,05% (LC 214/2025, art. 344); CBS 10,4% = 10,5% (Resolução do Senado 61/2026, art. 1º) menos 0,1 ponto (LC
  214/2025, art. 347). Nenhum ato escreve "10,4%". A resolução vale para 2027: a tabela avisa 60 dias antes do fim. Sem linha
  nova, a última continua valendo, para as lojas não pararem.
- **PIS/COFINS** (LC 214/2025, art. 542): em nota de 2027 da empresa com adesão, não são calculados nem retidos. O item leva o
  CST 08, sem valores [hipótese a validar com o contador e em homologação: não há orientação oficial do CST; a NT 2025.002
  dispensa os grupos e a Focus NFe ainda exige o CST]. Sem adesão, o cálculo continua como está.
- **Item sem classificação.** O item só deixa de levar PIS/COFINS quando leva o IBS/CBS no lugar. Sem CST/cClassTrib, sai como na
  empresa sem adesão, com aviso. Rascunho montado antes da adesão busca a classificação no produto e no grupo ao ser enviado.
- **Nota já assinada** ou enviada sem resposta confirmada não é recalculada: o que vale é a cópia que será reenviada.
- **Virada do ano:** NF-e e NFC-e usam a data no fuso da UF da filial, a mesma do XML.
- **EFD-Contribuições:** nota de serviço de 2027 com IBS/CBS entra com CST 08, sem base nem valor [hipótese a validar com o contador].
- **Nota de serviço.** NBS, indicador da operação, CST e cClassTrib no cadastro do serviço (`products.nbsCode`, `serviceIndOp`,
  `ibsCbsCst`, `cClassTrib`), copiados para a nota. Padrão nacional: vai só a classificação; o sistema nacional calcula.
  Padrão municipal: o ERP envia base (serviço − desconto − ISS), alíquotas e valores; a aceitação depende da prefeitura.
- **Falta de código.** Em 2026 não segura a nota. Com competência ou emissão de 2027, a nota fica pendente com o que falta.
  Se o cadastro do serviço for preenchido depois, basta transmitir de novo: a nota busca os códigos de lá.
- **Ainda não feito:** grupo próprio do Simples na NF-e/NFC-e (exigido a partir de 01/03/2027) e os campos do Simples do leiaute
  1.02 da NFS-e; destinatário diferente do tomador; CST com diferimento ou crédito; alíquota reduzida no padrão municipal;
  total da nota com IBS/CBS (vNFTot, exigido a partir de 26/04/2027).
- **Aviso às empresas.** Pronto e desligado. Quando a plataforma liga, aparece só na tela da nota de serviço, na filial que
  emite em produção e não está pronta, com a lista do que falta. Não bloqueia.
- Testes: `tests/reforma-2027.test.ts`.

## 89. Cancelamento fora do prazo da nota e limite da NFC-e no Ceará [Parte 2 aprovada pelo titular, 22/12/2026]

- **Cancelar venda com a nota fora do prazo** (NFC-e e NF-e, pelo prazo configurado na empresa): o servidor recusa. A tela
  troca o botão por "Cancelar por devolução", que abre a devolução com todos os produtos marcados e estorno pela forma
  original. Prazo que vence com a tela aberta: a confirmação leva para a mesma devolução.
- Ninguém fica sem saída: sem a permissão de devolução, a tela diz quem chamar; empresa sem a unidade de devoluções continua
  cancelando a venda como antes, com o aviso de que a nota segue valendo na SEFAZ.
- **NFC-e acima de R$ 10.000,00 no Ceará:** proibida. Decreto CE 35.061/2022, art. 81 (manda aplicar os arts. 72 e 73 à
  NFC-e) e art. 73, III ("operações ou prestações com valor superior a R$ 10.000,00", hipótese de NF-e modelo 55). O Decreto
  36.729/2025 revogou só o parágrafo único do art. 81. A tela de pagamento só abre as formas de pagamento depois de escolher
  "Emitir NF-e nesta venda", com cliente cadastrado, CPF ou CNPJ e endereço. O servidor confere de novo.
- **Exatamente R$ 10.000,00 no Ceará:** NFC-e com CPF ou CNPJ (Ajuste SINIEF 19/2016). Nos outros estados nada mudou.
- A NF-e sai sozinha, com a mesma referência da emissão manual (`nfe-sale-<venda>`), e a venda acompanha a situação dela
  (`sales.noteModel = "nfe"`). Cliente de outro estado, ou nota que soma mais que a venda por IPI ou ST: nasce em rascunho,
  com aviso ao Fiscal. O sistema só emite como interestadual para cliente de outro estado; venda de balcão tratada como
  interna ainda não existe. O cancelamento também pergunta se a mercadoria já saiu.
- NF-e desligada, unidade não habilitada ou não liberada em produção (com a NFC-e liberada): o pagamento não abre e a tela
  diz o que falta.
- Venda feita sem internet já aconteceu: entra normalmente e a nota preparada é a NF-e, nunca a NFC-e.
- Desmarcar "Emitir NFC-e" continua existindo e deixa a venda "Sem documento fiscal"; desde a §93, com permissão e motivo.
- Outros casos em que o art. 73 proíbe a NFC-e no Ceará, ainda sem bloqueio: veículos com licenciamento, venda a órgão
  público e venda interestadual.
- Banco: coluna opcional `noteModel` em `carts` e `sales`. Testes: `tests/bloqueios-nota.test.ts`.

## 90. Prova temporária da maquininha do Mercado Pago [Parte 3, tela aprovada pelo titular, 23/12/2026]

- Tela Administração › Prova da maquininha, só do administrador da plataforma (`platform.point_proof`). Serve para saber, com
  pagamentos reais de R$ 1 a R$ 10, se voltam ao ERP o código da autorização (no Pix, o `endToEndId`) e o terminal. **Não é a
  integração:** não cria venda, título nem nota. Sai do sistema depois da prova.
- Ao terminar a prova: renovar a credencial no Mercado Pago e apagar a variável do servidor (Vercel), nesta ordem. As duas coisas.
- Desligada enquanto a variável `PROVA_POINT_ACCESS_TOKEN` não existir no servidor. O nome fica fora dos prefixos da Central de
  integrações: nenhuma empresa consegue usar essa credencial.
- Uma cobrança por vez, também entre abas e servidores. Envio sem resposta é repetido com a mesma referência, por até 12 h, para
  não duplicar; um reenvio recusado não encerra a cobrança (o primeiro pode ter chegado). Sem resultado certo, a pessoa confere no
  Mercado Pago e encerra à mão.
- Pix pago pelo próprio Mercado Pago e sem `endToEndId` não vale como prova: repete-se pelo aplicativo de outro banco.
- Guarda só dados da operação; nada do pagador ou do titular do cartão é lido ou gravado. O histórico fica na empresa da
  plataforma. A resposta completa não é guardada nem vai ao registro do servidor, só os nomes dos campos técnicos.
- O CNPJ da operadora não vem na API: usa-se o do rodapé oficial do Mercado Pago, a conferir no comprovante.
- Aprovada se os códigos chegam nas três formas (crédito, débito e Pix) e batem com o comprovante. Código:
  `src/domain/payments/point-proof.ts`. Testes: `tests/prova-maquininha.test.ts`.

## 91. CPF ou CNPJ a partir de R$ 10.000, e NFC-e sempre com devoluções [Decisão do titular, 23/12/2026]

- **NFC-e a partir de R$ 10.000,00, em todos os estados:** só com CPF ou CNPJ (Ajuste SINIEF 19/2016). O pagamento não abre
  sem ele e o servidor confere de novo. Documento de estrangeiro ainda não é aceito nesse caso. No Ceará, acima de
  R$ 10.000,00, continua valendo a NF-e (§89). Só vale para filial que emite NFC-e. Venda feita sem internet entra
  normalmente. Substitui, na §89, "Nos outros estados nada mudou".
- **A 04.02 exige a 08.04** no catálogo (2.8.25). Como a 08.04 é da Frente de caixa, a 04.02 passa a exigir também a 07.01.
- **Empresa que já tem a 04.02 sem a 08.04:** nada liga nem desliga sozinho, nem quando chega uma licença nova
  sem a 08.04 ou na volta de uma suspensão. O Interos recebe só um aviso para incluir a 08.04. Empresa nova sem a 08.04 é recusada.
- **Nota fora do prazo sem a 08.04:** a venda não é cancelada. A tela explica e manda chamar o administrador da empresa, que
  pede a ativação ao suporte. Substitui, na §89, "empresa sem a unidade de devoluções continua cancelando".
- **NF-e (04.01):** não passa a exigir a 08.04, porque isso obrigaria a Frente de caixa em quem só tem NF-e ou loja virtual.
- **Depois do teste da loja piloto:** bloquear NFC-e para veículo, órgão público e venda para outro estado.
- Testes: `tests/nfce-identificacao-devolucoes.test.ts`.

## 92. Empresa nova sempre com controle de módulos [Decisão do titular, 23/12/2026]

- **Vale só para empresa nova.** Nenhuma empresa que já existe muda. A API do Interos não muda.
- **Administração › Empresas:** a escolha dos módulos é obrigatória e nada vem marcado. Marcar um módulo marca o que ele exige;
  desmarcar tira o que depende dele. O servidor confere de novo.
- **"Sem controle":** só o administrador da plataforma, com motivo de ao menos 10 caracteres. Quem, quando e por quê ficam no
  histórico da empresa e no de módulos.
- **Rede de certificação:** parceiro ou escritório novo nasce com controle e com os módulos do tipo dele. Escritório que já
  existia e é só vinculado não é tocado.
- **Criação que para no meio:** empresa e controle são gravados juntos, sem nenhum módulo ("versão 0": só administração e
  usuários). Escolher os módulos é a última etapa da tela e da rede. A rotina diária não libera nada nessa empresa.
- **Retomar sem duplicar:** repetir o cadastro com o mesmo CNPJ (ou a mesma razão social, sem CNPJ). Na tela, só quem começou ou o
  administrador da plataforma; na rede, na mesma posição e com o mesmo e-mail de convite; pelo Interos, a mesma conta. Antes, a
  criação do Interos que caía logo no início era recusada para sempre como "CNPJ em uso".
- **Empresa pela metade** não entra no modo piloto nem gera código de vínculo até a criação terminar. Empresa antiga, de criação que
  caiu antes desta regra, nunca é assumida pela retomada do Interos.
- **Fora desta regra:** a primeira empresa, criada na instalação de um ERP vazio, e os dados de demonstração.
- Banco: nenhuma tabela ou coluna nova. Testes: `tests/criacao-empresa-controle.test.ts`.

## 93. Vender sem emitir a NFC-e [Decisão do titular, 23/12/2026]

- **Quando vale:** só na loja que emite NFC-e (módulo ligado e NFC-e não desligada na configuração fiscal). Nas outras, nada muda.
- **Permissão nova** "Vender sem emitir a NFC-e" (`sale.no_note`). Empresa nova: os perfis Administrador e Gerente já nascem com ela;
  o de Caixa, não. Empresa que já existe: nenhum perfil a recebe sozinho e, como só se concede o que se tem, a primeira liberação é
  feita pelo administrador da plataforma.
- **No pagamento**, com "Emitir NFC-e" desmarcada, o motivo é obrigatório (ao menos 5 letras), também para quem tem a permissão.
  Quem não tem chama um responsável, que digita login e senha ali mesmo. O servidor confere de novo.
- **Registro:** operador, responsável, hora, venda e motivo, na venda e na auditoria (`sale.no_note`). Senha nunca é gravada.
- **Relatório "Vendas sem nota"** (Histórico de vendas e Central de relatórios): por loja e por operador, com CSV e planilha. Separa
  "Desmarcada no caixa", "Nota não autorizada" (erro, recusa ou em andamento) e "Sem emissão de nota" (loja sem NFC-e ou venda
  anterior a esta regra). Venda cancelada não entra. Se uma NF-e da venda for autorizada depois, ela deixa a lista; o motivo fica na venda.
- Banco: três colunas novas e vazias em `sales`. Catálogo 2.8.26-proposta. Testes: `tests/venda-sem-nota.test.ts`.

## §94 — Liberar a venda sem NFC-e: administrador da empresa (24/12/2026)

- **Quem libera:** quem administra usuários na empresa (Administração › Editar e "Gerenciar usuários e perfis"), mesmo sem ter a
  permissão. Vale só para `sale.no_note` (`MANUAL_RELEASE_ACTIONS`); as outras seguem "só concede o que tem".
- **Onde:** no perfil de acesso, em Administração › Usuários e permissões › Perfis. Vale para todos os usuários daquele perfil naquela
  empresa; a tela mostra os nomes e pede confirmação. Para liberar a uma pessoa só, duplicar o perfil e atribuir a cópia a ela.
- **Ninguém recebe sozinho:** empresa criada a partir de agora nasce sem a permissão em todos os perfis, inclusive Administrador e
  Gerente (muda o que o §93 dizia). Empresa que já existe não muda. O administrador da plataforma continua podendo tudo.
- **Histórico:** `permission.release` e `permission.revoke`, com quem fez, o perfil e o nome de cada pessoa, ao mudar o perfil e
  também ao dar, trocar ou tirar o perfil de alguém. Aparece no perfil e no usuário.
- **Retirada:** a qualquer momento, desmarcando no perfil ou trocando o perfil da pessoa; vale na próxima ação dela.
