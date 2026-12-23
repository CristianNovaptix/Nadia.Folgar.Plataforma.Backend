/**
 * Puerto de acceso al portal de ARCA con la clave fiscal de un cliente
 * (patrón puerto/adapter, mismo criterio que `ArcaMonitorPort`).
 * `ArcaSyncService` depende solo de esta interfaz, inyectada con
 * `ARCA_PORTAL_PORT`.
 *
 * Los 4 bloques son los que pidió el usuario para la pestaña ARCA de
 * "Notificaciones": Vencimientos, Comprobantes, VEP y pagos, Presentaciones.
 * Cada bloque es `null` mientras el adapter todavía no sepa leerlo de ARCA —
 * distinto de `[]`, que significa "se leyó y no hay nada".
 */
export interface ArcaCredenciales {
  /** CUIT/CUIL con el que se entra a ARCA, solo dígitos. */
  cuit: string;
  password: string;
}

/** Agenda de vencimientos de ARCA. */
export interface ArcaVencimiento {
  concepto: string;
  impuesto?: string;
  periodo?: string;
  fecha: string; // ISO
  importe?: number;
  estado: 'pendiente' | 'proximo' | 'vencido' | 'cumplido';
}

/** Portal IVA / Mis Comprobantes: emitidos (venta) y recibidos (compra) juntos. */
export interface ArcaComprobante {
  tipo: 'venta' | 'compra';
  /** Ej. "Factura A", "Nota de crédito B". */
  clase: string;
  fecha: string; // ISO
  periodo: string; // YYYY-MM
  puntoVenta?: number;
  numero?: string;
  cuitContraparte: string;
  razonSocialContraparte?: string;
  importeTotal: number;
  iva: number;
  /** Código de ARCA del tipo de comprobante (1 = Factura A, 11 = Factura C…). */
  codigo?: number;
  /** Importes desglosados, para armar el archivo de IVA de Catedral. Solo los distintos de 0. */
  detalle?: ArcaComprobanteDetalle;
}

/**
 * Desglose de un comprobante de "Mis Comprobantes". ARCA no separa ahí las
 * percepciones ni los impuestos internos: vienen todos juntos en `otrosTributos`.
 */
export interface ArcaComprobanteDetalle {
  numeroHasta?: string;
  /** 80 = CUIT, 96 = DNI… */
  tipoDocContraparte?: number;
  neto0?: number;
  neto25?: number;
  iva25?: number;
  neto5?: number;
  iva5?: number;
  neto105?: number;
  iva105?: number;
  neto21?: number;
  iva21?: number;
  neto27?: number;
  iva27?: number;
  noGravado?: number;
  exento?: number;
  otrosTributos?: number;
}

/** VEP generados para el contribuyente (incluso por terceros). */
export interface ArcaVep {
  numero: string;
  impuesto: string;
  periodo?: string;
  importe: number;
  fechaGeneracion?: string; // ISO
  fechaPago?: string; // ISO
  fechaVencimiento?: string; // ISO
  estado: 'generado' | 'pendiente' | 'pagado' | 'vencido';
}

/** DDJJ presentadas y pendientes (Cuentas Tributarias / Presentación de DDJJ y Pagos). */
export interface ArcaPresentacion {
  impuesto: string;
  formulario?: string;
  periodo: string;
  fechaPresentacion?: string; // ISO
  fechaVencimiento?: string; // ISO
  estado: 'presentada' | 'pendiente';
}

/** Deuda del Sistema de Cuentas Tributarias ("Estado de cuenta"), con intereses calculados al día. */
export interface ArcaDeuda {
  impuesto: string;
  concepto: string;
  subconcepto: string;
  periodo: string;
  anticipoCuota: number;
  fechaVencimiento?: string; // ISO
  saldo: number;
  interesesResarcitorios: number;
  interesesPunitorios: number;
  vencida: boolean;
}

/** Un renglón de la cuenta corriente de autónomos/monotributistas (CCMA), tal como lo muestra ARCA. */
export interface ArcaMovimientoCcma {
  periodo: string; // AAAA-MM
  impuesto: string;
  concepto: string;
  subconcepto: string;
  descripcion: string;
  fechaMovimiento?: string; // ISO
  debe?: number;
  haber?: number;
  /** Solo en el renglón "Saldo" que cierra cada período (negativo = deuda). */
  saldo?: number;
}

/** "Cálculo de deuda" de la cuenta corriente (CCMA): totales y movimientos desde `desde`. */
export interface ArcaCuentaCorriente {
  desde: string; // AAAA-MM
  hasta: string; // AAAA-MM
  saldoDeudor: number;
  obligacionDeudor: number;
  accesoriosDeudor: number;
  saldoAcreedor: number;
  obligacionAcreedor: number;
  accesoriosAcreedor: number;
  movimientos: ArcaMovimientoCcma[];
}

export type ArcaBloque = 'vencimientos' | 'deudas' | 'cuentaCorriente' | 'comprobantes' | 'veps' | 'presentaciones';

export interface ArcaDatos {
  vencimientos: ArcaVencimiento[] | null;
  deudas: ArcaDeuda[] | null;
  cuentaCorriente: ArcaCuentaCorriente | null;
  comprobantes: ArcaComprobante[] | null;
  veps: ArcaVep[] | null;
  presentaciones: ArcaPresentacion[] | null;
  /** Por qué un bloque quedó en `null` (ej. ARCA no ofrece ese servicio para este CUIT). */
  notas: Partial<Record<ArcaBloque, string>>;
}

export const ARCA_DATOS_VACIOS: ArcaDatos = {
  vencimientos: null,
  deudas: null,
  cuentaCorriente: null,
  comprobantes: null,
  veps: null,
  presentaciones: null,
  notas: {},
};

/** El propio cliente y las personas que representa en ARCA (ej. una sociedad). */
export interface ArcaContribuyente {
  cuit: string;
  nombre: string;
}

export interface ArcaSincronizacionResultado {
  /** El primero es siempre el CUIT con el que se entró (el propio cliente). */
  contribuyentes: ArcaContribuyente[];
  datosPorCuit: Record<string, ArcaDatos>;
}

/** Los dos CSV del Libro IVA Digital de un mes, tal como los baja ARCA. */
export interface ArcaLibroIva {
  compras: string;
  ventas: string;
  /** Fecha ("dd/mm/aaaa") en que se presentó ese mes en ARCA; vacío = todavía es un borrador. */
  presentado?: string;
}

export interface ArcaPortalPort {
  sincronizar(credenciales: ArcaCredenciales): Promise<ArcaSincronizacionResultado>;
  /**
   * Portal IVA → Libro IVA del período ("AAAA-MM") → "Importar desde ARCA" en Compras y Ventas →
   * Vista previa → exportar. Nunca finaliza ni presenta la declaración.
   */
  descargarLibroIva(credenciales: ArcaCredenciales, cuit: string, periodo: string): Promise<ArcaLibroIva>;
}

export const ARCA_PORTAL_PORT = Symbol('ARCA_PORTAL_PORT');
