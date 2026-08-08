import { describe, expect, it } from "vitest";
import { validarPlanilla, type ArchivoSubido } from "./subida";
import { MAX_UPLOAD_BYTES } from "@/lib/constants/billing";

const ORIGEN = { que: "la planilla que descargás de Treinta", desde: "Treinta" };

function archivo(parcial: Partial<ArchivoSubido> = {}): ArchivoSubido {
  return {
    nombre: "consolidado.xlsx",
    tipo: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    tamano: 12_345,
    ...parcial,
  };
}

describe("validarPlanilla", () => {
  it("acepta el .xlsx que baja el navegador", () => {
    expect(validarPlanilla(archivo(), ORIGEN)).toBeNull();
  });

  it("acepta el .xls con MIME vacío: Windows sin la asociación registrada", () => {
    expect(validarPlanilla(archivo({ nombre: "cuentas.xls", tipo: "" }), ORIGEN)).toBeNull();
  });

  it("acepta el reporte de SoftGuard, que baja como HTML con extensión .xls", () => {
    expect(validarPlanilla(archivo({ nombre: "cuentas.xls", tipo: "text/html" }), ORIGEN)).toBeNull();
  });

  it("rechaza cuando no llegó nada", () => {
    expect(validarPlanilla(null, ORIGEN)).toBe("No se recibió ningún archivo.");
  });

  it("rechaza un archivo vacío", () => {
    expect(validarPlanilla(archivo({ tamano: 0 }), ORIGEN)).toBe("No se recibió ningún archivo.");
  });

  it("nombra el origen esperado cuando la extensión no sirve", () => {
    const error = validarPlanilla(archivo({ nombre: "consolidado.pdf" }), ORIGEN);

    expect(error).toContain("la planilla que descargás de Treinta");
  });

  it("dice de dónde volver a bajarlo cuando el tipo no cierra", () => {
    const error = validarPlanilla(archivo({ tipo: "application/zip" }), ORIGEN);

    expect(error).toContain("desde Treinta");
  });

  it("rechaza lo que pasa los 5 MB", () => {
    expect(validarPlanilla(archivo({ tamano: MAX_UPLOAD_BYTES + 1 }), ORIGEN)).toBe(
      "El archivo supera los 5 MB.",
    );
  });

  it("mira la extensión sin distinguir mayúsculas", () => {
    expect(validarPlanilla(archivo({ nombre: "CONSOLIDADO.XLSX" }), ORIGEN)).toBeNull();
  });
});
