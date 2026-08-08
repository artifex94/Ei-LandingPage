import { describe, it, expect, afterEach } from "vitest";
import { intentarTomarCorrida, liberarCorrida, msDesdeInicioCorrida } from "./cron-lock";

describe("cron-lock — guarda de solapamiento", () => {
  afterEach(() => {
    liberarCorrida("test-cron");
    liberarCorrida("otro-cron");
  });

  it("la primera corrida toma la marca y la segunda queda afuera", () => {
    expect(intentarTomarCorrida("test-cron", 60_000, 1_000)).toBe(true);
    expect(intentarTomarCorrida("test-cron", 60_000, 5_000)).toBe(false);
  });

  it("liberada la marca, la corrida siguiente entra", () => {
    expect(intentarTomarCorrida("test-cron", 60_000, 1_000)).toBe(true);
    liberarCorrida("test-cron");
    expect(intentarTomarCorrida("test-cron", 60_000, 2_000)).toBe(true);
  });

  it("una marca vencida no bloquea para siempre (corrida que nunca liberó)", () => {
    expect(intentarTomarCorrida("test-cron", 60_000, 1_000)).toBe(true);
    // dentro de la ventana sigue bloqueando…
    expect(intentarTomarCorrida("test-cron", 60_000, 60_000)).toBe(false);
    // …pasada la ventana, la corrida nueva entra igual
    expect(intentarTomarCorrida("test-cron", 60_000, 61_001)).toBe(true);
  });

  it("cada cron tiene su propia marca", () => {
    expect(intentarTomarCorrida("test-cron", 60_000, 1_000)).toBe(true);
    expect(intentarTomarCorrida("otro-cron", 60_000, 1_000)).toBe(true);
  });

  it("msDesdeInicioCorrida informa la antigüedad de la corrida en curso", () => {
    expect(msDesdeInicioCorrida("test-cron", 1_000)).toBeNull();
    intentarTomarCorrida("test-cron", 60_000, 1_000);
    expect(msDesdeInicioCorrida("test-cron", 4_000)).toBe(3_000);
    liberarCorrida("test-cron");
    expect(msDesdeInicioCorrida("test-cron", 4_000)).toBeNull();
  });
});
