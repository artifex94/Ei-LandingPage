import "server-only";

import { prisma } from "@/lib/prisma/client";
import { cargarCatalogo, tarifaEstandarVigente } from "@/lib/servicios/catalogo";
import {
  cuentaPortadoraSugerida,
  dependientesDe,
  opcionesContratables,
  resumirServiciosDelTitular,
  type LineaResumen,
  type ResumenTitular,
} from "@/lib/servicios/resumen";
import { precioVigente, type ContratacionVigente } from "@/lib/tarifario";
import { proximoInicioDeMes } from "@/lib/constants/servicios";

/**
 * Datos del panel "Servicios contratados" — lo consumen la ficha de la cuenta,
 * la ficha del cliente y el portal.
 *
 * Se arma SIEMPRE a nivel titular aunque la pantalla muestre una sola cuenta,
 * porque las reglas del catálogo son de ese alcance: SmartPanics es una app por
 * cliente, la exclusividad y los prerequisitos se evalúan mirando todas sus
 * instalaciones. Un panel que sólo mirara la cuenta ofrecería contratar algo
 * que el titular ya tiene en otro domicilio.
 *
 * Todo sale de UNA query de contrataciones: de ahí se derivan las líneas de
 * cobro (vía `conceptosDeCuenta`), el detalle con ids para las acciones y las
 * opciones ofrecibles. Los `Decimal` se convierten a number en el borde.
 */

export interface ContratacionDetalle {
  id: string;
  servicioCodigo: string;
  servicioNombre: string;
  ambito: string;
  /** `TipoServicio` del catálogo. "" si el servicio ya no está en el catálogo. */
  tipo: string;
  cantidad: number;
  precioPactado: number | null;
  /** Precio de lista a la fecha. null = a cotizar. */
  precioLista: number | null;
  estado: string;
  origen: string;
  /** `YYYY-MM-DD`. */
  vigenteDesde: string;
  vigenteHasta: string | null;
  /**
   * true = confirmada pero todavía no rige (arranca el 1° del mes que viene).
   * La UI NO puede mostrarla como "Activo": el importe no la incluye hasta esa
   * fecha —`conceptosDeCuenta` exige `vigente_desde <= al`— y el cliente vería
   * un servicio activo que no aparece en su total.
   */
  comienzaEnElFuturo: boolean;
  /**
   * true = ya no se cobra (`vigente_hasta <= al`). Con fecha de baja pero
   * TODAVÍA cobrando es false: el intervalo es [desde, hasta) y hasta ese día la
   * contratación sigue sumando al importe. La UI no puede mandarla al historial
   * mientras esto sea false — el cliente leería "Cerrado" sobre algo que paga.
   */
  terminada: boolean;
  /**
   * Sólo para las de tipo ABONO_BASE: importe al que vuelve la instalación si
   * se da de baja (`costo_mensual` de la cuenta, o la tarifa estándar). Cerrar
   * el abono NO deja la cuenta en $0: `conceptosDeCuenta` vuelve al concepto
   * legacy de siempre.
   */
  abonoLegacy: number | null;
  cuentaId: string;
  cuentaDescripcion: string;
  /** Ficha comercial (JSON de `Servicio.metadata`) para mostrar qué incluye. */
  metadata: string | null;
  descripcion: string | null;
  /** Nombres de los servicios vigentes que caerían con éste (prerequisito). */
  dependientes: string[];
}

export interface OpcionPanel {
  codigo: string;
  nombre: string;
  descripcion: string | null;
  /** Ficha comercial (JSON de `Servicio.metadata`). */
  metadata: string | null;
  ambito: string;
  precio: number | null;
  permiteCantidad: boolean;
  contratableOnline: boolean;
  disponible: boolean;
  motivo: string | null;
}

export interface PanelServicios {
  cuentas: { id: string; descripcion: string }[];
  contrataciones: ContratacionDetalle[];
  resumen: ResumenTitular;
  /** Ofrecibles por cuenta portadora: las de ámbito CUENTA dependen de cuál sea. */
  opcionesPorCuenta: Record<string, OpcionPanel[]>;
  /**
   * Ofrecibles de ámbito TITULAR para el PORTAL, ya resueltas contra la cuenta
   * portadora que elegiría el servidor. El cliente no elige instalación.
   */
  opcionesTitular: OpcionPanel[];
  tarifaEstandar: number;
}

type FilaPanel = {
  id: string;
  cuenta_id: string;
  cantidad: number;
  precio_pactado: unknown;
  estado: string;
  origen: string;
  vigente_desde: Date;
  vigente_hasta: Date | null;
  servicio: { codigo: string; nombre: string; ambito: string };
};

function aVigente(fila: FilaPanel): ContratacionVigente {
  return {
    cuenta_id: fila.cuenta_id,
    servicio_codigo: fila.servicio.codigo,
    cantidad: fila.cantidad,
    precio_pactado: fila.precio_pactado === null ? null : Number(fila.precio_pactado),
    estado: fila.estado,
    vigente_desde: fila.vigente_desde,
    vigente_hasta: fila.vigente_hasta,
  };
}

