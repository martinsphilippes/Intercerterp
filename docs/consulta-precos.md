# Consulta de preços em loja (unidade 46.11)

Terminal de autoatendimento: o cliente aproxima o produto do leitor (ou da câmera) e vê o preço que o caixa vai
cobrar. Funciona em tablet, celular ou computador com navegador; nenhum programa é instalado.

## Como usar

1. **Administração → Terminais → Consulta de preços** (permissão própria `pricecheck.manage`, que o perfil
   Administrador já tem). Escolha a filial, dê um nome (ex.: “Consulta — corredor 3”) e clique em **Cadastrar e gerar código**.
2. O sistema mostra um **código de 8 letras e números** (ex.: `ABCD-2345`). Ele vale **10 minutos** e **uma vez só**.
   Não fica guardado: se perder, use **Gerar novo código**.
3. No aparelho, abra o endereço do ERP com **/consulta-precos** no final e digite o código. Pronto: o aparelho fica
   ligado àquela filial.
4. Toque na tela uma vez para ficar em **tela cheia**. A tela não apaga sozinha (quando o navegador permite) e volta à
   espera depois de alguns segundos sem leitura.

Leitor: qualquer leitor USB ou Bluetooth em **modo teclado** (o comum) funciona sem configuração. Sem leitor, o botão
**Usar a câmera** lê o código de barras pela câmera, nos navegadores que oferecem leitura de código de barras
(Chrome no Android, por exemplo). O código também pode ser digitado.

**Configurar a tela (por filial):** nome na tela de espera, até 5 mensagens que se revezam na espera, tempo de volta à espera (5 a 60
s) e se mostra **disponibilidade** — desligada (padrão) ou simples: “Disponível” / “Consulte um vendedor”. Quantidade
em estoque **nunca** aparece.

**Gerenciar:** lista com situação (aguardando código, código vencido, ativo, revogado), **visto por último** e número
de consultas. **Revogar** corta o aparelho na hora (na próxima consulta ele volta para a tela de código). Tudo fica
na auditoria: criar, gerar código, renomear, configurar, parear e revogar.

## O que aparece

- Nome, foto (quando o produto tem imagem), unidade e **preço de varejo**.
- **Promoção vigente**: preço “de … por …”, nome e validade.
- **Atacado / quantidade**: “a partir de 12 un: R$ 23,90 cada”; “Leve 3, pague 2: R$ 59,80 no total”.
- **Etiqueta de balança** (código começando com 2): produto, preço por kg, peso e total da etiqueta — mesma leitura do
  PDV.
- Código desconhecido: “Produto não encontrado. Procure um vendedor ou confira o código.”
- **Nunca**: quantidade em estoque, custo, margem, fornecedor.

## Regra de ouro: consulta = PDV

O preço exibido é **exatamente** o que o PDV cobraria de um cliente **não identificado**, naquela filial e naquele
momento. Não existe cálculo próprio da consulta:

- a base (tabela padrão da filial, promoções vigentes e relógio) vem de `pdvPriceBasis` (`src/domain/sale-pricing.ts`),
  que o próprio PDV passou a usar em `prepareSale` — mesmo código, mesmo resultado;
- o preço é calculado por `priceSale`, a mesma função da venda; cada oferta por quantidade é conferida chamando o PDV
  naquela quantidade (só aparece se for essa regra que o caixa aplicaria);
- a leitura do código (código de barras, código do item, códigos extras, GTIN do produto, etiqueta de balança) é a do
  PDV, extraída para `findSkusByCode` (`src/domain/sku-lookup.ts`) e usada pelos dois;
- produto sem preço vigente ou fora do PDV: “Preço não disponível…” (o caixa também não venderia).

Testes automáticos comparam consulta e PDV (`prepareSale`) em: varejo, atacado, promoção percentual com validade,
leve 3 pague 2, promoção vencida e de outra filial, preço específico da filial com vigência (inclusive vigência futura),
etiqueta de balança e várias quantidades (`tests/price-check.test.ts`).

## Segurança

- **Código de pareamento**: 8 caracteres de um alfabeto sem letras ambíguas (≈ 2 × 10¹¹ combinações), uso único,
  vence em 10 minutos; no banco fica só o **hash**. Até 10 tentativas por minuto por origem e 300 no total; duas tentativas simultâneas com o mesmo código: só uma pareia. Com o módulo desligado, o pareamento é recusado sem gastar o código.
- **Token do aparelho**: 32 bytes aleatórios, só no **cookie httpOnly** (SameSite strict, seguro em HTTPS, 1 ano); no
  banco fica só o **hash**. Nunca aparece em tela, log ou auditoria.
- O token **só consulta preços da filial do aparelho**: a rota pública não abre nenhuma outra parte do ERP (o aparelho
  não tem usuário nem sessão do ERP). Imagens: só arquivos que são imagem de produto da empresa do aparelho.
- **Limite**: 60 consultas por minuto por aparelho. Contador de consultas e “visto por último” por aparelho.
- Módulo desligado na empresa (catálogo de módulos) ou empresa inativa: a tela mostra “indisponível” e a API recusa.
- Respostas da API sem cache (`no-store`); página com `noindex`.

## Peças

| Peça | Arquivo |
|---|---|
| Regras (pareamento, consulta, limites, configuração) | `src/domain/price-check.ts` |
| Leitura de código compartilhada com o PDV | `src/domain/sku-lookup.ts` |
| Base de preço do PDV compartilhada | `pdvPriceBasis` em `src/domain/sale-pricing.ts` |
| Tela do aparelho (pública) | `src/app/consulta-precos/` |
| API do aparelho | `src/app/api/consulta-precos/` (`parear`, `consulta`, `sair`, `imagem/[id]`) |
| Administração | `src/app/(app)/administracao/terminais/consulta-precos/` |
| Rotina diária de limpeza dos limites | `pricecheck.maintenance` (`src/domain/routines/price-check.ts`) |
| Tabelas | `price_check_devices` (aparelhos, só hashes) e `price_check_rate` (janelas de limite, efêmera) |
| Testes | `tests/price-check.test.ts` |

## Catálogo de módulos

- v1: `vendas.consulta_precos` (função opcional do varejo, depende de `cadastros.produtos`).
- v2: unidade **46.11** passa de PLAN para **EXT** (existe, ainda sem teste real), comercial **ADD_ON**, requer
  **01.04**, só para empresas do tipo `retail`. **Não vendável** até o teste em aparelho real (versão
  `2.1.0-proposta`). Nenhuma unidade é marcada como operacional (OP) antes desse teste.

## Leitores dedicados (Gertec e similares)

Terminais de consulta dedicados (ex.: Gertec com protocolo próprio) **não** são atendidos por esta versão: eles não têm
navegador. O caminho previsto é o **conector local** (mesmo modelo do conector de periféricos, `docs/integracoes.md`):
um programa na rede da loja recebe o código do terminal, chama `GET /api/consulta-precos/consulta?codigo=…` com o
token de um aparelho pareado e devolve nome e preço no formato do terminal. Só documentado; não implementado.

## Teste em aparelho real (pendente)

Roteiro em `docs/validacao.md` (Consulta de preços). Depende do titular: um tablet ou celular e um leitor (USB ou
Bluetooth em modo teclado) — `docs/pendencias-externas.md` item 22.
