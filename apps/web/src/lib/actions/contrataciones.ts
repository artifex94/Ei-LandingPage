"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma/client";
import { registrarAudit, registrarAuditTx } from "@/lib/audit";
import { accionAdmin } from "@/lib/auth/guard";
import { requireSesion } from "@/lib/auth/session";
import { validarContratacion, precioVigente, type ContratacionVigente } from "@/lib/tarifario";
import {
  cargarCatalogo,
  contratacionesDelTitular,
  contratacionesVigentes,
  tarifaEstandarVigente,
} from "@/lib/servicios/catalogo";
import { cuentaPortadoraSugerida } from "@/lib/servicios/resumen";
import { fechaCorta, parsearFechaISO, pesos, proximoInicioDeMes } from "@/lib/constants/servicios";

/**
 * Alta, confirmación, rechazo y baja de contrataciones.
 *
 * Dos caminos que terminan en la MISMA tabla:
 *   - ADMIN (back office): crea directamente ACTIVA, origen ADMIN.
 *   - CLIENTE (portal): crea SOLICITADA, origen PORTAL, y sólo de servicios con
 *     `contratable_online`. Un humano la revisa antes de que empiece a cobrar.
 *
 * Ninguno de los dos reimplementa las reglas del catálogo: exclusividad,
 * prerequisitos, duplicados y cantidad los decide `validarContratacion`
 * (src/lib/tarifario.ts), que es puro y está testeado. Acá sólo se arma la
 * lista de contrataciones del ÁMBITO correcto —todas las cuentas del titular
 * para un servicio de ámbito TITULAR, sólo la cuenta para uno de ámbito
 * CUENTA— y se traduce el resultado a un mensaje.
 *
 * Cuándo empieza a regir: por defecto, el 1° del mes que viene. El sistema no
 * prorratea, así que arrancar a mitad de mes obligaría a decidir si se cobra el
 * mes entero o nada; con el 1° el servicio entra limpio en el cierre siguiente
 * y el cliente ve la misma fecha que le anticipó la pantalla.
 */

type EstadoAccion = {
  ok?: boolean;
  error?: string;
  mensaje?: string;
  /** Contrataciones que quedarían huérfanas: la baja pide confirmación extra. */
  dependientes?: { id: string; nombre: string }[];
};

function revalidarContratacion(cuentaId: string, perfilId: string) {
  revalidatePath("/admin/servicios");
  revalidatePath(`/admin/cuentas/${cuentaId}`);
  revalidatePath(`/admin/clientes/${perfilId}`);
  revalidatePath("/portal/servicios");
  revalidatePath(`/portal/cuentas/${cuentaId}`);
}

/**
 * Traduce un error de la base a algo que se pueda leer.
 *
 * Dos guardianes pueden rechazar el INSERT después de que `validarContratacion`
 * dijo que sí: el índice único parcial `cuenta_servicios_vigente_key` (una
 * contratación FUTURA del mismo servicio no entra en la ventana que mira la
 * validación, pero sí ocupa el índice) y el trigger
 * `cuenta_servicios_valida_ambito_trg` (dos altas concurrentes que le ganan la
 * carrera al read-then-write). Sin esta traducción, el cliente se come un 500.
 */
function mensajeDeErrorDeBase(err: unknown, nombreServicio: string): string {
  const texto = err instanceof Error ? err.message : String(err);

  // El trigger redacta su propio mensaje para humanos; si sobrevive, se usa.
  const delTrigger = /El titular ya tiene vigente "([^"]+)"/.exec(texto);
  if (delTrigger) {
    return `El titular ya tiene vigente "${delTrigger[1]}". Hay que darlo de baja antes de contratar ${nombreServicio}.`;
  }

  const codigo = (err as { code?: unknown })?.code;
  if (codigo === "P2002" || texto.includes("cuenta_servicios_vigente_key") || texto.includes("23505")) {
    return `${nombreServicio} ya está contratado o pedido para este titular. Actualizá la pantalla para ver el estado real.`;
  }

  console.error("[contrataciones] error inesperado al escribir la contratación:", err);
  return "No se pudo registrar la contratación. Volvé a intentar en un momento.";
}

