import Link from "@/components/ui/link";
import { cn } from "@/components/ui/cn";

/** Troca de filial da tela (só aparece com mais de uma). */
export function BranchPicker({ branches, current, path }: { branches: Array<{ id: string; name: string }>; current: string; path: string }) {
  if (branches.length < 2) return null;
  return (
    <nav aria-label="Filial" className="mb-4 flex gap-2 overflow-x-auto pb-1">
      {branches.map((b) => (
        <Link key={b.id} href={`${path}${path.includes("?") ? "&" : "?"}filial=${b.id}`} aria-current={b.id === current ? "true" : undefined} className={cn("whitespace-nowrap rounded-full border px-3 py-1.5 text-sm", b.id === current ? "border-brand-700 bg-brand-700 text-white" : "border-line bg-white text-slate-700")}>{b.name}</Link>
      ))}
    </nav>
  );
}
