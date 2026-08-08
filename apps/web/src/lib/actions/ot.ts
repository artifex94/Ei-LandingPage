"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma/client";
import { registrarAudit } from "@/lib/audit";
import { requireAdmin } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { createClient as createAdminClient } from "@supabase/supabase-js";
import { enviarWhatsApp } from "@/lib/twilio";
import type { TipoOT, EstadoOT, Prioridad } from "@/generated/prisma/client";
import { UUID_RE } from "@/lib/constants/validation";
import { registrarAuditTx } from "@/lib/audit";
import { construirDatosOTDesdeSolicitud, type OverridesOT } from "@/lib/ot-desde-solicitud";
import { evaluarConflictosAgenda } from "@/lib/agenda-conflictos";
import { validarCantidadMaterial, validarCierreOT } from "@/lib/ot-materiales";
import {
  conciliarStockDeOT,
  TX_CONCILIACION_STOCK,
  type ResumenConsumoOT,
} from "@/lib/ot-consumo-stock";
import type { Perfil } from "@/generated/prisma/client";

const MESES_ES = ["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"];
const ESTADOS_OT_VALIDOS = new Set(["SOLICITADA","ASIGNADA","EN_RUTA","EN_SITIO","COMPLETADA","CANCELADA"]);

// Transiciones válidas del state machine de OT
const TRANSICIONES_VALIDAS: Record<string, string[]> = {
  SOLICITADA: ["ASIGNADA", "CANCELADA"],
  ASIGNADA:   ["EN_RUTA", "SOLICITADA", "CANCELADA"],
  EN_RUTA:    ["EN_SITIO", "CANCELADA"],
  EN_SITIO:   ["COMPLETADA", "CANCELADA"],
  COMPLETADA: [],
  CANCELADA:  [],
};

async function getTelefonoCliente(ot_id: string): Promise<string | null> {
  const ot = await prisma.ordenTrabajo.findUnique({
    where: { id: ot_id },
    select: {
      cuenta:  { select: { perfil: { select: { telefono: true } } } },
      perfil:  { select: { telefono: true } },
    },
  });
  return ot?.cuenta?.perfil.telefono ?? ot?.perfil?.telefono ?? null;
}

async function getUsuario() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  return prisma.perfil.findUnique({ where: { id: user.id } });
}

// El técnico solo opera sus propias OTs; ADMIN opera cualquiera. Mismo
// criterio que `esTecnicoAsignado` en /tecnico/ot/[id]/page.tsx, aplicado acá
// del lado del servidor (la action no puede confiar en el guard de la page).
async function verificarOwnershipOT(ot_id: string, usuario: Perfil) {
  if (usuario.rol === "ADMIN") return;
  const ot = await prisma.ordenTrabajo.findUnique({
    where: { id: ot_id },
    select: { tecnico: { select: { perfil_id: true } } },
  });
  if (!ot) throw new Error("OT no encontrada");
  if (ot.tecnico?.perfil_id !== usuario.id) throw new Error("No autorizado: esta OT no es tuya.");
}

// ── Crear OT (admin o cliente) ────────────────────────────────────────────────