/**
 * ¿Esta contratación se activaría sumando $0 sin que nadie lo note?
 *
 * Pasa cuando el servicio es facturable pero no tiene precio de lista a la fecha
 * en que arranca ni precio pactado: `conceptosDeCuenta` emite el concepto con
 * `precio_unit = 0` y sufijo "(a cotizar)", y el PagoItem y el FacturaItem salen
 * en $0 mes a mes. Los NO facturables (incluidos/promocionales) valen $0 a
 * propósito y no entran acá.
 */
function esSinPrecio(
  catalogo: Awaited<ReturnType<typeof cargarCatalogo>>,
  servicioCodigo: string,
  precioLista: number | null,
  precioPactado: number | null,
): boolean {
  if (precioLista !== null || precioPactado !== null) return false;
  return catalogo.get(servicioCodigo)?.facturable !== false;
}

// ── Contexto compartido del alta ────────────────────────────────────────────

type ContextoAlta =
  | { ok: false; error: string }
  | {
      ok: true;
      cuenta: { id: string; perfil_id: string; descripcion: string };
      servicio: { id: string; codigo: string; nombre: string; ambito: string; contratable_online: boolean };
      vigentes: ContratacionVigente[];
      catalogo: Awaited<ReturnType<typeof cargarCatalogo>>;
      /** Precio de lista a la fecha de alta. null = servicio a cotizar. */
      precioLista: number | null;
    };

/**
 * Carga cuenta + catálogo + contrataciones del ámbito correcto.
 *
 * `cuentaId` es la cuenta PORTADORA (donde se cobra). Para un servicio de
 * ámbito TITULAR da igual cuál sea mientras esté viva: SmartPanics es una sola
 * app por cliente. Por eso el portal ni siquiera la pide y la resuelve el
 * servidor (ver `solicitarContratacion`).
 */
async function cargarContextoAlta(
  cuentaId: string,
  servicioCodigo: string,
  vigenteDesde: Date,
  catalogoPrecargado?: Awaited<ReturnType<typeof cargarCatalogo>>,
  vigentesPrecargadas?: ContratacionVigente[],
): Promise<ContextoAlta> {
  const [cuenta, catalogo] = await Promise.all([
    prisma.cuenta.findUnique({
      where: { id: cuentaId },
      select: { id: true, perfil_id: true, descripcion: true, estado: true },
    }),
    catalogoPrecargado ?? cargarCatalogo(),
  ]);

  if (!cuenta) return { ok: false, error: "La cuenta no existe." };
  if (cuenta.estado === "BAJA_DEFINITIVA") {
    return { ok: false, error: "La instalación está dada de baja: no se le pueden agregar servicios." };
  }

  const servicio = catalogo.get(servicioCodigo);
  if (!servicio?.id) return { ok: false, error: "El servicio no está en el catálogo." };

  // Ámbito TITULAR → todas las cuentas vivas del cliente. Ámbito CUENTA → sólo
  // ésta. Es la diferencia que hace que SmartPanics no se pueda contratar dos
  // veces (una por instalación) y que el abono base sí sea uno por instalación.
  const vigentes =
    vigentesPrecargadas ??
    (servicio.ambito === "TITULAR"
      ? await contratacionesDelTitular(cuenta.perfil_id, vigenteDesde)
      : (await contratacionesVigentes([cuenta.id], vigenteDesde)).get(cuenta.id) ?? []);

  return {
    ok: true,
    cuenta: { id: cuenta.id, perfil_id: cuenta.perfil_id, descripcion: cuenta.descripcion },
    servicio: {
      id: servicio.id,
      codigo: servicio.codigo,
      nombre: servicio.nombre,
      ambito: servicio.ambito,
      contratable_online: servicio.contratable_online ?? false,
    },
    vigentes,
    catalogo,
    precioLista: precioVigente(servicio.precios, vigenteDesde),
  };
}

