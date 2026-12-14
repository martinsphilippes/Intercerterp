/**
 * `instanceof` que vale entre cópias do mesmo módulo.
 *
 * O Next.js carrega uma cópia dos módulos do servidor por camada: a página roda na camada "rsc", e as ações chamadas
 * de um componente de tela rodam na camada "action-browser". O que fica guardado em `globalThis` passa de uma camada
 * para a outra: o Store, os arquivos e os erros que eles lançam. Sem a marca, um objeto criado por uma cópia não é
 * `instanceof` da mesma classe vinda da outra cópia. Foi o erro de 11/12 em /produtos/novo ("Arquivos no banco
 * exigem o armazenamento Postgres."): a ação não reconheceu o PostgresStore criado pela página.
 *
 * A marca usa `Symbol.for`, que é o mesmo símbolo em todas as cópias. Ela vale só para a classe marcada. Uma subclasse
 * sem marca própria continua com o `instanceof` comum, então `x instanceof Subclasse` não passa a aceitar qualquer
 * instância da classe-mãe.
 */
export function brandClass(cls: abstract new (...args: never[]) => unknown, name: string): void {
  const key = Symbol.for(`intercert.class.${name}`);
  Object.defineProperty(cls.prototype, key, { value: true });
  Object.defineProperty(cls, Symbol.hasInstance, {
    value(this: unknown, v: unknown): boolean {
      // subclasse sem marca própria (herdou este método): o instanceof comum
      if (this !== cls) return Function.prototype[Symbol.hasInstance].call(this, v);
      return (typeof v === "object" || typeof v === "function") && v !== null && (v as Record<symbol, unknown>)[key] === true;
    },
  });
}
