# Guia do teste real (fase 7) — para o titular

Este guia diz, em passos simples, o que **você** precisa providenciar para testar de verdade as entregas novas:
Consulta de preços, PDV sem internet, MDF-e, CT-e e CIOT. Enquanto o teste real não for feito, nenhuma delas fica
liberada para venda no catálogo.

**Regra de segurança:** nunca mande senhas, chaves ou o arquivo do certificado pelo chat ou por e-mail. O
certificado A1 e a senha entram **só** pela tela **Fiscal → Configurações → Certificado**.

## 0. Ligue o modo piloto (uma vez)

As funções em teste (inclusive a NF-e) ainda não são vendáveis, então o Interos não consegue ligá-las. Para o teste
real, entre com a conta de **administrador da plataforma**, escolha a empresa piloto no topo da tela e abra
**Administração → Modo piloto (plataforma)**. Marque as funções, escreva o motivo e toque em **Ligar no modo
piloto**. Só vale para essa empresa, só em homologação (a produção fica bloqueada) e fica registrado na auditoria.
Depois do teste, encerre o piloto na mesma tela.

## 1. Veja o que falta no sistema

Entre no ERP com a filial piloto escolhida no topo da tela e abra **Administração → Teste real (o que falta)**.
A tela mostra, para cada entrega:

- ✔ o que já está pronto;
- ● o que falta, com o link **resolver** para a tela certa;
- o que depende de fora do sistema (aparelhos, ANTT etc.), para você conferir à mão.

## 2. O que providenciar

| Para | O que | Onde entra no sistema |
|---|---|---|
| Todas as notas | Empresa piloto com **inscrição estadual (IE)** e **certificado A1** válido | Fiscal → Configurações |
| Consulta de preços | Um **tablet ou celular** (Android com Chrome) e um **leitor de código de barras** USB ou Bluetooth | Administração → Terminais → Consulta de preços |
| PDV sem internet | Um **computador ou tablet de caixa** com leitor, numa filial **sem NFC-e real** | PDV → Sem internet |
| MDF-e | Um **veículo** (placa, RENAVAM, tara) e um **motorista** (nome e CPF) reais | Transporte → Veículos / Motoristas |
| CT-e | **RNTRC** da empresa (registro na ANTT) e um cliente real para o frete | Transporte → CT-e |
| CIOT | Certificado A1 **cadastrado na ANTT**, um caminhoneiro ou transportadora real e as respostas da ANTT (item 3) | Transporte → CIOT |
| CIOT (opcional) | Escolher uma **IPEF** (empresa de pagamento de frete), só se quiser cartão pré-pago ou não usar a ANTT direto | — |
| NFC-e sem internet | Sua decisão sobre o **conector do caixa** (`docs/fiscal/adr-001-nfce-offline-no-caixa.md`) | — |

## 3. Modelo de e-mail para a ANTT

Envie para **pef@antt.gov.br** (preencha os campos entre colchetes):

> Assunto: Acesso à homologação dos Serviços PEF (DCS v1.2) — [razão social], CNPJ [CNPJ]
>
> Prezados,
>
> Somos a empresa [razão social], CNPJ [CNPJ], RNTRC [RNTRC]. Estamos integrando nosso sistema de gestão aos
> Serviços PEF descritos no DCS v1.2 (Piso Mínimo de Frete), acessando diretamente a API da ANTT com certificado
> digital ICP-Brasil (A1).
>
> Solicitamos, para o ambiente de **homologação**:
>
> 1. o **host e o contexto** da API (o DCS indica `https://appservices-hml.antt.gov.br/pefServices/api/`; pedimos a
>    confirmação);
> 2. o **componente oficial que gera o IdOperacaoTransporte** e as orientações de uso;
> 3. o procedimento para **cadastrar nosso certificado digital** para acesso à API;
> 4. a confirmação dos nomes de campo em que a tabela e o exemplo JSON do DCS divergem: `Veiculos[].RNTRC`,
>    `DadosCarga.PesoTotalCarga` no encerramento e `IdOperacaoTransporte` / `CodigoIdentificacaoOperacao` na resposta.
>
> Atenciosamente,
> [nome, cargo, telefone]

## 4. Depois de providenciar

Avise no chat **o que ficou pronto** (por exemplo: “certificado enviado pela tela, RNTRC cadastrado, a ANTT
respondeu”) — **sem** mandar senhas. O teste é feito seguindo os roteiros de `docs/validacao.md` §6; cada resultado é
anotado lá. Só com o teste aprovado a entrega é marcada como operacional e vendável no catálogo.
