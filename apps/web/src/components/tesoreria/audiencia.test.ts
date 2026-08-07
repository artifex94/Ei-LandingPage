import { describe, it, expect } from "vitest";
import {
  CONFIG_AUDIENCIA,
  configDe,
  type AudienciaTesoreria,
  type ConfigAudiencia,
} from "./audiencia";

const AUDIENCIAS: AudienciaTesoreria[] = ["ADMIN", "COBROS"];

/** Claves de href que toda audiencia debe resolver a una ruta concreta. */
const CLAVES_HREF_OBLIGATORIAS = [
  "pagosHref",
  "morosidadHref",
  "tesoreriaHref",
  "conciliacionHref",
] as const satisfies readonly (keyof ConfigAudiencia)[];

describe("CONFIG_AUDIENCIA", () => {
  it("define exactamente las dos audiencias reales del módulo", () => {
    expect(Object.keys(CONFIG_AUDIENCIA).sort()).toEqual(["ADMIN", "COBROS"]);
  });

  it("las dos audiencias tienen el MISMO shape (paridad de claves)", () => {
    const clavesAdmin = Object.keys(CONFIG_AUDIENCIA.ADMIN).sort();
    const clavesCobros = Object.keys(CONFIG_AUDIENCIA.COBROS).sort();
    expect(clavesCobros).toEqual(clavesAdmin);
  });

  it.each(AUDIENCIAS)("%s resuelve todos los hrefs obligatorios a rutas absolutas", (audiencia) => {
    const cfg = configDe(audiencia);
    for (const clave of CLAVES_HREF_OBLIGATORIAS) {
      expect(cfg[clave], `${audiencia}.${clave}`).toMatch(/^\//);
    }
    expect(cfg.basePath).toMatch(/^\//);
  });

  it.each(AUDIENCIAS)("%s cuelga todos sus hrefs de su propio basePath", (audiencia) => {
    const cfg = configDe(audiencia);
    for (const clave of CLAVES_HREF_OBLIGATORIAS) {
      expect(cfg[clave].startsWith(cfg.basePath), `${audiencia}.${clave}`).toBe(true);
    }
  });

  it("ningún href de COBROS apunta al panel admin", () => {
    const cobros = CONFIG_AUDIENCIA.COBROS;
    const hrefs = Object.values(cobros).filter((v): v is string => typeof v === "string");
    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) {
      expect(href.startsWith("/admin"), href).toBe(false);
    }
  });

  it("facturación existe solo en ADMIN (en COBROS es null, no una ruta rota)", () => {
    expect(CONFIG_AUDIENCIA.ADMIN.facturacionHref).toBe("/admin/facturacion");
    expect(CONFIG_AUDIENCIA.COBROS.facturacionHref).toBeNull();
  });

  it("la morosidad de cobros es el home del área, no una subruta inexistente", () => {
    expect(CONFIG_AUDIENCIA.COBROS.morosidadHref).toBe("/cobros");
  });

  it("las dos audiencias muestran la guía contextual", () => {
    expect(CONFIG_AUDIENCIA.ADMIN.mostrarTutorial).toBe(true);
    expect(CONFIG_AUDIENCIA.COBROS.mostrarTutorial).toBe(true);
  });

  it("configDe devuelve la entrada del mapa", () => {
    expect(configDe("ADMIN")).toBe(CONFIG_AUDIENCIA.ADMIN);
    expect(configDe("COBROS")).toBe(CONFIG_AUDIENCIA.COBROS);
  });
});