export async function crearOT(data: {
  tipo: TipoOT;
  descripcion: string;
  prioridad?: Prioridad;
  cuenta_id?: string;
  perfil_id?: string;
  fecha_visita?: Date;
  notas_admin?: string;
}) {
  const descripcion = data.descripcion.trim();
  if (!descripcion) throw new Error("La descripción es obligatoria.");
  if (descripcion.length > 1000) throw new Error("La descripción no puede superar los 1000 caracteres.");
  if (data.cuenta_id && !UUID_RE.test(data.cuenta_id)) throw new Error("cuenta_id inválido.");
  if (data.perfil_id && !UUID_RE.test(data.perfil_id)) throw new Error("perfil_id inválido.");

  const usuario = await getUsuario();
  if (!usuario) throw new Error("No autorizado");

  const ot = await prisma.ordenTrabajo.create({
    data: {
      tipo:         data.tipo,
      descripcion,
      prioridad:    data.prioridad ?? "MEDIA",
      cuenta_id:    data.cuenta_id  ?? null,
      perfil_id:    data.perfil_id  ?? null,
      fecha_visita: data.fecha_visita ?? null,
      notas_admin:  data.notas_admin ?? null,
    },
  });

  await registrarAudit({
    admin_id:    usuario.id,
    admin_nombre: usuario.nombre ?? "Usuario",
    accion:      "OT_CREAR",
    entidad:     "orden_trabajo",
    entidad_id:  ot.id,
    detalle:     { tipo: data.tipo, descripcion },
    state_transition: { prior_state: null, new_state: "SOLICITADA" },
  });

  revalidatePath("/admin/ot");
  revalidatePath("/portal/soporte");
  return ot;
}

// ── Convertir solicitud de mantenimiento en OT (admin) — Fase 2 ──────────────
// Idempotente: si la solicitud ya tiene ot_id, devuelve la OT existente en
// vez de crear una duplicada (protege contra doble click / reintento).

export async function crearOTDesdeSolicitud(solicitud_id: string, overrides?: OverridesOT) {
  if (!UUID_RE.test(solicitud_id)) throw new Error("ID de solicitud inválido.");
  const admin = await requireAdmin();

  const ot = await prisma.$transaction(async (tx) => {
    const solicitud = await tx.solicitudMantenimiento.findUnique({ where: { id: solicitud_id } });
    if (!solicitud) throw new Error("Solicitud no encontrada.");

    if (solicitud.ot_id) {
      const otExistente = await tx.ordenTrabajo.findUnique({ where: { id: solicitud.ot_id } });
      if (otExistente) return otExistente;
    }

    const datos = construirDatosOTDesdeSolicitud(
      {
        cuenta_id: solicitud.cuenta_id,
        descripcion: solicitud.descripcion,
        prioridad: solicitud.prioridad,
      },
      overrides,
    );

    const nuevaOT = await tx.ordenTrabajo.create({
      data: {
        tipo:        datos.tipo,
        descripcion: datos.descripcion,
        prioridad:   datos.prioridad,
        cuenta_id:   datos.cuenta_id,
      },
    });

    // Reclamo atómico: bajo Read Committed, dos clicks concurrentes pueden
    // pasar el chequeo `if (solicitud.ot_id)` de arriba a la vez (ninguno ve
    // el ot_id del otro todavía). El `where: { ot_id: null }` hace que solo
    // uno gane la carrera — el que pierde descarta la OT que creó y devuelve
    // la que efectivamente quedó vinculada.
    const claim = await tx.solicitudMantenimiento.updateMany({
      where: { id: solicitud_id, ot_id: null },
      data:  { ot_id: nuevaOT.id, estado: "EN_PROCESO", resuelta_en: null },
    });

    if (claim.count === 0) {
      await tx.ordenTrabajo.delete({ where: { id: nuevaOT.id } });
      const solicitudActual = await tx.solicitudMantenimiento.findUnique({ where: { id: solicitud_id } });
      const otExistente = solicitudActual?.ot_id
        ? await tx.ordenTrabajo.findUnique({ where: { id: solicitudActual.ot_id } })
        : null;
      if (!otExistente) throw new Error("Conflicto al vincular la solicitud. Reintentá.");
      return otExistente;
    }

    await registrarAuditTx(tx, {
      admin_id:     admin.id,
      admin_nombre: admin.nombre,
      accion:       "OT_CREAR_DESDE_SOLICITUD",
      entidad:      "orden_trabajo",
      entidad_id:   nuevaOT.id,
      detalle:      {
        solicitud_id,
        tipo: datos.tipo,
        solicitud_prior_estado: solicitud.estado,
        solicitud_new_estado: "EN_PROCESO",
      },
      state_transition: { prior_state: null, new_state: "SOLICITADA" },
    });

    return nuevaOT;
  });

  revalidatePath("/admin/ot");
  revalidatePath("/admin/mantenimiento");
  return ot;
}

