import { describe, expect, it } from "vitest";
import {
  conSigno,
  cuentas,
  distintivoConfianza,
  distintivoDecision,
  etiquetaCandidato,
  explicacionDiferencia,
  fechaDeExport,
  motivoDeSenal,
  pesos,
} from "./presentacion";
import type { CandidatoTitular, ConfianzaMatch, EstadoDecision, SenalMatch } from "./tipos";

const CONFIANZAS: ConfianzaMatch[] = [
  "DECIDIDA",
  "ALTA",
  "MEDIA_CONFIRMADA",
  "MEDIA",
  "BAJA",
  "SIN_CANDIDATO",
];

const ESTADOS: EstadoDecision[] = ["PENDIENTE", "VINCULADO", "DESCARTADO", "SIN_CLIENTE", "IGNORADO"];

const SENALES: SenalMatch[] = [
  "codigo_abonado",
  "nombre_exacto",
  "acronimo",
  "tokens",
  "decision_previa",
];

/** El vocabulario del modelo de datos NO puede filtrarse a la pantalla. */
const JERGA = [
  "PENDIENTE",
  "VINCULADO",
  "DESCARTADO",
  "SIN_CLIENTE",
  "IGNORADO",
  "MEDIA_CONFIRMADA",
  "SIN_CANDIDATO",
  "contacto_norm",
  "perfil_id",
  "VinculoExterno",
  "containment",
  "token",
  "score",
  "null",
];

function candidato(nombre: string, cuentasEnBase: number, senal: SenalMatch): CandidatoTitular {
  return {
    perfil_id: "p-1",
    nombre,
    cuentas_en_base: cuentasEnBase,
    score: 1,
    senal,
    detalle: "",
    evidencia_fragil: false,
  };
}

describe("triple canal", () => {
  it("cada nivel de confianza trae texto, ícono y color: el color nunca va solo", () => {
    for (const nivel of CONFIANZAS) {
      const d = distintivoConfianza(nivel);
      expect(d.etiqueta.length).toBeGreaterThan(0);
      expect(d.glosa.length).toBeGreaterThan(0);
      expect(d.icono.length).toBeGreaterThan(0);
      expect(d.variante.length).toBeGreaterThan(0);
    }
  });

  it("cada estado de decisión también", () => {
    for (const estado of ESTADOS) {
      const d = distintivoDecision(estado);
      expect(d.etiqueta.length).toBeGreaterThan(0);
      expect(d.glosa.length).toBeGreaterThan(0);
      expect(d.icono.length).toBeGreaterThan(0);
    }
  });

  it("dos niveles distintos nunca comparten etiqueta: el texto tiene que alcanzar solo", () => {
    // Si dos niveles dijeran lo mismo, quien no distingue los colores no podría
    // diferenciarlos — que es exactamente lo que el triple canal viene a evitar.
    const etiquetas = CONFIANZAS.map((n) => distintivoConfianza(n).etiqueta);
    expect(new Set(etiquetas).size).toBe(CONFIANZAS.length);
  });

  it("lo que pide revisión y lo que no se distinguen también por ícono", () => {
    const seguro = distintivoConfianza("ALTA");
    const dudoso = distintivoConfianza("MEDIA");
    expect(seguro.icono).not.toBe(dudoso.icono);
    expect(seguro.variante).not.toBe(dudoso.variante);
  });
});

describe("nada de jerga interna en pantalla", () => {
  it("ninguna etiqueta ni glosa de confianza usa vocabulario del modelo de datos", () => {
    for (const nivel of CONFIANZAS) {
      const d = distintivoConfianza(nivel);
      for (const palabra of JERGA) {
        expect(d.etiqueta).not.toContain(palabra);
        expect(d.glosa).not.toContain(palabra);
      }
    }
  });

  it("ninguna etiqueta ni glosa de decisión tampoco", () => {
    for (const estado of ESTADOS) {
      const d = distintivoDecision(estado);
      for (const palabra of JERGA) {
        expect(d.etiqueta).not.toContain(palabra);
        expect(d.glosa).not.toContain(palabra);
      }
    }
  });

  it("las señales se explican con palabras, no con el nombre de la variante", () => {
    for (const senal of SENALES) {
      const motivo = motivoDeSenal(senal);
      expect(motivo.length).toBeGreaterThan(0);
      expect(motivo).not.toContain(senal);
    }
  });
});

describe("etiquetaCandidato", () => {
  it("dice quién es, cuánto le factura el portal y por qué lo trajo el sistema", () => {
    expect(etiquetaCandidato(candidato("Zaragoza Hnos", 3, "nombre_exacto"))).toBe(
      "Zaragoza Hnos — 3 cuentas — el nombre es idéntico",
    );
  });

  it("un titular de una sola cuenta no dice «1 cuentas»", () => {
    expect(etiquetaCandidato(candidato("Andres", 1, "tokens"))).toBe(
      "Andres — 1 cuenta — coinciden palabras del nombre",
    );
  });
});

describe("formatos", () => {
  it("el signo es parte del dato: un +3 no se lee igual que un 3", () => {
    expect(conSigno(3)).toBe("+3");
    expect(conSigno(-2)).toBe("-2");
    expect(conSigno(0)).toBe("0");
  });

  it("los pesos van con separador de miles argentino y sin centavos", () => {
    expect(pesos(20000)).toBe("$20.000");
    expect(pesos(20000.4)).toBe("$20.000");
  });

  it("plural de cuentas", () => {
    expect(cuentas(0)).toBe("0 cuentas");
    expect(cuentas(1)).toBe("1 cuenta");
    expect(cuentas(2)).toBe("2 cuentas");
  });

  it("la diferencia de cuentas se explica escrita: el número solo no dice de qué lado está el más", () => {
    expect(explicacionDiferencia(2)).toBe("Treinta le factura 2 cuentas más de las que tiene en el portal.");
    expect(explicacionDiferencia(-1)).toBe("En el portal tiene 1 cuenta más de las que Treinta le factura.");
    expect(explicacionDiferencia(0)).toBe(
      "Coinciden: Treinta le factura las mismas cuentas que tiene en el portal.",
    );
  });

  it("la fecha del export se lee en UTC: con el huso argentino mostraría el día anterior", () => {
    // Caso real y del peor tipo: el 1 de agosto es el borde del período. Con el
    // formateador horario de Argentina esta fecha figuraría como 31/07 y la
    // línea parecería de otro mes.
    expect(fechaDeExport(new Date(Date.UTC(2026, 7, 1)))).toBe("01/08/2026");
    expect(fechaDeExport(new Date(Date.UTC(2026, 7, 7)))).toBe("07/08/2026");
  });
});
