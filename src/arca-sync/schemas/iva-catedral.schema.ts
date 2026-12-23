import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, SchemaTypes, Types } from 'mongoose';
import { baseSchemaOptions } from '../../common/database/base-schema.options';

/** Columnas del Excel de compras de Catedral que el estudio puede dejar en 0. */
export const COLUMNAS_EN_CERO = [
  'noAlcanzado',
  'impuestosInternos',
  'percepcionesIVA',
  'percepcionesIB',
  'percepcionesIG',
  'percepcionesBP',
] as const;

export type IvaCatedralFormaDocument = HydratedDocument<IvaCatedralForma>;

/**
 * Cómo se arma el archivo de IVA para Catedral de un cliente. Se elige una vez
 * y queda guardado: cada colaboradora lo arma a su manera (pedido explícito).
 */
@Schema(baseSchemaOptions)
export class IvaCatedralForma {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Cliente', required: true })
  clienteId: Types.ObjectId;

  /** Columnas que van en 0 en el archivo (los datos de ARCA no se tocan). */
  @Prop({ type: [String], default: [] })
  columnasEnCero: string[];

  /** 1 = contado, 0 = cuenta corriente. */
  @Prop({ default: 1 })
  condCompra: number;

  @Prop({ default: 1 })
  clasificacionCF: number;

  @Prop({ default: 1 })
  imputacionCF: number;

  /** CUIT de los proveedores cuyas compras nunca van en el archivo de este cliente (ej. gastos personales). */
  @Prop({ type: [String], default: [] })
  proveedoresExcluidos: string[];

  @Prop({ type: SchemaTypes.ObjectId, ref: 'Estudio', required: true, index: true })
  estudioId: Types.ObjectId;
}

export const IvaCatedralFormaSchema = SchemaFactory.createForClass(IvaCatedralForma);
IvaCatedralFormaSchema.index({ estudioId: 1, clienteId: 1 }, { unique: true });

export type IvaCatedralMesDocument = HydratedDocument<IvaCatedralMes>;

/**
 * Comprobantes de un mes tal como los dejó el usuario (corregidos a mano o
 * subidos desde el Libro IVA). Mientras no exista, el Frontend los arma con lo
 * último sincronizado de ARCA. Se guardan con todos sus importes: poner una
 * columna en 0 es cosa del archivo, no de lo guardado.
 */
@Schema(baseSchemaOptions)
export class IvaCatedralMes {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Cliente', required: true })
  clienteId: Types.ObjectId;

  /** CUIT del contribuyente: el propio cliente o uno de sus representados. */
  @Prop({ required: true })
  cuit: string;

  /** AAAA-MM. */
  @Prop({ required: true })
  periodo: string;

  @Prop({ type: SchemaTypes.Mixed })
  compras?: Record<string, unknown>[];

  @Prop({ type: SchemaTypes.Mixed })
  ventas?: Record<string, unknown>[];

  /**
   * Cómo estaba el mes en ARCA cuando se trajo el Libro IVA: fecha ("dd/mm/aaaa") si ya estaba
   * presentado, vacío si era un borrador. Sin el campo = no vino de ARCA (subido o corregido a mano).
   */
  @Prop()
  presentado?: string;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'Estudio', required: true, index: true })
  estudioId: Types.ObjectId;
}

export type IvaCatedralLibroDocument = HydratedDocument<IvaCatedralLibro>;

/**
 * El Libro IVA de un mes tal como lo entregó ARCA la última vez (los dos CSV, sin tocar). Se
 * guarda cada vez que se trae —de noche, solo, o desde la pantalla— para que al abrir el mes
 * ya esté. No es lo que el usuario corrigió: eso va en `IvaCatedralMes`.
 */
@Schema(baseSchemaOptions)
export class IvaCatedralLibro {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Cliente', required: true })
  clienteId: Types.ObjectId;

  @Prop({ required: true })
  cuit: string;

  /** AAAA-MM. */
  @Prop({ required: true })
  periodo: string;

  @Prop({ required: true })
  compras: string;

  @Prop({ required: true })
  ventas: string;

  /** Fecha ("dd/mm/aaaa") si el mes ya estaba presentado; vacío = borrador. */
  @Prop({ default: '' })
  presentado: string;

  @Prop({ required: true })
  traidoEn: Date;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'Estudio', required: true, index: true })
  estudioId: Types.ObjectId;
}

export const IvaCatedralLibroSchema = SchemaFactory.createForClass(IvaCatedralLibro);
IvaCatedralLibroSchema.index({ estudioId: 1, clienteId: 1, cuit: 1, periodo: 1 }, { unique: true });

export const IvaCatedralMesSchema = SchemaFactory.createForClass(IvaCatedralMes);
IvaCatedralMesSchema.index({ estudioId: 1, clienteId: 1, cuit: 1, periodo: 1 }, { unique: true });
