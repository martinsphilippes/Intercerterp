// Tipos do gerador da homologação (credenciais-homologacao.mjs), para os testes importarem as funções.
export declare const ERP_HOMOLOGACAO_URL: string;
export declare const BRANCH_HOMOLOGACAO: string;
export type Par = [nome: string, valor: string];
export interface ValoresHomologacao {
  interos: Par[];
  erp: Par[];
}
export declare function gerarHomologacao(opcoes: { empresas: string[]; aleatorio?: (n: number) => Buffer }): ValoresHomologacao;
export declare function formatar(valores: ValoresHomologacao): string;
