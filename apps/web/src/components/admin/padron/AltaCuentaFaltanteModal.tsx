"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Button from "@/components/ui/Button";
import { FormField } from "@/components/ui/FormField";
import Input from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import Select from "@/components/ui/Select";
import { useToast } from "@/components/ui/Toast";
import { crearCuenta } from "@/app/admin/cuentas/actions";
import { siteConfig } from "@/config/site";
import type { CuentaSoftguard } from "@/lib/padron/faltantes";

/**
 * Lo que devuelve `crearCuenta`, escrito acá en vez de importado.
 *
 * `src/app/admin/cuentas/actions.ts` lleva `"use server"`, y los tipos que
 * cruzan esa frontera son territorio conocido de problemas: un `export type { X }`
 * en un módulo con esa directiva compila con tsc y con eslint y rompe
 * `next build` bajo Turbopack. Es la misma razón por la que los tipos del padrón
 * viven en `src/lib/padron/tipos.ts` y no en su archivo de acciones. Cuatro
 * líneas duplicadas cuestan menos que descubrir eso en el build de producción.
 */
interface ResultadoAlta {
  ok?: boolean;
  errores?: string[];
}

/**
 * Alta de una cuenta que le falta al portal.
 *
 * NO CREA NADA POR SU CUENTA: el formulario llama a `crearCuenta`, la misma
 * acción que usa la ficha del cliente, que ya valida que el código no esté
 * repetido, crea y audita. Lo único que agrega esta pantalla es PRE-CARGAR los
 * campos con lo que se leyó de SoftGuard, para que la persona confirme en vez de
 * tipear un código de memoria.
 *
 * SIN CANDIDATA, EL CÓDIGO LO PONE UNA PERSONA. El campo queda vacío y con la
 * explicación de dónde sacarlo. Nunca se sugiere un código inventado: un
 * `softguard_ref` que no existe en la central rompe para siempre el cruce entre
 * los dos sistemas, que es justamente lo que esta pantalla viene a construir.
 *
 * Todo el formulario es estado de React porque React 19 lo resetea en cada
 * envío: con campos no controlados, un error del servidor borraría la dirección
 * recién escrita y habría que rehacerla.
 */
export interface AltaPendiente {
  perfil_id: string;
  titular: string;
  /** La cuenta de SoftGuard que se propone, o null si hay que cargarla a mano. */
  candidata: CuentaSoftguard | null;
}

const CATEGORIAS = [
  { valor: "ALARMA_MONITOREO", texto: "Alarma y monitoreo" },
  { valor: "DOMOTICA", texto: "Domótica" },
  { valor: "CAMARA_CCTV", texto: "Cámaras CCTV" },
  { valor: "ANTENA_STARLINK", texto: "Antena StarLink" },
  { valor: "OTRO", texto: "Otro" },
];

/** La dirección que se muestra como descripción, armada con lo que trajo SoftGuard. */
function direccionDe(candidata: CuentaSoftguard | null): string {
  if (!candidata) return "";
  return [candidata.calle, candidata.localidad].filter(Boolean).join(", ");
}

