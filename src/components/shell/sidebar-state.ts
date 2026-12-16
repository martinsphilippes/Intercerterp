/**
 * Preferências do menu lateral, guardadas só no navegador (localStorage):
 *  - `rail`: menu estreito, só com os ícones (recolhido para a esquerda);
 *  - `closed`: grupos (tópicos) fechados pelo usuário — valem mesmo quando a tela aberta está dentro do grupo.
 * Não há dado da empresa aqui: é só a arrumação da tela de cada pessoa neste aparelho.
 */
export const SIDEBAR_STORAGE_KEY = "ic.sidebar.v1";

export interface SidebarPrefs {
  rail: boolean;
  closed: string[];
}

export const DEFAULT_SIDEBAR_PREFS: SidebarPrefs = { rail: false, closed: [] };

/** Lê o que veio do localStorage; qualquer valor estranho volta ao padrão (menu aberto, tudo expandido). */
export function parseSidebarPrefs(raw: string | null | undefined): SidebarPrefs {
  if (!raw) return { ...DEFAULT_SIDEBAR_PREFS, closed: [] };
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== "object") return { ...DEFAULT_SIDEBAR_PREFS, closed: [] };
    const list: unknown[] = Array.isArray(v.closed) ? v.closed : [];
    const closed = [...new Set(list.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 100))].slice(0, 100);
    return { rail: v.rail === true, closed };
  } catch {
    return { ...DEFAULT_SIDEBAR_PREFS, closed: [] };
  }
}

export function serializeSidebarPrefs(p: SidebarPrefs): string {
  return JSON.stringify({ rail: p.rail, closed: p.closed });
}

export function isGroupOpen(p: SidebarPrefs, label: string): boolean {
  return !p.closed.includes(label);
}

/** Abre ou fecha um grupo. */
export function toggleGroup(p: SidebarPrefs, label: string): SidebarPrefs {
  return { ...p, closed: p.closed.includes(label) ? p.closed.filter((l) => l !== label) : [...p.closed, label] };
}

/** Fecha todos os grupos informados (ou abre todos). */
export function setAllGroups(p: SidebarPrefs, labels: string[], open: boolean): SidebarPrefs {
  return { ...p, closed: open ? [] : [...new Set([...p.closed, ...labels])] };
}

export function toggleRail(p: SidebarPrefs): SidebarPrefs {
  return { ...p, rail: !p.rail };
}

/** Primeiro acesso neste navegador (nada guardado): menu largo com todos os tópicos fechados (pedido do titular, 16/12). */
export function firstAccessPrefs(labels: string[]): SidebarPrefs {
  return setAllGroups(DEFAULT_SIDEBAR_PREFS, labels, false);
}

/** Preferências a usar: as guardadas, ou as do primeiro acesso quando não há nada guardado. */
export function resolveSidebarPrefs(raw: string | null | undefined, labels: string[]): SidebarPrefs {
  return raw ? parseSidebarPrefs(raw) : firstAccessPrefs(labels);
}
