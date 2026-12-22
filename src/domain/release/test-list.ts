/**
 * Lista do teste final, corrigida e inteira (etapa 10, pedido do titular de 20/12/2026). SÓ TEXTO: a tela
 * Administração › Teste real mostra esta lista para o titular seguir no dia do teste. Nada aqui marca teste como
 * aprovado nem muda o catálogo: o resultado de cada teste continua sendo informado pelo titular e publicado em PR.
 *
 * Origem: lista da etapa 8 (blocos A a G, com o F6), com as linhas novas da etapa 9 e sem o A6 (04.07 aprovado junto
 * com o A1). Ordem recomendada: blocos sem NFC-e primeiro, o C2 antes da NFC-e e os testes da NFC-e (A13 a A17) por
 * último, com a loja fechada.
 */

export interface TestStep {
  /** código do teste na lista (ex.: "A1") */
  code: string;
  title: string;
  /** itens do catálogo que o teste libera (ou ajuda a liberar) */
  releases: string[];
  /** o que fazer, na ordem */
  todo: string[];
  /** o que deve aparecer para o teste passar */
  expect: string[];
  /** avisos e limites conhecidos */
  notes?: string[];
}

export interface TestBlock {
  key: string;
  title: string;
  /** preparo, uma vez só, antes dos testes do bloco */
  setup?: string[];
  warnings?: string[];
  steps: TestStep[];
  /** o que vira depois do bloco aprovado */
  outcome?: string;
}

/** O que providenciar antes do dia do teste (nada pelo chat). */
export const TEST_PREREQUISITES: Array<{ title: string; items: string[] }> = [
  {
    title: "Certificado e fiscal",
    items: [
      "Certificado A1 (.pfx) do CNPJ da loja e a senha. A loja digita em Fiscal › Configurações fiscais › aba “Certificado digital”. Nunca pelo chat.",
      "Inscrição estadual liberada para NF-e e NFC-e. O contador confirma.",
      "CSC: não precisa. O QR Code da NFC-e é versão 3, sem CSC, em homologação e em produção. Só se o estado recusar a versão 3 é que a filial marca “QR Code versão 2” e grava o CSC de produção.",
      "A UF da loja.",
    ],
  },
  {
    title: "Conta Mercado Pago da loja",
    items: [
      "Conta da loja com chave Pix.",
      "Credencial de produção (“Access Token”), no painel de desenvolvedor do Mercado Pago, em “Suas integrações”. A loja cola em Financeiro › Pix.",
      "Segredo dos avisos: tela “Webhooks” da mesma integração.",
      "A chave Pix ou o QR Code fixo da loja impresso, para o teste do “Pix a conferir”.",
    ],
  },
  {
    title: "Impressora térmica e computador do caixa",
    items: [
      "Térmica de 80 mm instalada no computador do caixa, como impressora padrão do Windows (ex.: Epson TM-T20, Elgin i9, Bematech MP-4200 TH). Nenhuma marca foi testada ainda.",
      "No driver da impressora: papel de 80 mm. 58 mm não é recomendado (o recibo do navegador é fixo em 80 mm).",
      "Google Chrome com o atalho de impressão direta (--kiosk-printing). O passo a passo está na ajuda da tela Administração › Terminais.",
    ],
  },
  {
    title: "Internet reserva",
    items: ["Loja com NFC-e precisa de internet reserva (chip ou roteador 4G): com a NFC-e, o caixa não vende sem internet."],
  },
  {
    title: "Balança",
    items: [
      "Toledo com o programa MGV (linha Prix), arquivo ITENSMGV.TXT; ou Filizola com o programa dela, arquivo CADTXT.TXT. Outras marcas não são atendidas.",
      "Etiqueta com código de barras de 13 dígitos começando com 2.",
    ],
  },
  {
    title: "Aparelho de consulta de preços",
    items: ["Tablet Android com Chrome e um leitor USB ou Bluetooth “modo teclado” (ou computador com navegador). Terminal dedicado sem navegador não é atendido."],
  },
  {
    title: "Celulares e tablet",
    items: ["Um Android com Chrome.", "Um iPhone com iOS 16.4 ou mais novo, com Safari.", "Um tablet (pode ser o da consulta de preços).", "Uma maquininha de cartão avulsa, de qualquer marca."],
  },
  {
    title: "Transporte (MDF-e, CT-e, CIOT)",
    items: ["RNTRC da empresa.", "Um veículo (placa, RENAVAM, tara) e um motorista (nome e CPF).", "Resposta da ANTT para o CIOT."],
  },
  {
    title: "Notas recebidas",
    items: [
      "Avisar o contador antes do bloco G. Se o sistema dele também consulta as notas do CNPJ, os dois dividem o limite da SEFAZ.",
      "Escolher UMA nota de compra de verdade, que a loja reconhece.",
    ],
  },
  {
    title: "Dados de teste na loja",
    items: ["2 produtos com NCM de 8 dígitos.", "1 cliente com CPF e endereço completo.", "1 produto vendido por quilo.", "1 kit."],
  },
];

