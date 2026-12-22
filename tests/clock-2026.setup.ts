import { afterAll, expect, vi } from "vitest";

/**
 * `tax-reform.test.ts` confere as regras de 2026 usando a data do dia. A partir de 01/01/2027 a regra é outra
 * (regras-assumidas §88), então, só nesse arquivo e só depois dessa data, o relógio fica parado em 22/12/2026.
 * As regras de 2027 são conferidas em `reforma-2027.test.ts`.
 */
if (Date.now() >= Date.parse("2027-01-01T00:00:00Z") && /tax-reform\.test\.ts$/.test(String(expect.getState().testPath ?? ""))) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-22T15:00:00Z"));
  afterAll(() => void vi.useRealTimers());
}
