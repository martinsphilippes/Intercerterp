import { describe, it, expect, beforeEach } from "vitest";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import type { Ctx } from "@/lib/core/ctx";
import type { MemoryStore } from "@/lib/db/memory-store";
import { setSetting } from "@/lib/core/settings";
import { UNITS_V2 } from "@/lib/modules/units-v2.generated";
import { realTestReadiness } from "@/domain/release/real-test";
import { CTE_SETTINGS_KEY } from "@/domain/transport/cte";
import { CIOT_SETTINGS_KEY } from "@/domain/transport/ciot";
import { saveDriver, saveVehicle } from "@/domain/transport/fleet";

/** Fase 7: o que falta para o teste real — só leitura, por filial, sem liberar nada no catálogo. */

let store: MemoryStore;
let refs: DemoRefs;
let admin: Ctx;
const NEW_UNITS = ["46.11", "07.18", "04.05", "04.04", "04.27"];

beforeEach(async () => {
  store = freshStore();
  refs = await seedBase(store);
  admin = await refs.ctxFor("admin", "matriz");
});

describe("teste real — o que falta", () => {
  it("lista as cinco entregas novas, todas ainda não vendáveis, com o que depende de fora", async () => {
    const r = await realTestReadiness(admin, null);
    expect(r.units.map((u) => u.code)).toEqual(NEW_UNITS);
    for (const u of r.units) {
      expect(u.sellable).toBe(false);
      expect(u.devStatus).toBe("EXT");
      expect(u.ready).toBe(false);
    }
    const ciot = r.units.find((u) => u.code === "04.27")!;
    expect(ciot.external.join(" ")).toContain("código da operação");
    expect(r.base.find((b) => b.label.includes("Certificado"))!.ok).toBe(false);
  });

  it("marca o que já foi configurado na filial (RNTRC, modo do CIOT, veículo e motorista)", async () => {
    await setSetting(store, admin.companyId, refs.branches.matriz.id, CTE_SETTINGS_KEY, { rntrc: "12345678" });
    await setSetting(store, admin.companyId, refs.branches.matriz.id, CIOT_SETTINGS_KEY, { provider: "antt" });
    await saveVehicle(admin, null, { kind: "traction", plate: "ABC1D23", tareKg: 3000, capacityKg: 5000, bodyType: "01", cargoBody: "02", uf: "SP", renavam: "12345678901" });
    await saveDriver(admin, null, { name: "José da Silva", cpf: "52998224725" });
    const r = await realTestReadiness(admin, null);
    const item = (code: string, label: string) => r.units.find((u) => u.code === code)!.items.find((i) => i.label.includes(label))!.ok;
    expect(item("04.04", "RNTRC")).toBe(true);
    expect(item("04.27", "ANTT direto")).toBe(true);
    expect(item("04.05", "veículo de tração")).toBe(true);
    expect(item("04.05", "motorista")).toBe(true);
    expect(item("04.05", "SEFAZ direto")).toBe(false);
    // a outra filial não vê a configuração da matriz
    const shop = await refs.ctxFor("admin", "shopping");
    const other = await realTestReadiness(shop, null);
    expect(other.units.find((u) => u.code === "04.27")!.items.find((i) => i.label.includes("ANTT direto"))!.ok).toBe(false);
  });

  it("exige a permissão própria", async () => {
    const op: Ctx = { ...admin, user: { ...admin.user, isAdmin: false, actions: [] } as Ctx["user"] };
    await expect(realTestReadiness(op, null)).rejects.toThrow();
  });

  it("nenhuma entrega nova foi marcada como vendável ou OP antes do teste real", () => {
    for (const code of NEW_UNITS) {
      const u = UNITS_V2.find((x) => x.code === code)!;
      expect(u.sellable, code).toBe(false);
      expect(u.devStatus, code).not.toBe("OP");
    }
  });
});