// ── Alta desde el back office ───────────────────────────────────────────────

const altaSchema = z.object({
  cuenta_id: z.string().uuid("Cuenta inválida."),
  servicio_codigo: z.string().trim().min(1, "Elegí un servicio."),
  cantidad: z.coerce.number().int().min(1, "La cantidad tiene que ser al menos 1.").max(999),
  precio_pactado: z
    .string()
    .trim()
    .transform((v) => (v === "" ? null : Number(v)))
    .refine((v) => v === null || (Number.isFinite(v) && v >= 0), "El precio pactado no es válido")
    .nullable(),
  vigente_desde: z.string().trim().optional(),
});

export const contratarServicio = accionAdmin(
  async (ctx, _prev: EstadoAccion | null, formData: FormData): Promise<EstadoAccion> => {
    const input = altaSchema.safeParse({
      cuenta_id: formData.get("cuenta_id"),
      servicio_codigo: formData.get("servicio_codigo"),
      cantidad: formData.get("cantidad") || 1,
      precio_pactado: formData.get("precio_pactado") ?? "",
      vigente_desde: formData.get("vigente_desde") ?? undefined,
    });
    if (!input.success) return { error: input.error.issues[0]?.message ?? "Datos inválidos." };

    const vigenteDesde = input.data.vigente_desde
      ? parsearFechaISO(input.data.vigente_desde)
      : proximoInicioDeMes();
    if (!vigenteDesde) return { error: "La fecha de inicio no es válida." };

    const contexto = await cargarContextoAlta(
      input.data.cuenta_id,
      input.data.servicio_codigo.toUpperCase(),
      vigenteDesde,
    );
    if (!contexto.ok) return { error: contexto.error };

    const nueva: ContratacionVigente = {
      cuenta_id: contexto.cuenta.id,
      servicio_codigo: contexto.servicio.codigo,
      cantidad: input.data.cantidad,
      precio_pactado: input.data.precio_pactado,
      estado: "ACTIVA",
      vigente_desde: vigenteDesde,
      vigente_hasta: null,
    };

    const validacion = validarContratacion(nueva, contexto.vigentes, contexto.catalogo);
    if (!validacion.ok) return { error: validacion.error };

    // Misma regla de plata que `confirmarContratacion`: sin precio de lista a la
    // fecha de alta y sin precio pactado, la contratación queda ACTIVA sumando
    // $0 todos los meses y nadie se entera. El `required` del formulario no
    // protege un submit sin validación ni un POST directo a la server action.
    if (esSinPrecio(contexto.catalogo, contexto.servicio.codigo, contexto.precioLista, input.data.precio_pactado)) {
      return {
        error: `${contexto.servicio.nombre} se cotiza caso por caso: cargá el precio pactado para poder contratarlo.`,
      };
    }

    try {
      const creada = await prisma.cuentaServicio.create({
        data: {
          cuenta_id: contexto.cuenta.id,
          servicio_id: contexto.servicio.id,
          cantidad: input.data.cantidad,
          precio_pactado: input.data.precio_pactado,
          estado: "ACTIVA",
          origen: "ADMIN",
          vigente_desde: vigenteDesde,
          confirmado_por: ctx.id,
        },
        select: { id: true },
      });

      await registrarAudit({
        admin_id: ctx.id,
        admin_nombre: ctx.nombre,
        accion: "CONTRATACION_CREADA",
        entidad: "cuenta_servicio",
        entidad_id: creada.id,
        detalle: {
          cuenta_id: contexto.cuenta.id,
          cuenta: contexto.cuenta.descripcion,
          servicio: contexto.servicio.codigo,
          cantidad: input.data.cantidad,
          precio_pactado: input.data.precio_pactado,
          vigente_desde: vigenteDesde.toISOString().slice(0, 10),
        },
        state_transition: { prior_state: null, new_state: "ACTIVA" },
      });
    } catch (err) {
      return { error: mensajeDeErrorDeBase(err, contexto.servicio.nombre) };
    }

    revalidarContratacion(contexto.cuenta.id, contexto.cuenta.perfil_id);
    return {
      ok: true,
      mensaje: `${contexto.servicio.nombre} queda vigente desde el ${fechaCorta(vigenteDesde)}.`,
    };
  },
);

