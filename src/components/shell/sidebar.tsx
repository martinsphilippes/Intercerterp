"use client";

import Link from "@/components/ui/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronsDownUp, ChevronsUpDown, Menu, PanelLeftClose, PanelLeftOpen, X } from "lucide-react";
import { NavIcon } from "./icons";
import type { NavGroup } from "./nav";
import { cn } from "../ui/cn";
import { firstAccessPrefs, isGroupOpen, resolveSidebarPrefs, serializeSidebarPrefs, setAllGroups, SIDEBAR_STORAGE_KEY, toggleGroup, toggleRail, type SidebarPrefs } from "./sidebar-state";

/**
 * Preferências do menu (recolhido para a esquerda e tópicos fechados), lidas do navegador depois de montar a tela.
 * O servidor desenha o primeiro acesso (menu largo, todos os tópicos fechados), igual ao HTML inicial do navegador;
 * o que a pessoa guardou é aplicado ao montar.
 */
export function useSidebarPrefs(labels: string[]): [SidebarPrefs, (fn: (p: SidebarPrefs) => SidebarPrefs) => void] {
  const [prefs, setPrefs] = useState<SidebarPrefs>(() => firstAccessPrefs(labels));
  const labelsKey = labels.join("\u0000");
  useEffect(() => {
    try {
      setPrefs(resolveSidebarPrefs(localStorage.getItem(SIDEBAR_STORAGE_KEY), labelsKey ? labelsKey.split("\u0000") : []));
    } catch {
      /* navegador sem localStorage (modo restrito): fica o primeiro acesso */
    }
  }, [labelsKey]);
  const update = useCallback((fn: (p: SidebarPrefs) => SidebarPrefs) => {
    setPrefs((cur) => {
      const next = fn(cur);
      try {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, serializeSidebarPrefs(next));
      } catch {
        /* sem localStorage: vale só nesta tela */
      }
      return next;
    });
  }, []);
  return [prefs, update];
}

