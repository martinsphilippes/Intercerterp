import { describe, expect, it } from "vitest";
import { DEFAULT_SIDEBAR_PREFS, firstAccessPrefs, isGroupOpen, parseSidebarPrefs, resolveSidebarPrefs, serializeSidebarPrefs, setAllGroups, toggleGroup, toggleRail } from "@/components/shell/sidebar-state";

describe("menu lateral — preferências de recolher", () => {
  it("sem nada guardado: menu largo e todos os grupos abertos", () => {
    const p = parseSidebarPrefs(null);
    expect(p).toEqual(DEFAULT_SIDEBAR_PREFS);
    expect(isGroupOpen(p, "Fiscal")).toBe(true);
  });

  it("valor corrompido ou estranho volta ao padrão sem quebrar a tela", () => {
    expect(parseSidebarPrefs("{não é json")).toEqual(DEFAULT_SIDEBAR_PREFS);
    expect(parseSidebarPrefs("42")).toEqual(DEFAULT_SIDEBAR_PREFS);
    expect(parseSidebarPrefs(JSON.stringify({ rail: "sim", closed: [1, "", "Fiscal", "Fiscal"] }))).toEqual({ rail: false, closed: ["Fiscal"] });
  });

  it("fecha e reabre um grupo, inclusive o da tela aberta, e guarda a escolha", () => {
    let p = toggleGroup(DEFAULT_SIDEBAR_PREFS, "Vendas e caixa");
    expect(isGroupOpen(p, "Vendas e caixa")).toBe(false);
    expect(isGroupOpen(p, "Fiscal")).toBe(true);
    const back = parseSidebarPrefs(serializeSidebarPrefs(p));
    expect(back).toEqual(p);
    p = toggleGroup(back, "Vendas e caixa");
    expect(isGroupOpen(p, "Vendas e caixa")).toBe(true);
  });

  it("recolhe e abre todos os grupos de uma vez", () => {
    const labels = ["Gestão", "Vendas e caixa", "Fiscal"];
    const all = setAllGroups(DEFAULT_SIDEBAR_PREFS, labels, false);
    expect(labels.every((l) => !isGroupOpen(all, l))).toBe(true);
    expect(setAllGroups(all, labels, true).closed).toEqual([]);
  });

  it("recolhe o menu para a esquerda (só ícones) e volta, sem perder os grupos fechados", () => {
    const p = toggleRail(toggleGroup(DEFAULT_SIDEBAR_PREFS, "Fiscal"));
    expect(p.rail).toBe(true);
    const back = parseSidebarPrefs(serializeSidebarPrefs(p));
    expect(back).toEqual({ rail: true, closed: ["Fiscal"] });
    expect(toggleRail(back).rail).toBe(false);
  });
});

describe("menu lateral — primeiro acesso", () => {
  const labels = ["Gestão", "Vendas e caixa", "Fiscal"];
  it("sem nada guardado no navegador, entra com todos os tópicos fechados e o menu largo", () => {
    const p = resolveSidebarPrefs(null, labels);
    expect(p.rail).toBe(false);
    expect(labels.every((l) => !isGroupOpen(p, l))).toBe(true);
    expect(firstAccessPrefs(labels)).toEqual(p);
  });
  it("depois que a pessoa abre um tópico, a escolha guardada vale nos próximos acessos", () => {
    const opened = toggleGroup(resolveSidebarPrefs(null, labels), "Fiscal");
    const again = resolveSidebarPrefs(serializeSidebarPrefs(opened), labels);
    expect(isGroupOpen(again, "Fiscal")).toBe(true);
    expect(isGroupOpen(again, "Gestão")).toBe(false);
  });
});