// ── Pedido desde el portal ──────────────────────────────────────────────────

const pedidoSchema = z.object({
  servicio_codigo: z.string().trim().min(1, "Elegí un servicio."),
  cuenta_id: z.string().uuid().optional().or(z.literal("")),
  cantidad: z.coerce.number().int().min(1).max(999),
});

/**
 * El cliente pide un servicio desde /portal/servicios. Crea SOLICITADA: no
 * cobra nada hasta que un asesor la confirme.
 *
 * No usa `accionAdmin` porque el actor es el cliente. Replica el preámbulo de
 * src/app/portal/solicitud/actions.ts: sesión obligatoria, portal en solo
 * lectura durante una impersonación (un admin mirando el portal NO puede
 * comprar en nombre del cliente) y propiedad verificada contra `perfil_id`.
 */
export async function solicitarContratacion(
  _prev: EstadoAccion | null,
  formData: FormData,
): Promise<EstadoAccion> {
  const sesion = await requireSesion();
  if (sesion.impersonacion) {
    return { error: "Vista de administrador: el portal está en solo lectura." };
  }
  const { userId } = sesion;

  const input = pedidoSchema.safeParse({
    servicio_codigo: formData.get("servicio_codigo"),
    cuenta_id: formData.get("cuenta_id") ?? "",
    cantidad: formData.get("cantidad") || 1,
  });
  if (!input.success) return { error: input.error.issues[0]?.message ?? "Datos inválidos." };

  const vigenteDesde = proximoInicioDeMes();

  // La cuenta portadora la resuelve el SERVIDOR, no el formulario: para un
  // servicio de ámbito TITULAR el cliente no elige (es una sola app para todas
  // sus instalaciones) y para uno de ámbito CUENTA hay que verificar que la
  // cuenta enviada sea suya.
  const cuentas = await prisma.cuenta.findMany({
    where: { perfil_id: userId, estado: { not: "BAJA_DEFINITIVA" } },
    select: { id: true },
    orderBy: { descripcion: "asc" },
  });
  if (cuentas.length === 0) return { error: "No tenés instalaciones activas." };

  const pedida = input.data.cuenta_id
    ? cuentas.find((c) => c.id === input.data.cuenta_id)
    : undefined;
  if (input.data.cuenta_id && !pedida) return { error: "Esa instalación no es tuya." };

  // El catálogo se lee una sola vez: hace falta ANTES de elegir la cuenta
  // portadora (para saber el ámbito del servicio) y después dentro del contexto.
  const catalogo = await cargarCatalogo();
  const servicioPedido = catalogo.get(input.data.servicio_codigo.toUpperCase());
  if (!servicioPedido) return { error: "Ese servicio no está disponible." };

  // Para lo de ámbito TITULAR la portadora la elige el servidor: cualquiera de
  // sus instalaciones sirve, EXCEPTO cuando el servicio tiene prerequisito
  // (SP_EXP_15 → SP_FULL), que tiene que cobrarse donde ya está el que amplía.
  // Ver `cuentaPortadoraSugerida`.
  const vigentesTitular =
    servicioPedido.ambito === "TITULAR"
      ? await contratacionesDelTitular(userId, vigenteDesde)
      : undefined;

  const cuentaId =
    servicioPedido.ambito === "TITULAR"
      ? cuentaPortadoraSugerida({
          servicio: servicioPedido,
          vigentes: vigentesTitular ?? [],
          porDefecto: cuentas[0].id,
          al: vigenteDesde,
        }) ?? cuentas[0].id
      : pedida?.id ?? cuentas[0].id;

  const contexto = await cargarContextoAlta(
    cuentaId,
    servicioPedido.codigo,
    vigenteDesde,
    catalogo,
    vigentesTitular,
  );
  if (!contexto.ok) return { error: contexto.error };

  // `contratable_online` no es parte de `validarContratacion` (el back office
  // puede dar de alta cualquier cosa): se exige acá, en el camino del cliente.
  if (!contexto.servicio.contratable_online) {
    return { error: "Ese servicio se contrata con un asesor. Escribinos y lo vemos juntos." };
  }

  const nueva: ContratacionVigente = {
    cuenta_id: contexto.cuenta.id,
    servicio_codigo: contexto.servicio.codigo,
    cantidad: input.data.cantidad,
    precio_pactado: null,
    estado: "SOLICITADA",
    vigente_desde: vigenteDesde,
    vigente_hasta: null,
  };

  const validacion = validarContratacion(nueva, contexto.vigentes, contexto.catalogo);
  if (!validacion.ok) return { error: validacion.error };

  try {
    const creada = await prisma.cuentaServicio.create({
      data: {
        cuenta_id: contexto.cuenta.id,
        servicio_id: contexto.servicio.id,
        cantidad: input.data.cantidad,
        estado: "SOLICITADA",
        origen: "PORTAL",
        vigente_desde: vigenteDesde,
        solicitado_por: userId,
      },
      select: { id: true },
    });

    await registrarAudit({
      admin_id: userId,
      admin_nombre: sesion.perfil.nombre,
      accion: "CONTRATACION_SOLICITADA",
      entidad: "cuenta_servicio",
      entidad_id: creada.id,
      detalle: {
        cuenta_id: contexto.cuenta.id,
        servicio: contexto.servicio.codigo,
        cantidad: input.data.cantidad,
        origen: "PORTAL",
      },
      state_transition: { prior_state: null, new_state: "SOLICITADA" },
    });
  } catch (err) {
    return { error: mensajeDeErrorDeBase(err, contexto.servicio.nombre) };
  }

  revalidarContratacion(contexto.cuenta.id, userId);
  return {
    ok: true,
    mensaje:
      contexto.precioLista === null
        ? "Recibimos tu pedido de cotización. Un asesor te va a contactar con el precio."
        : "Recibimos tu pedido. Un asesor lo revisa y te confirmamos antes de que empiece a cobrarse.",
  };
}