// ── Asignar técnico + fecha (admin) ──────────────────────────────────────────

export async function asignarTecnico(
  ot_id: string,
  tecnico_id: string,
  fecha_visita: Date,
  reservar_vehiculo = true,
  confirmarConflictos = false
) {
  if (!UUID_RE.test(ot_id) || !UUID_RE.test(tecnico_id)) throw new Error("ID inválido.");
  const admin = await requireAdmin();

  const otAntes = await prisma.ordenTrabajo.findUnique({ where: { id: ot_id } });
  if (!otAntes) throw new Error("OT no encontrada");

  // ── Validación de agenda — evita doble-booking silencioso ──────────────────
  // Consulta disponibilidad + tareas del técnico ese día y evalúa conflictos
  // antes de escribir. Si hay conflicto y no vino confirmación explícita,
  // se devuelve el warning sin tocar la OT.
  // OrdenTrabajo.tecnico_id referencia Empleado.id, pero TareaAgendada y
  // DisponibilidadTecnico cuelgan de Perfil.id — hay que resolver el puente.
  const empleado = await prisma.empleado.findUnique({
    where: { id: tecnico_id },
    select: { perfil_id: true },
  });
  if (!empleado) throw new Error("Técnico no encontrado.");
  const perfil_id = empleado.perfil_id;

  const inicioDia = new Date(fecha_visita);
  inicioDia.setHours(0, 0, 0, 0);
  const finDia = new Date(inicioDia);
  finDia.setDate(finDia.getDate() + 1);

  const [disponibilidadRows, tareasDelDiaRaw] = await Promise.all([
    prisma.disponibilidadTecnico.findMany({
      where: { tecnico_id: perfil_id, fecha: { gte: inicioDia, lt: finDia } },
      select: { desde: true, hasta: true },
    }),
    prisma.tareaAgendada.findMany({
      where: { tecnico_id: perfil_id, fecha: { gte: inicioDia, lt: finDia }, estado: { not: "CANCELADA" } },
      select: { id: true, titulo: true, hora_inicio: true, hora_fin: true, ot_id: true },
    }),
  ]);

  const conflictos = evaluarConflictosAgenda({
    fechaVisita: fecha_visita,
    disponibilidad: disponibilidadRows,
    // Excluye la tarea vinculada a esta misma OT (relevante al reasignar).
    tareasDelDia: tareasDelDiaRaw.filter((t) => t.ot_id !== ot_id),
  });

  if (conflictos.nivel !== "libre" && !confirmarConflictos) {
    return { warning: true as const, conflictos: conflictos.detalles };
  }

  const ot = await prisma.ordenTrabajo.update({
    where: { id: ot_id },
    data:  { tecnico_id, fecha_visita, estado: "ASIGNADA" },
  });

  // Auto-reservar vehículo si hay uno disponible
  if (reservar_vehiculo) {
    const vehiculo = await prisma.vehiculo.findFirst({ where: { activo: true } });
    if (vehiculo) {
      const desde = new Date(fecha_visita);
      const hasta = new Date(fecha_visita);
      hasta.setHours(hasta.getHours() + 4); // reserva por 4 horas por defecto

      // Verificar superposición
      const overlap = await prisma.reservaVehiculo.findFirst({
        where: {
          vehiculo_id: vehiculo.id,
          estado: { in: ["RESERVADA", "EN_USO"] },
          desde: { lt: hasta },
          hasta: { gt: desde },
        },
      });

      if (!overlap) {
        await prisma.reservaVehiculo.create({
          data: {
            vehiculo_id: vehiculo.id,
            empleado_id: tecnico_id,
            ot_id,
            desde,
            hasta,
          },
        });
      }
    }
  }

  await registrarAudit({
    admin_id:     admin.id,
    admin_nombre: admin.nombre ?? "Admin",
    accion:       "OT_ASIGNAR_TECNICO",
    entidad:      "orden_trabajo",
    entidad_id:   ot_id,
    detalle:      { tecnico_id, fecha_visita: fecha_visita.toISOString() },
    state_transition: { prior_state: otAntes.estado, new_state: "ASIGNADA" },
    justification: conflictos.nivel !== "libre"
      ? `Asignado con conflictos de agenda aceptados: ${conflictos.detalles.join(" | ")}`
      : undefined,
  });

  // WhatsApp al cliente con fecha confirmada
  const telefono = await getTelefonoCliente(ot_id);
  if (telefono) {
    const d = fecha_visita;
    const fechaStr = `${d.getDate()} de ${MESES_ES[d.getMonth()]} a las ${String(d.getHours()).padStart(2,"0")}:${String(d.getMinutes()).padStart(2,"0")}hs`;
    await enviarWhatsApp(
      telefono,
      `Hola! Te confirmamos que nuestro técnico pasará el ${fechaStr}. Ante cualquier consulta escribinos por este medio. — Escobar Instalaciones`
    ).catch(() => {}); // best-effort
  }

  revalidatePath("/admin/ot");
  return ot;
}

