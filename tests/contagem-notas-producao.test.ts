import { describe, expect, it, vi } from "vitest";
import { freshStore } from "./helpers";
import { seedBase } from "@/domain/seed/base";
import { listAll } from "@/lib/db";
import { createCompanyWithDefaults } from "@/domain/setup";
import { runProductionEmittersOnce } from "@/domain/maintenance/production-emitters-census";

describe("contagem de empresas que emitem em produção", () => {
  it("conta só empresa real com nota autorizada em produção; só escreve números; fora da data não roda", async () => {
    const store = freshStore();
    const refs = await seedBase(store);
    const mk = async (key: string, regime: string) => {
      const c = (await createCompanyWithDefaults(store, { name: `Loja ${key}`, key })).company;
      await store.update("companies", c.id, { isDemo: false, regime });
      return c.id as string;
    };
    const [a, b, only] = [await mk("um", "simples"), await mk("dois", "presumido"), await mk("tres", "simples")];
    const total = (await listAll(store, "companies")).filter((c) => !c.isDemo).length;
    const doc = (companyId: string, ref: string, d: Record<string, any>) => store.create("fiscal_documents", { companyId, ref, model: "nfce", environment: "producao", status: "authorized", isSimulated: false, issuedAt: "2026-12-20T10:00:00.000Z", total: 1, ...d });
    await doc(a, "n1", {});
    await doc(a, "n2", { model: "nfe" });
    await doc(b, "n3", { issuedAt: "2026-01-10T10:00:00.000Z" });
    await doc(only, "n4", { environment: "homologacao" });
    await doc(only, "n5", { status: "rejected" });
    await doc(refs.company.id, "n6", {});
    await store.update("companies", refs.company.id, { isDemo: true });
    const before = JSON.stringify(await listAll(store, "fiscal_documents"));
    const spy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    expect(await runProductionEmittersOnce(store, new Date("2026-12-22T03:17:00Z"))).toBe(false);
    expect(spy).not.toHaveBeenCalled();
    expect(await runProductionEmittersOnce(store, new Date("2026-12-23T03:17:00Z"))).toBe(true);
    const line = String(spy.mock.calls[0][0]);
    spy.mockRestore();
    const r = JSON.parse(line.slice(line.indexOf("] ") + 2));
    expect(r).toMatchObject({ completo: 1, jaEmitiram: 2, emitiram90d: 1, porModelo: { nfe: 1, nfce: 2, nfse: 0 }, porRegime: { simples: 1, mei: 0, normal: 1 } });
    expect(r.empresasReais).toBe(total - (refs.company.isDemo ? 0 : 1));
    for (const secret of [a, b, only, "Loja"]) expect(line).not.toContain(secret);
    expect(JSON.stringify(await listAll(store, "fiscal_documents"))).toBe(before);
  });
});