// ── Confirmar una solicitud ─────────────────────────────────────────────────

const confirmarSchema = z.object({
  id: z.string().uuid("Solicitud inválida."),
  precio_pactado: z
    .string()
    .trim()
    .transform((v) => (v === "" ? null : Number(v)))
    .refine((v) => v === null || (Number.isFinite(v) && v >= 0), "El precio pactado no es válido")
    .nullable(),
});

/**
 * SOLICITADA → ACTIVA. Idempotente: si la fila ya no está SOLICITADA (otro
 * admin la tomó, o el botón se apretó dos veces) devuelve un mensaje y no
 * vuelve a escribir.
 */
export const confirmarContratacion = accionAdmin(
  async (ctx, _prev: EstadoAccion | null, formData: FormData): Promise<EstadoAccion> => {
    const input = confirmarSchema.safeParse({
      id: formData.get("id"),
      precio_pactado: formData.get("precio_pactado") ?? "",
    });
    if (!input.success) return { error: input.error.issues[0]?.message ?? "Datos inválidos." };

    const contratacion = await prisma.cuentaServicio.findUnique({
      where: { id: input.data.id },
      select: {
        id: true,
        estado: true,
        precio_pactado: true,
        vigente_desde: true,
        vigente_hasta: true,
        cuenta: { select: { id: true, perfil_id: true } },
        servicio: { select: { codigo: true, nombre: true } },
      },
    });
    if (!contratacion) return { error: "La solicitud ya no existe." };
    if (contratacion.estado !== "SOLICITADA") {
      return { error: "Esa solicitud ya fue procesada." };
    }
    // El estado no alcanza: la baja de un prerequisito o la BAJA_DEFINITIVA de
    // la cuenta le ponen `vigente_hasta` a una fila que sigue SOLICITADA.
    // Activarla la dejaría con un intervalo vacío: nunca se cobraría, no
    // aparecería en ningún panel y el admin creería que activó algo.
    if (contratacion.vigente_hasta !== null) {
      return { error: `El pedido de ${contratacion.servicio.nombre} quedó cerrado antes de confirmarse. Si el cliente lo sigue queriendo, contratalo de nuevo desde la ficha de la cuenta.` };
    }

    // Servicio a cotizar: sin precio de lista y sin precio pactado, la
    // contratación se activaría sumando $0 y nadie se enteraría.
    const catalogo = await cargarCatalogo();
    const servicio = catalogo.get(contratacion.servicio.codigo);
    const precioLista = servicio ? precioVigente(servicio.precios, contratacion.vigente_desde) : null;
    const precioFinal =
      input.data.precio_pactado ??
      (contratacion.precio_pactado === null ? null : Number(contratacion.precio_pactado));

    if (esSinPrecio(catalogo, contratacion.servicio.codigo, precioLista, precioFinal)) {
      return { error: `${contratacion.servicio.nombre} se cotiza caso por caso: cargá el precio pactado para confirmarla.` };
    }

    await prisma.cuentaServicio.update({
      where: { id: contratacion.id },
      data: {
        estado: "ACTIVA",
        confirmado_por: ctx.id,
        ...(precioFinal !== null ? { precio_pactado: precioFinal } : {}),
      },
    });

    await registrarAudit({
      admin_id: ctx.id,
      admin_nombre: ctx.nombre,
      accion: "CONTRATACION_CONFIRMADA",
      entidad: "cuenta_servicio",
      entidad_id: contratacion.id,
      detalle: {
        servicio: contratacion.servicio.codigo,
        cuenta_id: contratacion.cuenta.id,
        precio_pactado: precioFinal,
      },
      state_transition: { prior_state: "SOLICITADA", new_state: "ACTIVA" },
    });

    revalidarContratacion(contratacion.cuenta.id, contratacion.cuenta.perfil_id);
    return { ok: true, mensaje: `${contratacion.servicio.nombre} quedó activo.` };
  },
);