// ── Cambiar estado (admin o técnico) ─────────────────────────────────────────

export async function cambiarEstadoOT(
  ot_id: string,
  nuevo_estado: EstadoOT,
  extra?: {
    notas_tecnico?: string;
    costo_final?: number;
    km_final?: number;
    satisfaccion?: number;
    satisfaccion_comentario?: string;
    motivo_no_firma?: string;
  }
) {
  if (!UUID_RE.test(ot_id)) throw new Error("ID de OT inválido.");
  if (!ESTADOS_OT_VALIDOS.has(nuevo_estado)) throw new Error("Estado de OT inválido.");
  const usuario = await getUsuario();
  if (!usuario) throw new Error("No autorizado");
  await verificarOwnershipOT(ot_id, usuario);

  if (extra?.satisfaccion !== undefined && (extra.satisfaccion < 1 || extra.satisfaccion > 5)) {
    throw new Error("La satisfacción debe ser entre 1 y 5.");
  }
  if (extra?.costo_final !== undefined && extra.costo_final < 0) {
    throw new Error("El costo no puede ser negativo.");
  }
  if (extra?.notas_tecnico && extra.notas_tecnico.length > 2000) {
    throw new Error("Las notas no pueden superar los 2000 caracteres.");
  }
  if (extra?.motivo_no_firma && extra.motivo_no_firma.length > 500) {
    throw new Error("El motivo de no firma no puede superar los 500 caracteres.");
  }

  const otAntes = await prisma.ordenTrabajo.findUnique({ where: { id: ot_id } });
  if (!otAntes) throw new Error("OT no encontrada");

  // Validate state machine — admins (rol ADMIN) can cancel from any state;
  // everyone else must follow the defined transitions
  const esAdmin = usuario.rol === "ADMIN";
  const transicionesPermitidas = TRANSICIONES_VALIDAS[otAntes.estado] ?? [];
  const cancelacionPermitida = nuevo_estado === "CANCELADA" && esAdmin;
  if (!transicionesPermitidas.includes(nuevo_estado) && !cancelacionPermitida) {
    throw new Error(`Transición inválida: ${otAntes.estado} → ${nuevo_estado}`);
  }

  if (nuevo_estado === "COMPLETADA") {
    const validacionCierre = validarCierreOT({
      esAdmin,
      tieneFirma: Boolean(otAntes.firma_cliente_url),
      motivoNoFirma: extra?.motivo_no_firma,
    });
    if (!validacionCierre.valido) throw new Error(validacionCierre.error);
  }

  const ahora = new Date();
  const updateData: Record<string, unknown> = { estado: nuevo_estado };

  if (nuevo_estado === "EN_RUTA")   updateData.hora_salida  = ahora;
  if (nuevo_estado === "EN_SITIO")  updateData.hora_llegada = ahora;
  if (nuevo_estado === "COMPLETADA") {
    updateData.hora_fin = ahora;
    const notasTrimmed = extra?.notas_tecnico?.trim();
    if (notasTrimmed)                        updateData.notas_tecnico = notasTrimmed;
    if (extra?.costo_final !== undefined)     updateData.costo_final = extra.costo_final;
    if (extra?.satisfaccion !== undefined) {
      updateData.satisfaccion_cliente    = extra.satisfaccion;
      updateData.satisfaccion_comentario = extra.satisfaccion_comentario?.trim() ?? null;
    }
    // Cliente ausente / rechazó firmar: se completa igual, dejando registrado
    // el motivo. conformidad_firmada queda tal cual esté (false si nunca se
    // tomó firma) — este campo no la reemplaza, documenta por qué falta.
    const motivoTrimmed = extra?.motivo_no_firma?.trim();
    if (motivoTrimmed) updateData.motivo_no_firma = motivoTrimmed;
  }

  // Al COMPLETAR, el cambio de estado y el descuento del depósito son UN solo
  // hecho: la mercadería que el técnico cargó ya salió del estante. Si el
  // movimiento quedara escrito y el cierre no (o al revés), el inventario y la
  // orden contarían historias distintas. Por eso van en la misma transacción —
  // el resto de las transiciones no toca stock y sigue con un update suelto.
  //
  // `conciliarStockDeOT` NUNCA lanza: si falta stock descuenta lo que hay y
  // registra el faltante. El cierre de una orden no se bloquea por inventario.
  //
  // Por eso mismo la transacción lleva `TX_CONCILIACION_STOCK`: con el timeout
  // por default de Prisma (5 s) una OT con muchos insumos vinculados se pasaba
  // de tiempo contra una base lejana y el P2028 rollbackeaba el cierre entero.
  // Un hipo de inventario no puede costar la visita.
  //
  // COMPLETADA → CANCELADA (lo único que un ADMIN puede hacer desde acá) NO
  // devuelve el stock a propósito: el material quedó instalado en la casa del
  // cliente y el estado administrativo de la orden no lo trae de vuelta.
  // Devolverlo crearía unidades fantasma en el depósito. Si además hubo que
  // retirarlo, eso es un INGRESO del depósito, con su motivo y su fila de
  // kardex — un hecho nuevo, no la anulación de uno viejo.
  const { ot, consumo } =
    nuevo_estado === "COMPLETADA"
      ? await prisma.$transaction(async (tx) => {
          const actualizada = await tx.ordenTrabajo.update({
            where: { id: ot_id },
            data: updateData,
          });
          const resumen: ResumenConsumoOT = await conciliarStockDeOT(tx, {
            otId: ot_id,
            otNumero: actualizada.numero,
            actor: { id: usuario.id, nombre: usuario.nombre ?? "Usuario" },
          });
          return { ot: actualizada, consumo: resumen };
        }, TX_CONCILIACION_STOCK)
      : {
          ot: await prisma.ordenTrabajo.update({ where: { id: ot_id }, data: updateData }),
          consumo: null,
        };

  // Al completar: actualizar km del vehículo si se informó
  if (nuevo_estado === "COMPLETADA" && extra?.km_final) {
    const reserva = await prisma.reservaVehiculo.findFirst({
      where: { ot_id, estado: { in: ["RESERVADA", "EN_USO"] } },
    });
    if (reserva) {
      await prisma.reservaVehiculo.update({
        where: { id: reserva.id },
        data: { km_final: extra.km_final, estado: "COMPLETADA" },
      });
      await prisma.vehiculo.update({
        where: { id: reserva.vehiculo_id },
        data: { km_actual: extra.km_final },
      });
    }
  }

  // El consumo de depósito queda resumido en el audit del cambio de estado: es
  // contabilidad interna y el detalle fino ya está en el kardex de cada
  // producto (los faltantes, además, en sus propias filas STOCK_INSUFICIENTE_OT).
  await registrarAudit({
    admin_id:     usuario.id,
    admin_nombre: usuario.nombre ?? "Usuario",
    accion:       "OT_CAMBIAR_ESTADO",
    entidad:      "orden_trabajo",
    entidad_id:   ot_id,
    detalle: {
      ...extra,
      ...(consumo
        ? {
            stock_movido: consumo.movimientos.length,
            stock_faltantes: consumo.faltantes.length,
          }
        : {}),
    },
    state_transition: { prior_state: otAntes.estado, new_state: nuevo_estado },
  });

  // WhatsApp al cliente según estado
  const telefono = await getTelefonoCliente(ot_id);
  if (telefono) {
    let mensaje: string | null = null;
    if (nuevo_estado === "EN_RUTA") {
      mensaje = `Hola! Nuestro técnico está en camino hacia vos. Llegará en breve. — Escobar Instalaciones`;
    } else if (nuevo_estado === "COMPLETADA") {
      mensaje = `Hola! La visita técnica fue completada. Ante cualquier consulta escribinos. ¡Gracias! — Escobar Instalaciones`;
    }
    if (mensaje) await enviarWhatsApp(telefono, mensaje).catch(() => {});
  }

  revalidatePath("/admin/ot");
  revalidatePath(`/admin/ot/${ot_id}`);
  revalidatePath("/tecnico");
  return ot;
}

