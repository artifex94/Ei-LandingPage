import { describe, expect, it } from "vitest";
import {
  conSigno,
  cuentas,
  detalleGrupoBrecha,
  distintivoConfianza,
  distintivoDecision,
  distintivoEstadoCuenta,
  distintivoFaltante,
  distintivoFuerza,
  etiquetaCandidato,
  explicacionCandidatas,
  explicacionDiferencia,
  faltanCuentas,
  fechaDeExport,
  lecturasCuentasDeMas,
  motivoDeSenal,
  motivoFaltanteDudoso,
  pesos,
  tituloGrupoBrecha,
  veredictoSubfacturacion,
} from "./presentacion";
import type { ClaseBrecha, FuerzaEvidencia } from "./brecha";
import type { ConfianzaFaltante, MotivoDudoso } from "./faltantes";
import type { CandidatoTitular, ConfianzaMatch, EstadoDecision, SenalMatch } from "./tipos";

const FUERZAS: FuerzaEvidencia[] = ["FUERTE", "MEDIA", "DEBIL"];

const CLASES_BRECHA: ClaseBrecha[] = ["FACTURADAS", "RECLAMADAS", "SIN_RASTRO"];

const ESTADOS_CUENTA = ["ACTIVA", "SUSPENDIDA_PAGO", "EN_MANTENIMIENTO", "BAJA_DEFINITIVA"];

const CONFIANZAS_FALTANTE: ConfianzaFaltante[] = ["ALTA", "MEDIA", "BAJA", "SIN_CANDIDATA"];

const MOTIVOS_DUDOSOS: MotivoDudoso[] = ["una_sola_palabra", "cuenta_disputada"];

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

  it("cada estado de cuenta trae los tres canales", () => {
    for (const estado of ESTADOS_CUENTA) {
      const d = distintivoEstadoCuenta(estado);
      expect(d.etiqueta.length).toBeGreaterThan(0);
      expect(d.glosa.length).toBeGreaterThan(0);
      expect(d.icono.length).toBeGreaterThan(0);
    }
  });

  it("un estado de cuenta que la pantalla no conoce no se inventa un significado", () => {
    const d = distintivoEstadoCuenta("ALGO_NUEVO");
    expect(d.etiqueta).not.toContain("ALGO_NUEVO");
    expect(d.glosa.length).toBeGreaterThan(0);
  });

  it("cada nivel de propuesta de alta trae los tres canales", () => {
    for (const nivel of CONFIANZAS_FALTANTE) {
      const d = distintivoFaltante(nivel);
      expect(d.etiqueta.length).toBeGreaterThan(0);
      expect(d.glosa.length).toBeGreaterThan(0);
      expect(d.icono.length).toBeGreaterThan(0);
    }
  });

  it("los niveles de propuesta de alta se distinguen por texto y por ícono", () => {
    const etiquetas = CONFIANZAS_FALTANTE.map((n) => distintivoFaltante(n).etiqueta);
    const iconos = CONFIANZAS_FALTANTE.map((n) => distintivoFaltante(n).icono);
    expect(new Set(etiquetas).size).toBe(CONFIANZAS_FALTANTE.length);
    expect(new Set(iconos).size).toBe(CONFIANZAS_FALTANTE.length);
  });

  it("lo que se confirma de una y lo que hay que ir a mirar no comparten color", () => {
    expect(distintivoFaltante("ALTA").variante).not.toBe(distintivoFaltante("BAJA").variante);
    expect(distintivoFaltante("MEDIA").variante).not.toBe(distintivoFaltante("BAJA").variante);
  });

  it("cada motivo de duda dice QUÉ hay que confirmar, y no se repite", () => {
    const textos = MOTIVOS_DUDOSOS.map(motivoFaltanteDudoso);
    for (const texto of textos) {
      expect(texto.length).toBeGreaterThan(0);
      expect(texto).toContain("SoftGuard");
    }
    expect(new Set(textos).size).toBe(MOTIVOS_DUDOSOS.length);
  });

  it("lo que pide revisión y lo que no se distinguen también por ícono", () => {
    const seguro = distintivoConfianza("ALTA");
    const dudoso = distintivoConfianza("MEDIA");
    expect(seguro.icono).not.toBe(dudoso.icono);
    expect(seguro.variante).not.toBe(dudoso.variante);
  });
});