export function Sidebar({ groups, demo, prefs: given, onPrefs }: { groups: NavGroup[]; demo: boolean; prefs?: SidebarPrefs; onPrefs?: (fn: (p: SidebarPrefs) => SidebarPrefs) => void }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const [own, setOwn] = useSidebarPrefs(groups.map((g) => g.label));
  const prefs = given ?? own;
  const update = onPrefs ?? setOwn;
  useEffect(() => setOpen(false), [path]);
  const isActive = (href: string) => path === href || (href !== "/" && path.startsWith(href + "/") && !groups.some((g) => g.items.some((i) => i.href !== href && i.href.startsWith(href) && path.startsWith(i.href))));
  const labels = groups.map((g) => g.label);
  const allClosed = labels.length > 0 && labels.every((l) => !isGroupOpen(prefs, l));

  /** Menu completo (desktop largo e gaveta do celular): cada tópico abre e fecha, mesmo o da tela atual. */
  const fullNav = (
    <nav aria-label="Menu principal" className="flex-1 overflow-y-auto px-3 pb-4 pt-2">
      <div className="mb-2 flex justify-end">
        <button
          type="button"
          onClick={() => update((p) => setAllGroups(p, labels, allClosed))}
          className="focus-ring flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-brand-200/80 hover:bg-white/8 hover:text-white"
          title={allClosed ? "Abrir todos os tópicos" : "Fechar todos os tópicos"}
        >
          {allClosed ? <ChevronsUpDown className="size-3.5" /> : <ChevronsDownUp className="size-3.5" />}
          {allClosed ? "Abrir todos" : "Fechar todos"}
        </button>
      </div>
      {groups.map((g) => {
        const groupOpen = isGroupOpen(prefs, g.label);
        const hasActive = g.items.some((i) => isActive(i.href));
        const listId = `nav-grupo-${g.label.replace(/\W+/g, "-").toLowerCase()}`;
        return (
          <div key={g.label} className="mb-2">
            <button
              type="button"
              aria-expanded={groupOpen}
              aria-controls={listId}
              onClick={() => update((p) => toggleGroup(p, g.label))}
              className="focus-ring flex w-full items-center gap-1 rounded-md px-2 py-1 text-left text-[11px] font-semibold uppercase tracking-wider text-brand-200/70 hover:bg-white/8 hover:text-white"
            >
              <span className="flex-1 truncate">{g.label}</span>
              {!groupOpen && hasActive && <span className="size-1.5 rounded-full bg-accent-500" title="A tela aberta está neste tópico" />}
              <ChevronDown className={cn("size-3.5 shrink-0 transition-transform", !groupOpen && "-rotate-90")} />
            </button>
            {groupOpen && (
              <ul id={listId} className="mt-0.5 space-y-0.5">
                {g.items.map((i) => (
                  <li key={i.href}>
                    <Link
                      href={i.href}
                      aria-current={isActive(i.href) ? "page" : undefined}
                      className={cn(
                        "focus-ring flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm",
                        isActive(i.href) ? "bg-white/12 font-medium text-white" : "text-brand-100/85 hover:bg-white/8 hover:text-white",
                      )}
                    >
                      <NavIcon name={i.icon} className="size-4 shrink-0" />
                      <span className="truncate">{i.label}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </nav>
  );

  /** Menu recolhido para a esquerda: só os ícones (o nome aparece ao parar o mouse em cima). */
  const railNav = (
    <nav aria-label="Menu principal" className="flex-1 overflow-y-auto px-2 py-3">
      {groups.map((g, gi) => (
        <ul key={g.label} className={cn("space-y-0.5", gi > 0 && "mt-2 border-t border-white/10 pt-2")} aria-label={g.label}>
          {g.items.map((i) => (
            <li key={i.href}>
              <Link
                href={i.href}
                title={i.label}
                aria-label={i.label}
                aria-current={isActive(i.href) ? "page" : undefined}
                className={cn(
                  "focus-ring flex items-center justify-center rounded-md p-2",
                  isActive(i.href) ? "bg-white/12 text-white" : "text-brand-100/85 hover:bg-white/8 hover:text-white",
                )}
              >
                <NavIcon name={i.icon} className="size-4 shrink-0" />
              </Link>
            </li>
          ))}
        </ul>
      ))}
    </nav>
  );

  const brand = (
    <div className="flex h-14 items-center gap-2 border-b border-white/10 px-4">
      <div className="flex size-8 items-center justify-center rounded-md bg-accent-500 text-sm font-bold text-white">IC</div>
      <div className="leading-tight">
        <p className="text-sm font-semibold text-white">Intercert ERP</p>
        <p className="text-[11px] text-brand-200">{demo ? "Ambiente de demonstração" : "Comércio e varejo"}</p>
      </div>
    </div>
  );
  const railBrand = (
    <div className="flex h-14 items-center justify-center border-b border-white/10">
      <div className="flex size-8 items-center justify-center rounded-md bg-accent-500 text-sm font-bold text-white" title="Intercert ERP">IC</div>
    </div>
  );
  const railToggle = (
    <button
      type="button"
      onClick={() => update(toggleRail)}
      aria-label={prefs.rail ? "Abrir o menu" : "Recolher o menu"}
      title={prefs.rail ? "Abrir o menu" : "Recolher o menu"}
      className={cn("focus-ring flex items-center gap-2 border-t border-white/10 py-3 text-sm text-brand-100/85 hover:bg-white/8 hover:text-white", prefs.rail ? "justify-center" : "px-5")}
    >
      {prefs.rail ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
      {!prefs.rail && <span>Recolher menu</span>}
    </button>
  );
  return (
    <>
      <button type="button" className="no-print fixed left-3 top-3 z-40 rounded-md bg-brand-900 p-2 text-white lg:hidden" aria-label="Abrir menu" onClick={() => setOpen(true)}>
        <Menu className="size-5" />
      </button>
      <aside className={cn("no-print fixed inset-y-0 left-0 z-30 hidden flex-col bg-brand-900 transition-[width] duration-200 lg:flex", prefs.rail ? "w-16" : "w-64")}>
        {prefs.rail ? railBrand : brand}
        {prefs.rail ? railNav : fullNav}
        {railToggle}
      </aside>
      {open && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <aside className="flex w-72 flex-col bg-brand-900">
            <div className="flex items-center justify-between pr-2">
              {brand}
              <button type="button" aria-label="Fechar menu" onClick={() => setOpen(false)} className="text-white">
                <X className="size-5" />
              </button>
            </div>
            {fullNav}
          </aside>
          <button type="button" aria-label="Fechar menu" className="flex-1 bg-slate-900/50" onClick={() => setOpen(false)} />
        </div>
      )}
    </>
  );
}