// ── Registrar GPS desde el móvil de Ariel ────────────────────────────────────

export async function registrarGPS(
  ot_id: string,
  tipo: "salida" | "checkin" | "checkout",
  lat: number,
  lng: number
) {
  if (!UUID_RE.test(ot_id)) throw new Error("ID de OT inválido.");
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) throw new Error("Coordenadas GPS inválidas.");
  const usuario = await getUsuario();
  if (!usuario) throw new Error("No autorizado");
  await verificarOwnershipOT(ot_id, usuario);

  const data =
    tipo === "salida"   ? { gps_salida_lat: lat,   gps_salida_lng: lng } :
    tipo === "checkin"  ? { gps_checkin_lat: lat,  gps_checkin_lng: lng } :
                          { gps_checkout_lat: lat, gps_checkout_lng: lng };

  await prisma.ordenTrabajo.update({ where: { id: ot_id }, data });
  revalidatePath(`/tecnico/ot/${ot_id}`);
}

// ── Subir fotos desde el móvil ───────────────────────────────────────────────

const FOTO_TIPOS_VALIDOS = new Set(["image/jpeg", "image/png", "image/webp", "image/heic"]);
const FOTO_MAX_SIZE = 10 * 1024 * 1024; // 10 MB
const FOTO_MAX_COUNT = 10;