export const TEST_BLOCKS: TestBlock[] = [
  {
    key: "A",
    title: "Bloco A — Certificado A1: NF-e, MDF-e, CT-e e CIOT (homologação, sem valor fiscal)",
    setup: [
      "Escolha a filial piloto no topo da tela.",
      "Fiscal › Configurações fiscais › aba “Certificado digital”: arquivo, senha, “Ler e salvar certificado”.",
      "Aba “Conexão e ambiente”: Provedor “SEFAZ direto (sem custo de provedor)”, Ambiente “Homologação (testes)”, “Salvar conexão”. Depois “Testar conexão agora”: deve aparecer o código 107.",
      "Aba “NF-e, NFC-e e NFS-e”: marque só “Habilitar NF-e (modelo 55)”. Deixe a NFC-e desmarcada até o fim da lista.",
      "Administração › Parâmetros › Recursos, ligue: “NF-e complementar e de ajuste a partir da nota autorizada”, “Remessas e controle de retorno”, “Naturezas de operação cadastradas”, “Combos na nota fiscal em componentes”, “Monitor de contingência da NFC-e”.",
    ],
    steps: [
      {
        code: "A1",
        title: "NF-e normal",
        releases: ["04.01", "04.07"],
        todo: ["Fiscal › NF-e › “Emitir NF-e”. Preencha e clique “Validar e transmitir”."],
        expect: ["Situação “Autorizado”, com chave e protocolo.", "O DANFE sai com “EMITIDA EM HOMOLOGAÇÃO — SEM VALOR FISCAL”."],
        notes: [
          "O 04.07 (transferência entre filiais) é aprovado junto com o A1, sem teste próprio. Ressalva: a primeira loja com duas filiais faz uma transferência em homologação antes de usar.",
          "Esta nota também serve de prova para liberar a produção da NF-e da primeira filial da UF (liberação feita pelo administrador da plataforma, fora desta lista).",
        ],
      },
      {
        code: "A2",
        title: "Carta de correção",
        releases: ["04.01"],
        todo: ["Na nota: “Carta de correção”, escreva o texto, “Registrar CC-e”."],
        expect: ["A carta aparece em “Cartas de correção registradas”."],
      },
      {
        code: "A3",
        title: "Cancelamento da NF-e (prazo: 24 horas)",
        releases: ["04.01"],
        todo: ["Na nota: “Cancelar”, justificativa, “Solicitar cancelamento”."],
        expect: ["Situação “Cancelado”."],
      },
      {
        code: "A4",
        title: "Inutilização",
        releases: ["04.01"],
        todo: ["Fiscal › NF-e › “Inutilizar numeração”. Escolha números não usados."],
        expect: ["Aparece “Inutilização homologada”."],
        notes: [
          "Na Bahia, em São Paulo e no Acre este teste não é exigido: o pedido acabou em novembro de 2026, na NF-e e na NFC-e (Nota Técnica 2023.002 v1.02, item 2.5). Lá o 04.01 é liberado sem o A4.",
          "Nos outros estados, inclusive no Ceará, o teste continua valendo.",
        ],
      },
      {
        code: "A5",
        title: "Devolução a fornecedor",
        releases: ["04.06"],
        todo: ["Compras › Recebimentos, um recebimento confirmado, “Devolver ao fornecedor”, transmitir."],
        expect: ["Situação “Autorizado”."],
      },
      {
        code: "A7",
        title: "Remessa",
        releases: ["04.08"],
        todo: ["Fiscal › Remessas › “Conserto ou reparo”, transmitir.", "Depois, “Registrar retorno”."],
        expect: ["A nota aparece na lista de remessas e o retorno fica registrado."],
      },
      {
        code: "A8",
        title: "NF-e complementar e de ajuste",
        releases: ["04.15", "04.16"],
        todo: ["Numa NF-e autorizada: “Criar NF-e complementar”, transmitir.", "Depois “Criar NF-e de ajuste”, transmitir."],
        expect: ["As duas ficam “Autorizado”."],
      },
      {
        code: "A9",
        title: "Combo na NF-e",
        releases: ["09.09"],
        todo: ["No kit: aba “Componentes” › “Composição avançada” › “Combo na nota fiscal”.", "Emita uma NF-e com o kit."],
        expect: ["A nota traz cada componente com o seu NCM.", "O total bate."],
      },
      {
        code: "A10",
        title: "MDF-e (cancelamento: 24 horas)",
        releases: ["04.05"],
        todo: [
          "Siga o roteiro de 9 passos em docs/validacao.md, seção 6.",
          "Resumo: cadastrar veículo e motorista, montar com uma NF-e de homologação, emitir, ler o QR Code, incluir motorista, encerrar, emitir outro e cancelar.",
        ],
        expect: ["Cada passo do roteiro com a situação esperada (autorizado, encerrado, cancelado)."],
      },
      {
        code: "A11",
        title: "CT-e (cancelamento: 168 horas)",
        releases: ["04.04"],
        todo: ["Roteiro de 8 passos no mesmo documento.", "Resumo: RNTRC, emitir com uma NF-e, imprimir o DACTE, emitir outro e cancelar."],
        expect: ["CT-e autorizado, DACTE impresso e o segundo CT-e cancelado."],
      },
      {
        code: "A12",
        title: "CIOT (cancelamento: 24 horas)",
        releases: ["04.27"],
        todo: ["Só depois da resposta da ANTT. Roteiro de 10 passos no mesmo documento."],
        expect: ["Cada passo do roteiro com a situação esperada."],
      },
    ],
    outcome: "A1 a A9: 04.01 vira OP e vendável; 04.06, 04.07, 04.08, 04.15 e 04.16 viram OP. A10: 04.05. A11: 04.04. A12: 04.27.",
  },
  {
    key: "B",
    title: "Bloco B — Conta Mercado Pago (dinheiro de verdade)",
    warnings: ["Com o “Pix integrado” ligado, o caixa só lança Pix à mão com a senha de um gerente. Isso muda a rotina da loja: teste fora do horário ou avise a equipe."],
    setup: [
      "Parâmetros › Recursos, no escopo “Empresa”: ligue “Pix integrado”, “Cobrança Pix de títulos” e “Conciliação Pix”.",
      "Financeiro › Pix: cole a credencial e o segredo. Em “Vale para”, escolha “Toda a empresa”. “Gravar cifrado”.",
      "“Criar endereço dos avisos”. Copie o endereço para os Webhooks do Mercado Pago, evento “Pagamentos”.",
      "Financeiro › Cadastros › “Meios de pagamento”: um meio Pix com conta.",
    ],
    steps: [
      {
        code: "B1",
        title: "Pix no caixa",
        releases: ["07.13", "19.10"],
        todo: [
          "No PDV, faça uma venda. No pagamento, escolha Pix. Em “Valor da cobrança”, ponha R$ 0,01 e pague o resto em dinheiro.",
          "“Gerar cobrança Pix”. Pague com o aplicativo de um banco pessoal, não com a conta da loja.",
          "“Aplicar Pix confirmado” e conclua.",
        ],
        expect: ["Em segundos o Pix confirma sozinho."],
        notes: ["Se o Mercado Pago recusar R$ 0,01, use R$ 1,00."],
      },
      {
        code: "B2",
        title: "Devolver o Pix",
        releases: ["07.13"],
        todo: ["Vendas, abra a venda do B1, “Cancelar venda”, com motivo. Faça no mesmo dia; a conta precisa ter saldo."],
        expect: ["O Pix fica “Estornado” e o dinheiro volta ao pagador."],
        notes: ["Se falhar: devolva pelo aplicativo do Mercado Pago."],
      },
      {
        code: "B3",
        title: "Cobrança Pix de título",
        releases: ["18.06"],
        todo: ["Financeiro › Contas a receber, um título de R$ 0,01. No cartão “Cobrança Pix”, “Gerar cobrança Pix”. Pague."],
        expect: ["O título é baixado sozinho, uma vez só."],
        notes: ["Devolução: pelo aplicativo do Mercado Pago."],
      },
      {
        code: "B4",
        title: "Conciliação Pix",
        releases: ["18.12"],
        todo: ["Financeiro › Pix, cartão “Conciliação Pix”, “Filtrar”.", "“Consultar pendentes no provedor”."],
        expect: ["Os Pix do B1 e do B3 aparecem com a situação certa, sem repetição."],
        notes: ["A parte “Pix de venda sem internet” é testada no C2."],
      },
    ],
    outcome: "Com B1 a B4 aprovados: 07.13, 18.06, 18.12 e 19.10 viram OP, e o 36.04 (Pix) vira unidade vendável.",
  },
  {
    key: "C",
    title: "Bloco C — Impressora térmica e caixa sem internet (antes da NFC-e)",
    steps: [
      {
        code: "C1",
        title: "Impressora térmica (partes a, b e c)",
        releases: ["23.01"],
        todo: [
          "a) Administração › Terminais, abra o terminal. “Impressora de cupom”: “Navegador (diálogo de impressão do sistema)”. Largura: 80 mm. “Imprimir página de teste”.",
          "b) Abra o caixa pelo atalho de impressão direta. Repita a página de teste.",
          "c) Faça uma venda com “Imprimir recibo ao concluir”.",
        ],
        expect: ["a) Largura, acentos e corte certos.", "b) A página sai direto, sem janela.", "c) O recibo sai sozinho, em 80 mm, sem clique."],
        notes: [
          "As partes d e e (DANFE da NFC-e) são feitas junto com o A13, no fim da lista.",
          "O programa do conector local não existe (23.17, planejado). O ERP não abre a gaveta: use a opção de gaveta do driver da impressora.",
        ],
      },
      {
        code: "C2",
        title: "PDV sem internet e “Pix a conferir”",
        releases: ["07.18"],
        todo: [
          "Faça ANTES de ligar a NFC-e: a filial precisa estar com a NFC-e desmarcada. Não use janela anônima.",
          "Preparo: “Pix integrado” ligado (bloco B). PDV › “PDV sem internet” › “Ligar nesta filial”. No cartão “Pix sem internet (Pix a conferir)”, ponha o “Valor máximo por venda” (ex.: R$ 50,00) e clique “Ligar o Pix sem internet”. Abra o caixa e clique “Preparar este caixa”.",
          "Desligue a internet. Venda 5 vezes: 1) dinheiro com troco; 2) cartão com NSU; 3) um item de balança; 4) Pix de R$ 1,00, pago de verdade na chave da loja; 5) Pix acima do valor máximo.",
          "Antes de religar, mude o preço de um produto de uma das vendas.",
          "Religue a internet.",
          "Em Financeiro › Pix, na conferência do Pix sem internet, “Procurar agora no Mercado Pago”. Se não casar, “Marcar como conferido”.",
          "Na venda que virou pendência, o gerente usa “Aceitar valor cobrado”.",
          "Feche o caixa.",
        ],
        expect: [
          "A venda 4 fica como “Pix a conferir”; a venda 5 não deixa registrar.",
          "As vendas sobem sozinhas, com o horário original.",
          "A venda 4 aparece na conferência e casa com o pagamento.",
          "A venda com preço mudado vira pendência.",
          "No fechamento, os valores batem e “Pix a conferir” aparece em linha separada do dinheiro e do Pix confirmado.",
        ],
        notes: ["Depois do A13 (fim da lista) há uma conferência a mais deste caixa: o preparo deve ser cancelado."],
      },
    ],
    outcome: "C1 (com as partes d e e no A13): 23.01 vira OP. C2: 07.18 vira OP e vendável.",
  },
  {
    key: "D",
    title: "Bloco D — Balança",
    warnings: ["Se o menu “Balança (carga e PLU)” não aparecer, avise antes de seguir."],
    steps: [
      {
        code: "D1",
        title: "Arquivo de carga",
        releases: ["46.01"],
        todo: [
          "No produto por quilo, aba “Balança”: PLU, validade e “Enviar no arquivo de carga”.",
          "Produtos › “Balança (carga e PLU)”: escolha o modelo e a tabela de preço. “Gerar arquivo de carga”. Importe no programa da balança.",
        ],
        expect: ["O produto aparece na balança com nome e preço certos."],
        notes: ["O formato do arquivo ainda não foi conferido com uma balança de verdade. Este é o teste que confere."],
      },
      {
        code: "D2",
        title: "Etiqueta no caixa",
        releases: ["46.01"],
        todo: ["Pese, imprima a etiqueta e leia no PDV."],
        expect: ["Entra a linha com o peso e o preço certos."],
        notes: ["Se não ler: Parâmetros › “Formato do código de barras da balança”."],
      },
    ],
    outcome: "Com D1 e D2 aprovados, o 46.01 vira OP.",
  },
  {
    key: "E",
    title: "Bloco E — Aparelho de consulta de preços",
    steps: [
      {
        code: "E1",
        title: "Ligar o aparelho",
        releases: ["46.11"],
        todo: ["Administração › Terminais › “Consulta de preços” › “Cadastrar e gerar código”.", "No aparelho, abra o endereço do sistema com /consulta-precos e digite o código."],
        expect: ["O aparelho liga.", "O mesmo código não serve de novo."],
      },
      {
        code: "E2",
        title: "Preços",
        releases: ["46.11"],
        todo: ["Leia 5 produtos: um normal, um em promoção, um com atacado e uma etiqueta de balança.", "Leia os mesmos no PDV, sem cliente."],
        expect: ["O preço é igual, centavo a centavo."],
      },
      {
        code: "E3",
        title: "Câmera e espera",
        releases: ["46.11"],
        todo: ["No Android, “Usar a câmera” e leia um código.", "Deixe o aparelho parado por 10 minutos."],
        expect: ["A câmera lê o código.", "A tela não apaga."],
        notes: ["O leitor da câmera agora é o mesmo do PDV no celular (mesmo comportamento)."],
      },
      {
        code: "E4",
        title: "Revogar",
        releases: ["46.11"],
        todo: ["Na administração, “Revogar” o aparelho."],
        expect: ["O aparelho volta para a tela do código."],
      },
    ],
    outcome: "Com E1 a E4 aprovados, o 46.11 vira OP e vendável.",
  },
  {
    key: "F",
    title: "Bloco F — Celular e tablet",
    setup: ["Parâmetros › Recursos: ligue “App do gestor no celular” e “Avisos no celular”.", "F1 a F5: repita no Android e no iPhone."],
    steps: [
      {
        code: "F1",
        title: "Instalar o app do gestor",
        releases: ["37.05"],
        todo: ["Android: Chrome, menu, “Instalar app”.", "iPhone: Safari, Compartilhar, “Adicionar à Tela de Início”."],
        expect: ["O ícone aparece na tela inicial e abre o app."],
      },
      {
        code: "F2",
        title: "Cadastrar o celular",
        releases: ["37.05"],
        todo: ["No app: “Cadastrar este celular”, “Criar o PIN”, “Ativar avisos neste celular”."],
        expect: ["O celular fica cadastrado, com PIN e avisos ativos."],
      },
      {
        code: "F3",
        title: "Painel",
        releases: ["37.05"],
        todo: ["Abra o painel no app."],
        expect: ["“Vendas de hoje” bate com o painel do computador."],
      },
      {
        code: "F4",
        title: "Aviso e aprovação",
        releases: ["37.05"],
        todo: [
          "A aprovação de compras precisa estar configurada com você como aprovador.",
          "No computador: Compras › Pedidos, pedido novo, “Enviar para aprovação”.",
          "No celular, abra o aviso, vá em “Aprovações” e aprove com o PIN.",
        ],
        expect: ["O celular recebe “Compra aguardando análise”, sem nome de ninguém.", "A aprovação fica registrada."],
        notes: ["Se o aviso demorar: Administração › Central de integrações › “Executar tarefas pendentes agora”."],
      },
      {
        code: "F5",
        title: "Celular perdido",
        releases: ["37.05"],
        todo: ["Administração › “Celulares (app do gestor)”: desconecte o celular, com motivo."],
        expect: ["O celular pede o cadastro de novo."],
      },
      {
        code: "F6",
        title: "PDV no celular e no tablet",
        releases: ["07.24"],
        todo: [
          "Faça uma vez no celular e uma vez no tablet, com o caixa aberto. Abra o endereço do sistema no navegador e entre no PDV.",
          "Lance 3 produtos: um digitando o código, um pelo nome e, no tablet, um com o leitor.",
          "No celular Android (Chrome), toque em “Câmera” e leia um código de barras.",
          "Mude a quantidade com os botões + e −. Identifique o cliente.",
          "“Finalizar venda”. Escolha cartão. Passe o valor na maquininha avulsa e digite o NSU e a autorização do comprovante. Conclua.",
        ],
        expect: [
          "O produto lido pela câmera entra na venda. No iPhone o botão “Câmera” não aparece: é o esperado.",
          "A venda aparece no caixa e em Vendas, com o NSU.",
          "Tudo sem rolar a tela para o lado e sem botão escondido, inclusive a tela de conclusão da venda.",
        ],
        notes: ["Anote o que ficou difícil de tocar ou de ler."],
      },
    ],
    outcome: "Com F1 a F5 aprovados nos dois celulares, o 37.05 vira unidade vendável. Com o F6, o 07.24 vira OP.",
  },
  {
    key: "G",
    title: "Bloco G — Notas recebidas e manifestação",
    setup: [
      "Certificado no cofre (bloco A).",
      "Parâmetros › Recursos: ligue “Notas recebidas (consulta DF-e e manifestação)”.",
      "No perfil de quem vai testar, marque as três permissões de “Notas recebidas”: consultar, manifestar e configurar.",
      "Tela: Compras › Recebimentos › “Notas recebidas (DF-e)”.",
    ],
    steps: [
      {
        code: "G1",
        title: "Consulta em homologação (não mexe em nada de verdade)",
        releases: ["03.03"],
        todo: ["No cartão “Configuração desta filial”: “Ambiente da consulta” = Homologação. Salve. “Consultar agora”."],
        expect: ["Responde sem erro (o normal é “nenhuma nota nova”).", "A tela mostra quando a próxima consulta fica liberada (1 hora depois), e o botão fica travado até lá."],
      },
      {
        code: "G2",
        title: "Consulta em produção (só leitura)",
        releases: ["03.03"],
        todo: ["Mude “Ambiente da consulta” para Produção. “Consultar agora”."],
        expect: ["Aparecem as notas emitidas contra o CNPJ da loja nos últimos 90 dias, com emitente, valor e data."],
        notes: ["Consultar não emite nem altera nada na SEFAZ."],
      },
      {
        code: "G3",
        title: "Ciência de UMA nota (evento fiscal de verdade)",
        releases: ["03.04"],
        todo: [
          "Na nota que a loja reconhece: “Dar ciência e baixar o XML”. Leia o aviso e confirme.",
          "Clique “Abrir recebimento”.",
          "Depois, com o contador, faça a manifestação final dessa nota (“Confirmação da operação”) dentro do prazo.",
        ],
        expect: [
          "A nota fica “Ciência da operação” e o XML baixa.",
          "Nasce o recebimento com os itens da nota.",
          "A nota entra em “Notas que ainda pedem a manifestação final”, com o prazo.",
        ],
        notes: ["Não testar “Desconhecimento” nem “Operação não realizada”: são declarações fiscais. Só quando acontecer de verdade."],
      },
    ],
    outcome: "Com G1 a G3 aprovados, 03.03 e 03.04 viram OP.",
  },
  {
    key: "NFCE",
    title: "Por último — NFC-e (A13 a A17), com a loja fechada",
    warnings: [
      "Com a NFC-e ligada no piloto, TODA venda do caixa tenta emitir NFC-e de homologação, sem valor fiscal.",
      "Faça estes testes por último e com a loja fechada. O C2 tem de ter sido feito antes.",
      "Ao marcar a NFC-e, o preparo dos caixas para vender sem internet é cancelado. O caixa avisa o operador no próximo contato com o servidor (até 30 segundos).",
      "Loja com NFC-e precisa de internet reserva (chip ou roteador 4G).",
      "Antes de abrir a loja: Administração › Modo piloto › “Encerrar modo piloto”. Se ainda faltar teste, ligue o piloto de novo sem a NFC-e.",
    ],
    steps: [
      {
        code: "A13",
        title: "NFC-e no caixa (não precisa de CSC)",
        releases: ["04.02"],
        todo: [
          "No modo piloto, marque também a NFC-e. Em Fiscal › Configurações fiscais › aba “NF-e, NFC-e e NFS-e”, marque “Habilitar NFC-e (modelo 65)”.",
          "No PDV, venda para o cliente com CPF. “Confirmar e emitir NFC-e”.",
          "Leia o QR Code no celular.",
          "Abra PDV › Sem internet.",
          "Abra o caixa preparado no C2 (/pdv-offline no aparelho do caixa).",
          "Faça também as partes d e e do C1: na conclusão da venda, “Imprimir DANFE NFC-e” e “Imprimir”; depois marque no terminal “Imprimir o DANFE da NFC-e sozinho quando a nota for autorizada” e faça outra venda.",
        ],
        expect: [
          "A NFC-e fica “Autorizado”.",
          "O QR Code (versão 3, o mesmo caminho da produção) abre a consulta da SEFAZ.",
          "PDV › Sem internet mostra “Indisponível nesta filial”, dizendo que a saída é a internet reserva.",
          "O caixa preparado avisa que o preparo foi cancelado.",
          "O DANFE sai em 80 mm, com o QR Code legível; na segunda venda sai sozinho, uma vez só.",
        ],
        notes: [
          "Se a nota for recusada por causa do QR Code, anote o código e avise.",
          "Esta nota também serve de prova para liberar a produção da NFC-e da primeira filial da UF (fora desta lista, com o OK do contador).",
        ],
      },
      {
        code: "A14",
        title: "Cancelar a NFC-e (prazo: 30 minutos)",
        releases: ["04.02"],
        todo: [
          "Fiscal › NFC-e, abra a nota, “Cancelar”. Em “A mercadoria já saiu da loja?”, responda “Sim” e tente cancelar.",
          "Repita respondendo “Não, ainda está na loja”.",
        ],
        expect: ["Com “Sim”, o sistema recusa e manda fazer a devolução.", "Com “Não”, a situação vira “Cancelado”."],
      },
      {
        code: "A15",
        title: "Contingência",
        releases: ["04.13"],
        todo: [
          "Fiscal › NFC-e › “Ativar contingência”, com “Sim: emitir com QR Code”. Faça uma venda, imprima a nota e leia o QR Code. Depois, “Encerrar contingência”.",
          "Ative de novo, com “Não: só guardar na fila”. Faça outra venda e espere mais de 5 minutos.",
          "Depois, “Encerrar contingência”.",
        ],
        expect: [
          "Na primeira, a nota sai com “EMITIDA EM CONTINGÊNCIA” e vira “Autorizado” sozinha, com a mesma chave impressa.",
          "Na segunda, a tela avisa que o cliente está sem nota válida, e a nota fica “Na fila de envio” e aparece no “Monitor de contingência”.",
          "Ao encerrar, a segunda vira “Autorizado”, com a hora do envio.",
        ],
        notes: ["A contingência automática por queda da SEFAZ não dá para provocar na loja; só foi testada com SEFAZ simulada."],
      },
      {
        code: "A16",
        title: "Devolução de cliente",
        releases: ["04.06"],
        todo: ["Vendas, abra a venda do A13, “Trocas e devoluções”, “Nova troca ou devolução”, “Confirmar devolução”.", "No rascunho da nota de entrada, “Transmitir”."],
        expect: ["Nasce o rascunho da nota de entrada.", "Depois de transmitir: “Autorizado”."],
      },
      {
        code: "A17",
        title: "Combo na NFC-e",
        releases: ["09.09"],
        todo: ["Venda o kit no PDV."],
        expect: ["A NFC-e sai com os componentes."],
      },
    ],
    outcome: "Com A13 a A17 aprovados: 04.02 vira OP e vendável; 04.13 e 09.09 viram OP. Não há teste de produção nesta rodada.",
  },
];

/** Todos os testes, na ordem recomendada. */
export function orderedTestCodes(): string[] {
  return TEST_BLOCKS.flatMap((b) => b.steps.map((s) => s.code));
}