export function AltaCuentaFaltanteModal({
  alta,
  tarifaEstandar,
  onClose,
}: {
  alta: AltaPendiente;
  /** Precio del abono vigente: es lo que se cobra por una cuenta nueva. */
  tarifaEstandar: number;
  onClose: () => void;
}) {
  const [estado, accion, creando] = useActionState<ResultadoAlta, FormData>(crearCuenta, {});
  const toast = useToast();
  const router = useRouter();

  const [ref, setRef] = useState(alta.candidata?.ref ?? "");
  const [descripcion, setDescripcion] = useState(direccionDe(alta.candidata));
  const [categoria, setCategoria] = useState("ALARMA_MONITOREO");
  const [calle, setCalle] = useState(alta.candidata?.calle ?? "");
  const [localidad, setLocalidad] = useState(alta.candidata?.localidad ?? "");
  const [provincia, setProvincia] = useState(alta.candidata?.provincia ?? siteConfig.contact.region);
  const [costo, setCosto] = useState(String(tarifaEstandar));

  const avisado = useRef<ResultadoAlta | null>(null);

  useEffect(() => {
    if (!estado.ok || avisado.current === estado) return;
    avisado.current = estado;
    toast({ title: "Cuenta creada", description: `Se dio de alta ${ref} para ${alta.titular}.` });
    // La conciliación se recalcula entera desde el servidor: con la cuenta nueva
    // el titular deja de aparecer en la lista de diferencias.
    router.refresh();
    onClose();
  }, [estado, toast, onClose, router, ref, alta.titular]);

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={`Dar de alta una cuenta de ${alta.titular}`}
      description={
        alta.candidata
          ? "El código y la dirección vienen del reporte de SoftGuard. Lo demás lo propone el portal: revisalo antes de confirmar."
          : "SoftGuard no tiene ninguna cuenta sin importar de este cliente, así que el código de abonado lo tenés que poner vos."
      }
    >
      <form action={accion} className="space-y-4">
        <input type="hidden" name="perfil_id" value={alta.perfil_id} />

        {estado.errores && (
          <ul
            role="alert"
            className="list-inside list-disc space-y-1 rounded-lg border border-red-800/60 bg-red-950/30 px-4 py-3 text-sm text-red-200"
          >
            {estado.errores.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        )}

        <FormField
          label="Código de abonado en SoftGuard"
          required
          hint={
            alta.candidata
              ? "Es el «Dealer/Cuenta» del reporte. Tiene que ser exactamente el mismo que en la central."
              : "Es el «Dealer/Cuenta» que ves en SoftGuard, con el formato ESI-0190. No lo inventes: un código que no existe en la central rompe el cruce entre los dos sistemas."
          }
        >
          {(campo) => (
            <Input
              {...campo}
              name="softguard_ref"
              type="text"
              required
              maxLength={30}
              value={ref}
              onChange={(e) => setRef(e.target.value.toUpperCase())}
              placeholder="ESI-0190"
              className="font-mono"
            />
          )}
        </FormField>

        <FormField label="Dirección de la instalación" required hint="Es lo que se ve en el listado de cuentas.">
          {(campo) => (
            <Input
              {...campo}
              name="descripcion"
              type="text"
              required
              maxLength={200}
              value={descripcion}
              onChange={(e) => setDescripcion(e.target.value)}
              placeholder="Rawson 255, Victoria"
            />
          )}
        </FormField>

        <div className="grid gap-4 sm:grid-cols-2">
          <FormField
            label="Qué se le instaló"
            required
            hint="El reporte de SoftGuard NO dice qué se instaló: viene puesto en «Alarma y monitoreo» porque es lo más común. Cambialo si este cliente tiene otra cosa."
          >
            {(campo) => (
              <Select
                {...campo}
                name="categoria"
                required
                value={categoria}
                onChange={(e) => setCategoria(e.target.value)}
              >
                {CATEGORIAS.map((c) => (
                  <option key={c.valor} value={c.valor}>
                    {c.texto}
                  </option>
                ))}
              </Select>
            )}
          </FormField>

          <FormField
            label="Abono mensual"
            required
            hint="Viene cargado con el abono vigente. Cambialo sólo si con este cliente hay otro acuerdo."
          >
            {(campo) => (
              <Input
                {...campo}
                name="costo_mensual"
                type="number"
                min="0"
                step="100"
                required
                value={costo}
                onChange={(e) => setCosto(e.target.value)}
              />
            )}
          </FormField>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <FormField label="Calle">
            {(campo) => (
              <Input
                {...campo}
                name="calle"
                type="text"
                maxLength={120}
                value={calle}
                onChange={(e) => setCalle(e.target.value)}
              />
            )}
          </FormField>
          <FormField label="Localidad">
            {(campo) => (
              <Input
                {...campo}
                name="localidad"
                type="text"
                maxLength={80}
                value={localidad}
                onChange={(e) => setLocalidad(e.target.value)}
              />
            )}
          </FormField>
          <FormField
            label="Provincia"
            hint={
              alta.candidata?.provincia
                ? "Viene del reporte de SoftGuard."
                : `El reporte no la trae: la pone el portal en «${siteConfig.contact.region}».`
            }
          >
            {(campo) => (
              <Input
                {...campo}
                name="provincia"
                type="text"
                maxLength={80}
                value={provincia}
                onChange={(e) => setProvincia(e.target.value)}
              />
            )}
          </FormField>
        </div>

        <p className="text-xs text-slate-400">
          El alta la hace la misma pantalla de cuentas de siempre: queda registrada con tu nombre y la cuenta
          empieza a facturarse el mes que viene.
        </p>

        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          <Button type="submit" isLoading={creando} loadingText="Creando la cuenta...">
            Dar de alta
          </Button>
          <Button type="button" variant="secondary" onClick={onClose} disabled={creando}>
            Cancelar
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export default AltaCuentaFaltanteModal;
