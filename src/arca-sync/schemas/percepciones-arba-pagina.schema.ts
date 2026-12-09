import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, SchemaTypes, Types } from 'mongoose';
import { baseSchemaOptions } from '../../common/database/base-schema.options';

export type PercepcionesArbaPaginaDocument = HydratedDocument<PercepcionesArbaPagina>;

/** Una percepción de IIBB leída de una factura (importes siempre positivos). */
export interface FacturaLeida {
  /** Código de comprobante de ARCA (1 = Factura A, 201 = FCE A…); null si no se pudo leer. */
  tipo: number | null;
  puntoVenta: number;
  numero: number;
  /** AAAA-MM-DD. */
  fecha: string;
  /** CUIT del comprador, solo dígitos. */
  cuit: string;
  nombre: string;
  neto: number;
  total: number;
  /** Percepción de IIBB de Buenos Aires (ARBA). */
  percepcion: number;
  alicuota?: number;
  base?: number;
  /** Percepciones de IIBB de otras jurisdicciones (CABA, etc.): no van en el lote de ARBA. */
  otrasPercepciones?: number;
  /** CUIT de quien emite, para avisar si la factura no es del agente. */
  cuitEmisor?: string;
}

/**
 * Una página (o foto) de las facturas del mes que subió la colaboradora, con lo
 * que la IA leyó de ella. La imagen se guarda para mostrarla al lado de cada
 * comprobante en la pantalla de verificación.
 */
@Schema(baseSchemaOptions)
export class PercepcionesArbaPagina {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Cliente', required: true })
  clienteId: Types.ObjectId;

  /** CUIT del agente. */
  @Prop({ required: true })
  cuit: string;

  /** AAAA-MM. */
  @Prop({ required: true })
  periodo: string;

  /** Nombre del archivo subido. */
  @Prop({ required: true })
  archivo: string;

  /** Número de página dentro del archivo, desde 1. */
  @Prop({ required: true })
  pagina: number;

  /** JPEG en base64 (el Frontend ya la achica). */
  @Prop({ required: true, select: false })
  imagen: string;

  @Prop({ type: [SchemaTypes.Mixed], default: [] })
  facturas: FacturaLeida[];

  /** Si la IA no pudo leerla. */
  @Prop()
  error?: string;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'Estudio', required: true, index: true })
  estudioId: Types.ObjectId;
}

export const PercepcionesArbaPaginaSchema = SchemaFactory.createForClass(PercepcionesArbaPagina);
PercepcionesArbaPaginaSchema.index(
  { estudioId: 1, clienteId: 1, cuit: 1, periodo: 1, archivo: 1, pagina: 1 },
  { unique: true },
);
