# ADR-001 — NFC-e em contingência off-line no caixa sem internet

- **Situação:** proposta — **aguarda decisão do titular** (fase 3 parada aqui, como pedido: “se o navegador não for
  seguro, parar e propor conector local”).
- **Data:** 15/12/2026.
- **Contexto:** fase 2 entregue (PDV sem internet, `docs/pdv-sem-internet.md`). Hoje a filial que emite NFC-e de verdade
  fica **bloqueada** no PDV sem internet (`realNfceBranch` em `src/domain/pdv-offline.ts`), porque a venda sem internet
  precisaria entregar ao consumidor um DANFCE válido na hora.

## O problema

Para emitir NFC-e em contingência off-line (tpEmis 9) **no caixa, sem internet**, o caixa precisa, sem falar com o
servidor:

1. montar o XML da NFC-e com **número e série** que não colidam com outro caixa nem com o servidor;
2. **assinar o XML** (XMLDSig, RSA-SHA1) com a **chave privada do certificado A1 e-CNPJ** da empresa;
3. montar o QR Code: na versão 2 com o **CSC** (segredo da empresa); na versão 3 off-line, assinando com o certificado;
4. imprimir o DANFCE e transmitir à SEFAZ em até 24 horas quando a internet voltar.

Hoje tudo isso já existe **no servidor** (`src/domain/fiscal/sefaz/*`, fase 3 do SEFAZ direto), com a chave e a senha do
certificado e o CSC guardados cifrados no cofre fiscal (AES-256-GCM) e usados só dentro do servidor.

## Opção avaliada: assinar no navegador (WebCrypto, chave não exportável)

Fluxo: o servidor decifra o A1, envia a chave privada (PKCS#8) ao navegador do caixa uma vez; o navegador importa com
`extractable: false` e guarda o `CryptoKey` no IndexedDB; o CSC iria junto.

**Conclusão: não é seguro.** Motivos:

| Risco | Por quê |
|---|---|
| A chave sai do cofre | Para importar, a chave privada precisa trafegar e existir em claro no JavaScript do caixa (antes do `importKey`). Qualquer script na página nesse momento a copia. |
| “Não exportável” não impede o USO | Um `CryptoKey` não exportável continua utilizável por qualquer script da origem do ERP: uma falha de XSS, uma extensão do navegador maliciosa ou uma dependência comprometida passa a **assinar qualquer documento em nome da empresa** enquanto a página estiver aberta. |
| O e-CNPJ é a identidade jurídica da empresa | O A1 e-CNPJ não serve só para NFC-e: assina NF-e de qualquer valor, dá acesso ao e-CAC e a outros serviços. Espalhar essa chave por vários caixas multiplica o estrago de um único caixa invadido. |
| Caixa é máquina compartilhada | Computador de loja costuma ficar logado, com vários operadores. O navegador não amarra a chave ao hardware (TPM) nem pede senha para usar; quem abre as ferramentas do navegador usa a chave. |
| Revogação lenta | Se um caixa for comprometido, só a revogação do certificado na AC resolve — o que para a emissão da empresa inteira. |
| CSC exposto | O CSC (QR v2) ficaria no aparelho; com ele se gera QR Code “válido” para notas falsas. |
| Regra do projeto | “Certificados e senhas só no cofre fiscal” e “nunca em log: chave privada”. Mandar a chave ao navegador contraria a primeira. |

Mitigações possíveis (certificado A1 separado só para os caixas, limite de uso, CSP rígida) **reduzem** mas não
eliminam o risco: o certificado separado continua sendo e-CNPJ da mesma empresa, com os mesmos poderes.

## Proposta: conector local do caixa (mesmo modelo do conector de periféricos)

Um programa instalado no computador do caixa (o mesmo “conector local” já previsto para TEF e impressora em
`docs/integracoes.md`), que:

1. guarda o certificado no **repositório do sistema operacional** (Windows: repositório de certificados com chave não
   exportável, protegida por senha do Windows/TPM quando houver), instalado pelo responsável — **a chave nunca passa
   pelo navegador nem pelo servidor do ERP**;
2. só assina **NFC-e** (modelo 65) montada a partir dos dados da venda: confere CNPJ, modelo, série do terminal,
   faixa de números reservada e valor; recusa qualquer outro documento (nada de NF-e modelo 55, eventos ou outro CNPJ);
3. recebe do ERP, **com internet**, uma **faixa de números reservada** por série do terminal (ex.: 200 números),
   gravada no servidor para nunca ser usada por outro caixa nem pela emissão on-line; números não usados voltam a ser
   inutilizados pelo processo já existente;
4. gera o QR Code off-line e imprime o DANFCE de contingência; guarda o XML assinado no próprio computador;
5. quando a internet volta, entrega os XMLs ao ERP, que **transmite pelo SEFAZ direto já existente** (mesmas regras de
   contingência do servidor: mesma chave, prazo de 24 h, tratamento de rejeição) e registra na venda sincronizada;
6. registra localmente cada assinatura (número, chave de acesso, valor, horário) e o ERP confere a sequência — nunca
   registra XML completo nem dados do consumidor em log.

O PDV sem internet (fase 2) conversa com o conector pelo endereço local já cadastrado no terminal (Administração →
Terminais), como faz hoje o teste de periféricos.

**Vantagens:** a chave fica protegida pelo sistema operacional e só serve para NFC-e; um caixa invadido não assina
outros documentos; a numeração não colide; o servidor continua sendo o único que transmite.
**Desvantagens:** exige instalar e manter um programa no caixa (Windows); é um componente novo, fora deste
repositório (como o conector de periféricos); o certificado precisa ser instalado em cada caixa pelo responsável.

## Alternativas descartadas

- **Vender sem internet sem NFC-e e emitir depois:** a venda ao consumidor exige o documento na hora; emitir horas
  depois com a data original não é contingência prevista.
- **EPEC:** a NFC-e não tem EPEC nacional (SP já substituiu pelo off-line); também exige comunicação.
- **SAT/MFE (SP/CE):** equipamentos em desativação; não resolve as outras UFs.

## Decisão pedida ao titular

1. Aprovar o **conector local** como caminho da NFC-e off-line no caixa (ou manter as filiais com NFC-e real fora do
   PDV sem internet, como está hoje).
2. Se aprovado: sistema operacional dos caixas (Windows?), quem desenvolve/instala o conector (a mesma equipe do
   conector de periféricos?), e o certificado A1 que será instalado nos caixas.

Enquanto não houver decisão, **nada muda**: as filiais com NFC-e real continuam vendendo só pelo PDV on-line (com a
contingência off-line do servidor, que já existe) e o PDV sem internet segue bloqueado nelas.