export async function subirFotosOT(ot_id: string, formData: FormData) {
  if (!UUID_RE.test(ot_id)) throw new Error("ID de OT inválido.");
  const usuario = await getUsuario();
  if (!usuario) throw new Error("No autorizado");
  await verificarOwnershipOT(ot_id, usuario);

  const supabaseAdmin = createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  const ot = await prisma.ordenTrabajo.findUnique({ where: { id: ot_id } });
  if (!ot) throw new Error("OT no encontrada");

  const fotosActuales: string[] = ot.fotos_urls ? JSON.parse(ot.fotos_urls) : [];
  const nuevasUrls: string[] = [];

  const files = formData.getAll("fotos") as File[];
  if (files.length === 0) throw new Error("No se recibieron archivos.");
  if (fotosActuales.length + files.length > FOTO_MAX_COUNT) {
    throw new Error(`No se pueden subir más de ${FOTO_MAX_COUNT} fotos por OT.`);
  }

  for (const file of files) {
    if (!FOTO_TIPOS_VALIDOS.has(file.type)) throw new Error(`Tipo de archivo no permitido: ${file.type}`);
    if (file.size > FOTO_MAX_SIZE) throw new Error(`La foto "${file.name}" supera el límite de 10 MB.`);
    const ext = file.name.split(".").pop() ?? "jpg";
    const filename = `ot-${ot.numero}-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;

    const { error } = await supabaseAdmin.storage
      .from("ot-fotos")
      .upload(filename, file, { contentType: file.type, upsert: false });

    if (error) {
      console.error("[ot/subirFotos] Supabase storage error:", error.message);
      throw new Error("Error al subir la foto. Intentá de nuevo.");
    }

    const { data } = supabaseAdmin.storage.from("ot-fotos").getPublicUrl(filename);
    nuevasUrls.push(data.publicUrl);
  }

  await prisma.ordenTrabajo.update({
    where: { id: ot_id },
    data: { fotos_urls: JSON.stringify([...fotosActuales, ...nuevasUrls]) },
  });

  revalidatePath(`/tecnico/ot/${ot_id}`);
  revalidatePath(`/admin/ot/${ot_id}`);
  return nuevasUrls;
}

// ── Guardar firma del cliente ─────────────────────────────────────────────────

const FIRMA_MAX_SIZE = 500 * 1024; // 500 KB en base64

export async function guardarFirmaCliente(ot_id: string, firmaDataUrl: string) {
  if (!UUID_RE.test(ot_id)) throw new Error("ID de OT inválido.");
  if (!firmaDataUrl.startsWith("data:image/")) throw new Error("Formato de firma inválido.");
  if (firmaDataUrl.length > FIRMA_MAX_SIZE) throw new Error("La firma supera el tamaño máximo.");
  const usuario = await getUsuario();
  if (!usuario) throw new Error("No autorizado");
  await verificarOwnershipOT(ot_id, usuario);

  const supabaseAdmin = createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  const ot = await prisma.ordenTrabajo.findUnique({ where: { id: ot_id } });
  if (!ot) throw new Error("OT no encontrada");

  // Convertir dataURL a buffer
  const base64 = firmaDataUrl.replace(/^data:image\/\w+;base64,/, "");
  const buffer = Buffer.from(base64, "base64");
  const filename = `firma-ot-${ot.numero}.png`;

  const { error } = await supabaseAdmin.storage
    .from("ot-firmas")
    .upload(filename, buffer, { contentType: "image/png", upsert: true });

  if (error) {
    console.error("[ot/guardarFirma] Supabase storage error:", error.message);
    throw new Error("Error al guardar la firma. Intentá de nuevo.");
  }

  const { data } = supabaseAdmin.storage.from("ot-firmas").getPublicUrl(filename);

  await prisma.ordenTrabajo.update({
    where: { id: ot_id },
    data: { firma_cliente_url: data.publicUrl, conformidad_firmada: true },
  });

  revalidatePath(`/tecnico/ot/${ot_id}`);
  revalidatePath(`/admin/ot/${ot_id}`);
  return data.publicUrl;
}

// ── Editar notas/materiales/costo (admin) ─────────────────────────────────────

export async function actualizarOT(
  ot_id: string,
  data: {
    notas_admin?: string;
    materiales_usados?: string;
    costo_estimado?: number;
    fecha_visita?: Date;
  }
) {
  if (!UUID_RE.test(ot_id)) throw new Error("ID de OT inválido.");
  await requireAdmin();

  const ot = await prisma.ordenTrabajo.update({
    where: { id: ot_id },
    data: {
      notas_admin:       data.notas_admin       ?? undefined,
      materiales_usados: data.materiales_usados ?? undefined,
      costo_estimado:    data.costo_estimado    ?? undefined,
      fecha_visita:      data.fecha_visita      ?? undefined,
    },
  });

  revalidatePath("/admin/ot");
  revalidatePath(`/admin/ot/${ot_id}`);
  return ot;
}

// ── Materiales desde catálogo (técnico o admin) — Fase 9 ─────────────────────
// Complementa (no reemplaza) el textarea legacy `materiales_usados`.
//
// Tocar materiales DESPUÉS de completar la OT está PERMITIDO a propósito: el
// técnico se olvidó de una línea, o cargó una de más, y se da cuenta al minuto
// de cerrar. Prohibirlo lo obligaría a llamar a la oficina por una corrección
// de dos toques. Lo que no se puede permitir es que el depósito quede
// mintiendo, así que cada alta y cada baja sobre una OT ya cerrada vuelve a
// pasar por `conciliarStockDeOT`: si falta descontar, descuenta; si se
// descontó de más, devuelve. La función es idempotente y calcula contra el
// kardex, así que llamarla de nuevo nunca duplica un movimiento.

/**
 * Deja el depósito al día si la OT ya está cerrada. En cualquier otro estado no
 * hace nada: el consumo se registra recién al completar, porque hasta entonces
 * los materiales todavía se están editando y la mercadería está en la camioneta.
 */
async function conciliarSiEstaCerrada(
  ot_id: string,
  usuario: Perfil,
): Promise<void> {
  const ot = await prisma.ordenTrabajo.findUnique({
    where: { id: ot_id },
    select: { estado: true, numero: true },
  });
  if (ot?.estado !== "COMPLETADA") return;

  await prisma.$transaction(
    (tx) =>
      conciliarStockDeOT(tx, {
        otId: ot_id,
        otNumero: ot.numero,
        actor: { id: usuario.id, nombre: usuario.nombre ?? "Usuario" },
      }),
    TX_CONCILIACION_STOCK,
  );
  revalidatePath("/admin/productos");
}

export async function agregarMaterialOT(ot_id: string, material_id: string, cantidad: number) {
  if (!UUID_RE.test(ot_id)) throw new Error("ID de OT inválido.");
  if (!UUID_RE.test(material_id)) throw new Error("ID de material inválido.");
  const usuario = await getUsuario();
  if (!usuario) throw new Error("No autorizado");

  await verificarOwnershipOT(ot_id, usuario);

  const material = await prisma.materialCatalogo.findUnique({ where: { id: material_id } });
  if (!material || !material.activo) throw new Error("Material no disponible en el catálogo.");

  const validacion = validarCantidadMaterial(cantidad, material.unidad);
  if (!validacion.valido) throw new Error(validacion.error);

  const registro = await prisma.materialUsadoOT.create({
    data: {
      ot_id,
      material_id,
      cantidad,
      // Snapshot: si el costo de referencia cambia después, esta línea no se ve afectada.
      costo_unitario: material.costo_referencia ?? null,
    },
    include: { material: true },
  });

  await conciliarSiEstaCerrada(ot_id, usuario);

  revalidatePath(`/tecnico/ot/${ot_id}`);
  revalidatePath(`/admin/ot/${ot_id}`);
  return registro;
}

export async function quitarMaterialOT(id: string) {
  if (!UUID_RE.test(id)) throw new Error("ID inválido.");
  const usuario = await getUsuario();
  if (!usuario) throw new Error("No autorizado");

  const registro = await prisma.materialUsadoOT.findUnique({
    where: { id },
    select: { ot_id: true },
  });
  if (!registro) throw new Error("Registro no encontrado.");

  await verificarOwnershipOT(registro.ot_id, usuario);

  await prisma.materialUsadoOT.delete({ where: { id } });

  await conciliarSiEstaCerrada(registro.ot_id, usuario);

  revalidatePath(`/tecnico/ot/${registro.ot_id}`);
  revalidatePath(`/admin/ot/${registro.ot_id}`);
  return { ot_id: registro.ot_id };
}