const iso = (f: Date) => f.toISOString().slice(0, 10);

/**
 * `al` resuelve lo que se cobra HOY; `alContratar`, lo que pasaría si se
 * contratara ahora mismo. Son fechas distintas a propósito: toda alta nace con
 * `vigente_desde = proximoInicioDeMes()` (ver src/lib/actions/contrataciones.ts)
 * y el patrón que promueve el catálogo es programar los escalones de precio para
 * el 1°. Resolviendo las opciones a `al`, un servicio cuyo primer escalón arranca
 * el mes que viene se ofrece como "A cotizar" con el botón "Pedir cotización"
 * aunque el día en que empiece a regir tenga precio de lista, y una contratación
 * ya confirmada que todavía no rige no bloquea el alta duplicada.
 */
export async function cargarPanelServicios(
  perfilId: string,
  al: Date = new Date(),
  alContratar: Date = proximoInicioDeMes(al),
): Promise<PanelServicios> {
  const [cuentas, catalogo] = await Promise.all([
    prisma.cuenta.findMany({
      where: { perfil_id: perfilId, estado: { not: "BAJA_DEFINITIVA" } },
      select: { id: true, descripcion: true, costo_mensual: true },
      orderBy: { descripcion: "asc" },
    }),
    cargarCatalogo(),
  ]);

  const [tarifaEstandar, filas] = await Promise.all([
    tarifaEstandarVigente(al, catalogo),
    // Con `cuentas` vacío el `in: []` no trae nada y no hace falta ramificar.
    prisma.cuentaServicio.findMany({
      where: { cuenta_id: { in: cuentas.map((c) => c.id) } },
      orderBy: [{ vigente_desde: "desc" }, { created_at: "desc" }],
      select: {
        id: true,
        cuenta_id: true,
        cantidad: true,
        precio_pactado: true,
        estado: true,
        origen: true,
        vigente_desde: true,
        vigente_hasta: true,
        servicio: { select: { codigo: true, nombre: true, ambito: true } },
      },
    }),
  ]);

  const descripcionPorCuenta = new Map(cuentas.map((c) => [c.id, c.descripcion]));

  // Vigentes del titular (lo que puede chocar con un alta) y vigentes por
  // cuenta: los dos universos que exige `validarContratacion` según el ámbito.
  const vigentesTitular: ContratacionVigente[] = [];
  const vigentesPorCuenta = new Map<string, ContratacionVigente[]>();
  const todasPorCuenta = new Map<string, ContratacionVigente[]>();

  for (const fila of filas) {
    const vigente = aVigente(fila);
    const lista = todasPorCuenta.get(fila.cuenta_id) ?? [];
    lista.push(vigente);
    todasPorCuenta.set(fila.cuenta_id, lista);

    // Una CANCELADA no bloquea nada ni se cobra: es historial.
    if (fila.estado === "CANCELADA") continue;
    if (fila.vigente_hasta !== null && fila.vigente_hasta.getTime() <= al.getTime()) continue;

    vigentesTitular.push(vigente);
    const porCuenta = vigentesPorCuenta.get(fila.cuenta_id) ?? [];
    porCuenta.push(vigente);
    vigentesPorCuenta.set(fila.cuenta_id, porCuenta);
  }

  const costoPorCuenta = new Map(cuentas.map((c) => [c.id, c.costo_mensual]));

  const contrataciones: ContratacionDetalle[] = filas.map((fila) => {
    const servicio = catalogo.get(fila.servicio.codigo);
    const ambito = fila.servicio.ambito;
    const universo =
      ambito === "TITULAR" ? vigentesTitular : vigentesPorCuenta.get(fila.cuenta_id) ?? [];
    const costoMensual = costoPorCuenta.get(fila.cuenta_id) ?? null;

    return {
      id: fila.id,
      servicioCodigo: fila.servicio.codigo,
      servicioNombre: fila.servicio.nombre,
      ambito,
      tipo: servicio?.tipo ?? "",
      cantidad: fila.cantidad,
      precioPactado: fila.precio_pactado === null ? null : Number(fila.precio_pactado),
      // A la fecha desde la que RIGE la contratación, no a hoy: una confirmada
      // que arranca el 1° del mes que viene leería "A cotizar" si su primer
      // escalón de precio empieza ese mismo día.
      precioLista: servicio
        ? precioVigente(
            servicio.precios,
            fila.vigente_desde.getTime() > al.getTime() ? fila.vigente_desde : al,
          )
        : null,
      estado: fila.estado,
      origen: fila.origen,
      vigenteDesde: iso(fila.vigente_desde),
      vigenteHasta: fila.vigente_hasta ? iso(fila.vigente_hasta) : null,
      comienzaEnElFuturo: fila.vigente_desde.getTime() > al.getTime(),
      terminada: fila.vigente_hasta !== null && fila.vigente_hasta.getTime() <= al.getTime(),
      abonoLegacy:
        servicio?.tipo === "ABONO_BASE"
          ? costoMensual === null
            ? tarifaEstandar
            : Number(costoMensual)
          : null,
      cuentaId: fila.cuenta_id,
      cuentaDescripcion: descripcionPorCuenta.get(fila.cuenta_id) ?? "—",
      metadata: servicio?.metadata ?? null,
      descripcion: servicio?.descripcion ?? null,
      dependientes:
        fila.vigente_hasta === null && fila.estado !== "CANCELADA"
          ? dependientesDe(fila.servicio.codigo, universo, catalogo).map(
              (c) => catalogo.get(c.servicio_codigo)?.nombre ?? c.servicio_codigo,
            )
          : [],
    };
  });

  const resumen = resumirServiciosDelTitular({
    cuentas: cuentas.map((c) => ({
      id: c.id,
      descripcion: c.descripcion,
      costoMensual: c.costo_mensual === null ? null : Number(c.costo_mensual),
      contrataciones: todasPorCuenta.get(c.id) ?? [],
    })),
    catalogo,
    tarifaEstandar,
    al,
  });

  // Las de ámbito TITULAR se validan contra TODAS las cuentas del cliente; las
  // de ámbito CUENTA, sólo contra la cuenta portadora. Por eso hay dos llamadas
  // y no una: pasar el universo equivocado ofrecería un servicio que la base va
  // a rechazar, o esconder uno que sí se puede contratar.
  //
  // Las dos se evalúan CUENTA POR CUENTA aunque el universo de las de titular
  // sea el mismo: una expansión sólo se puede contratar en la instalación donde
  // está su prerequisito (ver `validarContratacion`), así que la respuesta
  // cambia según la portadora. El catálogo tiene una decena de filas: recorrerlo
  // una vez por instalación no mueve la aguja.
  const opcionesPorCuenta: Record<string, OpcionPanel[]> = {};
  for (const cuenta of cuentas) {
    const deCuenta = opcionesContratables({
      catalogo,
      vigentes: vigentesPorCuenta.get(cuenta.id) ?? [],
      al: alContratar,
      cuentaId: cuenta.id,
    }).filter((o) => o.servicio.ambito === "CUENTA");

    const deTitular = opcionesContratables({
      catalogo,
      vigentes: vigentesTitular,
      al: alContratar,
      cuentaId: cuenta.id,
    }).filter((o) => o.servicio.ambito === "TITULAR");

    opcionesPorCuenta[cuenta.id] = [...deCuenta, ...deTitular].map((o) => ({
      codigo: o.servicio.codigo,
      nombre: o.servicio.nombre,
      descripcion: o.servicio.descripcion ?? null,
      metadata: o.servicio.metadata ?? null,
      ambito: o.servicio.ambito,
      precio: o.precio,
      permiteCantidad: o.servicio.permite_cantidad,
      contratableOnline: o.servicio.contratable_online ?? false,
      disponible: o.disponible,
      motivo: o.motivo,
    }));
  }

  // Lo que ve el PORTAL: el cliente no elige instalación, así que cada servicio
  // del titular se evalúa contra la cuenta portadora que el servidor elegiría
  // para él (la misma regla que `solicitarContratacion`). Sin esto, un titular
  // con SmartPanics full en su segunda instalación leería "contratalo ahí" sin
  // tener dónde apretar.
  const portadoraPorDefecto = cuentas[0]?.id;
  const opcionesTitular: OpcionPanel[] = [];
  for (const servicio of catalogo.values()) {
    if (servicio.ambito !== "TITULAR" || !servicio.activo) continue;
    const portadora = cuentaPortadoraSugerida({
      servicio,
      vigentes: vigentesTitular,
      porDefecto: portadoraPorDefecto,
      al: alContratar,
    });
    const opcion = (portadora ? opcionesPorCuenta[portadora] ?? [] : []).find(
      (o) => o.codigo === servicio.codigo,
    );
    if (opcion) opcionesTitular.push(opcion);
  }

  return {
    cuentas: cuentas.map((c) => ({ id: c.id, descripcion: c.descripcion })),
    contrataciones,
    resumen,
    opcionesPorCuenta,
    opcionesTitular,
    tarifaEstandar,
  };
}

/** Líneas de una sola cuenta (ficha de cuenta y /portal/cuentas/[id]). */
export function lineasDeCuenta(resumen: ResumenTitular, cuentaId: string): LineaResumen[] {
  const propias = resumen.cuentas.find((c) => c.id === cuentaId)?.lineas ?? [];
  // Las de ámbito TITULAR se cobran en su cuenta portadora: si es ésta, forman
  // parte de lo que paga esta instalación aunque el servicio sea del cliente.
  const portadas = resumen.lineasTitular.filter((l) => l.cuentaId === cuentaId);
  return [...propias, ...portadas];
}