describe("explicacionCandidatas", () => {
  it("con más candidatas que faltantes hay algo que elegir", () => {
    expect(explicacionCandidatas(3, 1)).toContain("elegí cuál");
  });

  it("con MENOS candidatas que faltantes no manda a elegir: manda a cargar a mano", () => {
    // Es el caso que dejaba la fila sin salida: una sola opción y el texto
    // pidiendo elegir entre ellas.
    const texto = explicacionCandidatas(1, 2);
    expect(texto).not.toContain("elegí cuál");
    expect(texto).toContain("a mano");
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

  it("los estados de cuenta se dicen en criollo, no con el valor de la base", () => {
    for (const estado of ESTADOS_CUENTA) {
      const d = distintivoEstadoCuenta(estado);
      expect(d.etiqueta).not.toContain(estado);
      expect(d.etiqueta).not.toContain("_");
    }
  });

  it("las propuestas de alta tampoco nombran el modelo de datos", () => {
    for (const nivel of CONFIANZAS_FALTANTE) {
      const d = distintivoFaltante(nivel);
      for (const palabra of [...JERGA, "softguard_ref", "SIN_CANDIDATA"]) {
        expect(d.etiqueta).not.toContain(palabra);
        expect(d.glosa).not.toContain(palabra);
      }
    }
  });
});

describe("la brecha, dicha en pantalla", () => {
  it("cada nivel de evidencia trae los tres canales y se distingue por los tres", () => {
    const etiquetas = FUERZAS.map((f) => distintivoFuerza(f).etiqueta);
    const iconos = FUERZAS.map((f) => distintivoFuerza(f).icono);
    const variantes = FUERZAS.map((f) => distintivoFuerza(f).variante);

    for (const fuerza of FUERZAS) {
      const d = distintivoFuerza(fuerza);
      expect(d.etiqueta.length).toBeGreaterThan(0);
      expect(d.glosa.length).toBeGreaterThan(0);
    }
    expect(new Set(etiquetas).size).toBe(FUERZAS.length);
    expect(new Set(iconos).size).toBe(FUERZAS.length);
    expect(new Set(variantes).size).toBe(FUERZAS.length);
  });

  it("ningún nivel de evidencia afirma que la cuenta esté de baja", () => {
    // La planilla es de DEUDAS: ni con las tres señales se puede afirmar una
    // baja. Lo máximo que puede decir la etiqueta más alta es cuántas señales
    // hay, y la glosa tiene que terminar en una llamada, no en una acción.
    for (const fuerza of FUERZAS) {
      const d = distintivoFuerza(fuerza);
      for (const palabra of ["dar de baja", "está de baja", "no es cliente"]) {
        expect(d.etiqueta.toLowerCase()).not.toContain(palabra);
        expect(d.glosa.toLowerCase()).not.toContain(palabra);
      }
    }
  });

  it("los tres grupos tienen título y explicación propios, sin jerga", () => {
    const titulos = CLASES_BRECHA.map(tituloGrupoBrecha);

    for (const clase of CLASES_BRECHA) {
      expect(tituloGrupoBrecha(clase).length).toBeGreaterThan(0);
      expect(detalleGrupoBrecha(clase).length).toBeGreaterThan(0);
      for (const palabra of [...JERGA, clase]) {
        expect(tituloGrupoBrecha(clase)).not.toContain(palabra);
        expect(detalleGrupoBrecha(clase)).not.toContain(palabra);
      }
    }
    expect(new Set(titulos).size).toBe(CLASES_BRECHA.length);
  });

  it("el grupo sin rastro dice que es un techo, no una certeza", () => {
    expect(detalleGrupoBrecha("SIN_RASTRO")).toContain("techo");
    expect(detalleGrupoBrecha("SIN_RASTRO")).toContain("pagado");
  });

});

describe("veredictoSubfacturacion", () => {
  it("no afirma que se pierda plata si Treinta no factura más de lo que el portal cobra", () => {
    // El cliente de 9 cuentas al que Treinta le factura 7 y el portal le cobra
    // 8: suspender otra no deja ninguna cuota de Treinta sin cobrar.
    const veredicto = veredictoSubfacturacion({
      cuentasEnTreinta: 7,
      cuentasCobradasDelTitular: 8,
      treintaFacturaDeMas: 0,
    });

    expect(veredicto.alerta).toBe(false);
    expect(`${veredicto.titulo} ${veredicto.detalle}`).not.toContain("seguro");
    expect(veredicto.detalle).toContain("nunca cuáles");
  });

  it("sólo alerta cuando Treinta factura MÁS cuentas de las que el portal cobra", () => {
    const veredicto = veredictoSubfacturacion({
      cuentasEnTreinta: 3,
      cuentasCobradasDelTitular: 1,
      treintaFacturaDeMas: 2,
    });

    expect(veredicto.alerta).toBe(true);
    expect(veredicto.titulo).toContain("2 cuentas");
  });

  it("el titular ausente sigue diciendo que la planilla es de deudas", () => {
    const veredicto = veredictoSubfacturacion({
      cuentasEnTreinta: 0,
      cuentasCobradasDelTitular: 1,
      treintaFacturaDeMas: 0,
    });

    expect(veredicto.alerta).toBe(false);
    expect(veredicto.detalle).toContain("deudas");
  });
});

describe("lecturasCuentasDeMas", () => {
  it("da las TRES lecturas, no sólo la que empuja a dar de baja", () => {
    const lecturas = lecturasCuentasDeMas("agosto 2026");

    expect(lecturas).toHaveLength(3);
    for (const lectura of lecturas) {
      expect(lectura.titulo.length).toBeGreaterThan(0);
      expect(lectura.detalle.length).toBeGreaterThan(0);
    }
  });

  it("la primera es la más probable y la que no obliga a tocar nada", () => {
    const [primera] = lecturasCuentasDeMas("agosto 2026");

    expect(primera.titulo).toContain("pagó");
    expect(primera.detalle).toContain("agosto 2026");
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

  it("el verbo concuerda con el número: nunca «le faltan 1 cuenta»", () => {
    expect(faltanCuentas(1)).toBe("falta 1 cuenta");
    expect(faltanCuentas(3)).toBe("faltan 3 cuentas");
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