// ── Rechazar una solicitud ──────────────────────────────────────────────────

const rechazarSchema = z.object({
  id: z.string().uuid("Solicitud inválida."),
  motivo: z.string().trim().max(500).optional(),
});

/** SOLICITADA → CANCELADA. La fila queda como historial, nunca se borra. */
export const rechazarContratacion = accionAdmin(
  async (ctx, _prev: EstadoAccion | null, formData: FormData): Promise<EstadoAccion> => {
    const input = rechazarSchema.safeParse({
      id: formData.get("id"),
      motivo: formData.get("motivo") || undefined,
    });
    if (!input.success) return { error: input.error.issues[0]?.message ?? "Datos inválidos." };

    const contratacion = await prisma.cuentaServicio.findUnique({
      where: { id: input.data.id },
      select: {
        id: true,
        estado: true,
        notas: true,
        cuenta: { select: { id: true, perfil_id: true } },
        servicio: { select: { codigo: true, nombre: true } },
      },
    });
    if (!contratacion) return { error: "La solicitud ya no existe." };
    if (contratacion.estado !== "SOLICITADA") {
      return { error: "Esa solicitud ya fue procesada." };
    }

    await prisma.cuentaServicio.update({
      where: { id: contratacion.id },
      data: {
        estado: "CANCELADA",
        confirmado_por: ctx.id,
        notas: input.data.motivo ?? contratacion.notas,
      },
    });

    await registrarAudit({
      admin_id: ctx.id,
      admin_nombre: ctx.nombre,
      accion: "CONTRATACION_RECHAZADA",
      entidad: "cuenta_servicio",
      entidad_id: contratacion.id,
      detalle: { servicio: contratacion.servicio.codigo, cuenta_id: contratacion.cuenta.id },
      justification: input.data.motivo,
      state_transition: { prior_state: "SOLICITADA", new_state: "CANCELADA" },
    });

    revalidarContratacion(contratacion.cuenta.id, contratacion.cuenta.perfil_id);
    return { ok: true, mensaje: `Se rechazó el pedido de ${contratacion.servicio.nombre}.` };
  },
);

