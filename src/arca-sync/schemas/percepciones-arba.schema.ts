import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, SchemaTypes, Types } from 'mongoose';
import { baseSchemaOptions } from '../../common/database/base-schema.options';
import type { FacturaLeida } from './percepciones-arba-pagina.schema';

export type PercepcionesArbaMesDocument = HydratedDocument<PercepcionesArbaMes>;

/**
 * DDJJ de percepciones de IIBB en ARBA (agente de percepción, actividad 7) de un
 * mes. ARCA trae el importe percibido de cada factura pero no la base ni la
 * alícuota: con la alícuota del padrón de cada comprador (una por mes) la
 * plataforma calcula la base. Acá queda lo que confirmó la colaboradora; el
 * archivo para ARBA lo arma el Frontend.
 */
@Schema(baseSchemaOptions)
export class PercepcionesArbaMes {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Cliente', required: true })
  clienteId: Types.ObjectId;

  /** CUIT del agente: el propio cliente o uno de sus representados. */
  @Prop({ required: true })
  cuit: string;

  /** AAAA-MM. */
  @Prop({ required: true })
  periodo: string;

  /** Alícuota del padrón de ARBA (en %) por CUIT del comprador percibido. */
  @Prop({ type: SchemaTypes.Mixed, default: {} })
  alicuotas: Record<string, number>;

  /** Ventas subidas del CSV de "Mis Comprobantes"; sin subir, salen de lo sincronizado. */
  @Prop({ type: SchemaTypes.Mixed })
  ventas?: Record<string, unknown>[];

  /** Correcciones a mano por comprobante (base, alícuota o "no va"), por id de la fila. */
  @Prop({ type: SchemaTypes.Mixed, default: {} })
  ediciones: Record<string, Record<string, unknown>>;

  /**
   * Comprobantes que la colaboradora cargó a mano porque no estaban en las facturas subidas
   * (mismo formato que lo leído por la IA). Van en el lote con id `man-tipo-pv-numero`.
   */
  @Prop({ type: [SchemaTypes.Mixed], default: undefined })
  manuales?: FacturaLeida[];

  /**
   * Sin facturas ni CSV, el mes se arma con lo sincronizado de ARCA solo si la colaboradora lo
   * eligió (`true`). `false` al borrar todas las facturas o empezar de nuevo, para que no vuelva
   * a aparecer solo lo de ARCA; sin dato (meses viejos), el Frontend decide.
   */
  @Prop()
  usarArca?: boolean;

  /**
   * La colaboradora revisó el mes y confirmó el lote. `huella` es el MD5 del .txt del lote
   * confirmado: si después cambia algo, el Frontend lo vuelve a mostrar como borrador.
   */
  @Prop({ type: SchemaTypes.Mixed })
  confirmacion?: {
    huella: string;
    cantidad: number;
    base: number;
    percepcion: number;
    usuarioId: string;
    usuario: string;
    fecha: Date;
  };

  @Prop({ type: SchemaTypes.ObjectId, ref: 'Estudio', required: true, index: true })
  estudioId: Types.ObjectId;
}

export const PercepcionesArbaMesSchema = SchemaFactory.createForClass(PercepcionesArbaMes);
PercepcionesArbaMesSchema.index(
  { estudioId: 1, clienteId: 1, cuit: 1, periodo: 1 },
  { unique: true },
);
