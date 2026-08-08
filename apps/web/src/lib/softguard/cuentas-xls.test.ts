import { describe, expect, it } from "vitest";
import { filasDeDatos, leerCuentasSoftguard, normalizarHeaders, strVal } from "./cuentas-xls";

/**
 * El reporte real de SoftGuard baja como una tabla HTML con extensión .xls, no
 * como una planilla. Los fixtures imitan eso porque es el caso que llega de
 * verdad: si el lector sólo soportara .xlsx, la subida moriría con "formato
 * desconocido" contra el archivo que la central genera.
 */
function reporteHtml(filas: string[]): Buffer {
  return Buffer.from(
    `<!DOCTYPE html><html><body><table>
      <tr><th>Dealer/Cuenta</th><th>Nombre</th><th>Calle</th><th>Localidad</th><th>Provincia-Estado</th><th>Código Postal</th></tr>
      ${filas.join("\n")}
    </table></body></html>`,
    "utf8",
  );
}

function fila(...celdas: string[]): string {
  return `<tr>${celdas.map((c) => `<td>${c}</td>`).join("")}</tr>`;
}

describe("leerCuentasSoftguard", () => {
  it("saca el código, el nombre y la dirección de cada cuenta", () => {
    const lectura = leerCuentasSoftguard(
      reporteHtml([fila("ESI-0190", "TECNO VIC", "Rawson 255", "Victoria", "Entre Ríos", "3153")]),
    );

    expect(lectura.cuentas).toEqual([
      {
        ref: "ESI-0190",
        nombre: "TECNO VIC",
        calle: "Rawson 255",
        localidad: "Victoria",
        provincia: "Entre Ríos",
        codigoPostal: "3153",
      },
    ]);
  });

  it("saltea las cuentas internas de la central en vez de ofrecerlas como clientes", () => {
    const lectura = leerCuentasSoftguard(
      reporteHtml([
        fila("ESI-0000", "EVENTOS RECEPTOR", "", "", "", ""),
        fila("ESI-0190", "Tecno Vic", "", "", "", ""),
      ]),
    );

    expect(lectura.cuentas.map((c) => c.ref)).toEqual(["ESI-0190"]);
    expect(lectura.excluidas).toEqual(["ESI-0000"]);
  });

  it("desarma las entidades HTML que la central mete en las celdas", () => {
    const [cuenta] = leerCuentasSoftguard(
      reporteHtml([fila("ESI-0190", "Zaragoza &amp; Hnos", "Rawson&nbsp;255", "Victoria", "", "")]),
    ).cuentas;

    expect(cuenta.nombre).toBe("Zaragoza & Hnos");
    expect(cuenta.calle).toBe("Rawson 255");
  });

  it("las celdas vacías quedan en null, no en cadena vacía", () => {
    const [cuenta] = leerCuentasSoftguard(reporteHtml([fila("ESI-0190", "Tecno Vic", "", "", "", "")])).cuentas;

    expect(cuenta.calle).toBeNull();
    expect(cuenta.localidad).toBeNull();
  });

  it("descarta las filas sin código de abonado", () => {
    const lectura = leerCuentasSoftguard(
      reporteHtml([fila("", "Fila basura", "", "", "", ""), fila("ESI-0190", "Tecno Vic", "", "", "", "")]),
    );

    expect(lectura.cuentas).toHaveLength(1);
  });

  it("TIRA si el archivo no tiene la columna del código: vacío se leería como «no falta nada»", () => {
    const sinDealer = Buffer.from(
      `<!DOCTYPE html><table><tr><th>Nombre</th></tr><tr><td>Tecno Vic</td></tr></table>`,
      "utf8",
    );

    expect(() => leerCuentasSoftguard(sinDealer)).toThrow(/Dealer\/Cuenta/);
  });
});

describe("normalizarHeaders", () => {
  it("traduce los encabezados de SoftGuard sin importar mayúsculas ni espacios", () => {
    const fila = normalizarHeaders({ "  Dealer/Cuenta ": "ESI-0190", "Provincia-Estado": "Entre Ríos" });

    expect(fila["softguard_ref"]).toBe("ESI-0190");
    expect(fila["provincia"]).toBe("Entre Ríos");
  });

  it("una columna desconocida se conserva en minúsculas en vez de perderse", () => {
    expect(normalizarHeaders({ "Columna Nueva": "algo" })["columna nueva"]).toBe("algo");
  });
});

describe("filasDeDatos", () => {
  it("con el encabezado ya usado como claves, todas las filas son datos", () => {
    const filas = [{ "Dealer/Cuenta": "ESI-0190" }, { "Dealer/Cuenta": "ESI-0191" }];

    expect(filasDeDatos(filas)).toHaveLength(2);
  });

  it("cuando el encabezado quedó como primera fila de datos, se saltea", () => {
    const filas = [{ a: "Dealer/Cuenta" }, { a: "ESI-0190" }];

    expect(filasDeDatos(filas)).toEqual([{ a: "ESI-0190" }]);
  });
});

describe("strVal", () => {
  it("null y undefined valen cadena vacía, nunca el texto «null»", () => {
    expect(strVal(null)).toBe("");
    expect(strVal(undefined)).toBe("");
    expect(strVal("  ESI-0190 ")).toBe("ESI-0190");
  });
});