// ── Baja ────────────────────────────────────────────────────────────────────

const bajaSchema = z.object({
  id: z.string().uuid("Contratación inválida."),
  vigente_hasta: z.string().trim().optional(),
});

/**
 * Cierra la vigencia de una contratación ACTIVA.
 *
 * Cierra con `vigente_hasta` en vez de marcar CANCELADA: el intervalo es
 * [desde, hasta) y así el historial dice "estuvo vigente hasta el X" y el
 * cierre mensual le sigue cobrando los períodos que corresponden. CANCELADA se
 * reserva para lo que nunca llegó a estar activo (una solicitud rechazada).
 *
 * PREREQUISITOS: si el servicio que se da de baja es requisito de otro vigente
 * (SP_FULL con SP_EXP_15 encima), la primera llamada NO escribe: devuelve los
 * dependientes para que la pantalla pregunte. Sin esto la expansión queda
 * huérfana — `conceptosDeCuenta` deja de cobrarla (bien) pero la fila sigue
 * abierta y el cliente la ve "Activo" en el portal sin pagarla (mal).
 */
export const darDeBajaContratacion = accionAdmin(
  async (ctx, _prev: EstadoAccion | null, formData: FormData): Promise<EstadoAccion> => {
    const input = bajaSchema.safeParse({
      id: formData.get("id"),
      vigente_hasta: formData.get("vigente_hasta") ?? undefined,
    });
    if (!input.success) return { error: input.error.issues[0]?.message ?? "Datos inválidos." };

    const cerrarDependientes = formData.get("cerrar_dependientes") !== null;

    const vigenteHasta = input.data.vigente_hasta
      ? parsearFechaISO(input.data.vigente_hasta)
      : proximoInicioDeMes();
    if (!vigenteHasta) return { error: "La fecha de baja no es válida." };

    const contratacion = await prisma.cuentaServicio.findUnique({
      where: { id: input.data.id },
      select: {
        id: true,
        estado: true,
        vigente_hasta: true,
        cuenta: { select: { id: true, perfil_id: true, costo_mensual: true } },
        servicio: { select: { id: true, codigo: true, nombre: true, ambito: true, tipo: true } },
      },
    });
    if (!contratacion) return { error: "La contratación ya no existe." };
    if (contratacion.estado === "CANCELADA") return { error: "Esa contratación fue cancelada." };
    if (contratacion.estado === "SOLICITADA") {
      return { error: "Todavía es un pedido sin confirmar: rechazalo desde la cola de /admin/servicios." };
    }
    if (contratacion.vigente_hasta !== null) {
      return { error: "Esa contratación ya tiene fecha de baja." };
    }

    // Quién depende de este servicio y sigue abierto. El universo es el mismo
    // que mira el trigger de la base: todas las cuentas vivas del titular si el
    // servicio es de ámbito TITULAR, sólo esta cuenta si es de ámbito CUENTA.
    const dependientes = await prisma.cuentaServicio.findMany({
      where: {
        id: { not: contratacion.id },
        vigente_hasta: null,
        estado: { not: "CANCELADA" },
        servicio: { requiere_codigo: contratacion.servicio.codigo },
        ...(contratacion.servicio.ambito === "TITULAR"
          ? { cuenta: { perfil_id: contratacion.cuenta.perfil_id, estado: { not: "BAJA_DEFINITIVA" as const } } }
          : { cuenta_id: contratacion.cuenta.id }),
      },
      select: { id: true, estado: true, servicio: { select: { codigo: true, nombre: true } } },
    });

    if (dependientes.length > 0 && !cerrarDependientes) {
      return {
        error: `Al dar de baja ${contratacion.servicio.nombre} queda${dependientes.length > 1 ? "n" : ""} sin sustento ${dependientes.map((d) => d.servicio.nombre).join(", ")}. Confirmá para darlos de baja juntos.`,
        dependientes: dependientes.map((d) => ({ id: d.id, nombre: d.servicio.nombre })),
      };
    }

    const iso = vigenteHasta.toISOString().slice(0, 10);
    // Un dependiente que todavía es un PEDIDO nunca llegó a cobrar: se cancela,
    // no se cierra con fecha. Cerrarlo dejaba una fila SOLICITADA con
    // `vigente_hasta` que la cola de /admin/servicios seguía ofreciendo
    // confirmar, y confirmarla la dejaba ACTIVA con un intervalo vacío.
    const aCancelar = dependientes.filter((d) => d.estado === "SOLICITADA").map((d) => d.id);
    const aCerrar = [
      contratacion.id,
      ...dependientes.filter((d) => d.estado !== "SOLICITADA").map((d) => d.id),
    ];

    await prisma.$transaction(async (tx) => {
      await tx.cuentaServicio.updateMany({
        where: { id: { in: aCerrar } },
        data: { vigente_hasta: vigenteHasta },
      });
      if (aCancelar.length > 0) {
        await tx.cuentaServicio.updateMany({
          where: { id: { in: aCancelar } },
          data: { estado: "CANCELADA", confirmado_por: ctx.id },
        });
      }

      for (const id of [...aCerrar, ...aCancelar]) {
        const esElPrincipal = id === contratacion.id;
        const cancelada = aCancelar.includes(id);
        await registrarAuditTx(tx, {
          admin_id: ctx.id,
          admin_nombre: ctx.nombre,
          accion: "CONTRATACION_DADA_DE_BAJA",
          entidad: "cuenta_servicio",
          entidad_id: id,
          detalle: {
            servicio: esElPrincipal
              ? contratacion.servicio.codigo
              : dependientes.find((d) => d.id === id)?.servicio.codigo,
            cuenta_id: contratacion.cuenta.id,
            ...(cancelada ? {} : { vigente_hasta: iso }),
            ...(esElPrincipal ? {} : { arrastrada_por: contratacion.servicio.codigo }),
          },
          state_transition: cancelada
            ? { prior_state: "SOLICITADA", new_state: "CANCELADA" }
            : { prior_state: "VIGENTE", new_state: `CERRADA_AL_${iso}` },
        });
      }
    });

    revalidarContratacion(contratacion.cuenta.id, contratacion.cuenta.perfil_id);

    const extra = dependientes.length > 0 ? ` (junto con ${dependientes.map((d) => d.servicio.nombre).join(", ")})` : "";

    // Cerrar el ABONO_BASE no deja la instalación en $0: `conceptosDeCuenta`
    // vuelve al concepto legacy (`costo_mensual` de la cuenta, o la tarifa
    // estándar), que es justamente el importe que la migración vino a corregir.
    // Decirlo acá evita el "la doy de baja y la vuelvo a contratar el mes que
    // viene" que se cobra al precio viejo sin que nadie lo note.
    let vuelveA = "";
    if (contratacion.servicio.tipo === "ABONO_BASE") {
      const legacy =
        contratacion.cuenta.costo_mensual === null
          ? await tarifaEstandarVigente(vigenteHasta)
          : Number(contratacion.cuenta.costo_mensual);
      vuelveA = ` Desde esa fecha la instalación vuelve a facturar el abono anterior de ${pesos(legacy)}.`;
    }

    return {
      ok: true,
      mensaje: `${contratacion.servicio.nombre} se cobra hasta el ${fechaCorta(vigenteHasta)}${extra}.${vuelveA}`,
    };
  },
);
