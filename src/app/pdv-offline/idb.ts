/**
 * Armazenamento do PDV sem internet no próprio aparelho (IndexedDB): o pacote de cada terminal e a fila de vendas.
 * Nada aqui vai para outro site; o CPF na nota (quando informado) sai do aparelho assim que a venda é sincronizada.
 */
import type { OfflinePackage, OfflineSale } from "@/domain/pdv-offline-calc";

const DB = "intercert-pdv-offline";
const VERSION = 1;

export type QueuedSale = OfflineSale & { localStatus: "queued" | "error"; lastError?: string | null; saleLabel?: string };

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("packages")) db.createObjectStore("packages", { keyPath: "terminalId" });
      if (!db.objectStoreNames.contains("sales")) db.createObjectStore("sales", { keyPath: "idemKey" }).createIndex("terminalId", "terminalId");
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const r = fn(tx.objectStore(store));
    tx.oncomplete = () => { db.close(); resolve(r ? (r as IDBRequest<T>).result : undefined); };
    tx.onerror = () => { db.close(); reject(tx.error); };
    tx.onabort = () => { db.close(); reject(tx.error); };
  });
}

export const idb = {
  getPackage: (terminalId: string) => run<OfflinePackage>("packages", "readonly", (s) => s.get(terminalId)),
  putPackage: (p: OfflinePackage) => run("packages", "readwrite", (s) => { s.put(p); }),
  deletePackage: (terminalId: string) => run("packages", "readwrite", (s) => { s.delete(terminalId); }),
  listSales: async (terminalId: string) => ((await run<QueuedSale[]>("sales", "readonly", (s) => s.index("terminalId").getAll(terminalId))) ?? []).sort((a, b) => a.occurredAt.localeCompare(b.occurredAt)),
  putSale: (sale: QueuedSale) => run("sales", "readwrite", (s) => { s.put(sale); }),
  deleteSale: (idemKey: string) => run("sales", "readwrite", (s) => { s.delete(idemKey); }),
  getMeta: <T,>(key: string) => run<T>("meta", "readonly", (s) => s.get(key)),
  setMeta: (key: string, value: unknown) => run("meta", "readwrite", (s) => { s.put(value, key); }),
  /** Apaga tudo deste aparelho (pacotes, vendas e preferências). */
  wipe: () => new Promise<void>((resolve, reject) => { const r = indexedDB.deleteDatabase(DB); r.onsuccess = () => resolve(); r.onerror = () => reject(r.error); r.onblocked = () => resolve(); }),
};
