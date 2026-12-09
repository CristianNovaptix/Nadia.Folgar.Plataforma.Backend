import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, SchemaTypes, Types } from 'mongoose';
import { baseSchemaOptions } from '../../common/database/base-schema.options';
import {
  ChecklistItem,
  ChecklistItemSchema,
  Etiqueta,
  EtiquetaSchema,
  Jurisdiccion,
  Prioridad,
} from './tarea-presentacion.schema';

export type TareaAutomaticaDocument = HydratedDocument<TareaAutomatica>;

/**
 * Tarea que se repite sola (Configuración → "Tareas"): cada mes que le toca, se crea una tarjeta
 * en el tablero con estos mismos datos. Editarla actualiza las tarjetas ya creadas que sigan
 * abiertas; pausarla o eliminarla hace que deje de crearse (las tarjetas ya creadas quedan).
 */
@Schema(baseSchemaOptions)
export class TareaAutomatica {
  @Prop({ required: true, trim: true, maxlength: 300 })
  titulo: string;

  @Prop({ required: false, trim: true })
  descripcion?: string;

  /** Sin cliente = tarea general del estudio. */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Cliente', required: false })
  clienteId?: Types.ObjectId;

  @Prop({ type: String, enum: Jurisdiccion, required: false })
  jurisdiccion?: Jurisdiccion;

  @Prop({ type: [EtiquetaSchema], default: [] })
  etiquetas: Etiqueta[];

  @Prop({ type: String, enum: Prioridad, required: false })
  prioridad?: Prioridad;

  @Prop({ type: [Types.ObjectId], ref: 'User', default: [] })
  asignados: Types.ObjectId[];

  @Prop({ type: [ChecklistItemSchema], default: [] })
  checklist: ChecklistItem[];

  @Prop({ required: false, trim: true })
  portadaColor?: string;

  /** Meses (1-12) en que se crea la tarjeta. Vacío = todos. */
  @Prop({ type: [Number], default: [] })
  meses: number[];

  /**
   * Cada cuántos meses se crea la tarjeta (2 = "cada 60 días"). Sin cargar o 1 = se usa `meses`.
   * Con 2 o más, `meses` no se mira: se cuenta desde `desdePeriodo` ("YYYY-MM").
   */
  @Prop({ type: Number, min: 1, max: 12, required: false })
  cadaMeses?: number;

  @Prop({ type: String, required: false })
  desdePeriodo?: string;

  /** Día del mes en que se crea la tarjeta. Sin cargar = día 1. */
  @Prop({ type: Number, min: 1, max: 31, required: false })
  diaInicio?: number;

  /** Día del mes en que vence (31 = fin de mes). Menor que `diaInicio` = vence el mes siguiente. */
  @Prop({ type: Number, min: 1, max: 31, required: false })
  diaVencimiento?: number;

  /**
   * Vencimiento por día de la semana (ej. "1º viernes"): `semanaVencimiento` 1-4, o 5 = última;
   * `diaSemanaVencimiento` 0 (domingo) a 6 (sábado). Si están cargados, mandan sobre `diaVencimiento`.
   */
  @Prop({ type: Number, min: 1, max: 5, required: false })
  semanaVencimiento?: number;

  @Prop({ type: Number, min: 0, max: 6, required: false })
  diaSemanaVencimiento?: number;

  @Prop({ default: false })
  pausada: boolean;

  /** Meses ("YYYY-MM") en que ya se creó la tarjeta: no se repite aunque la tarjeta se borre. */
  @Prop({ type: [String], default: [] })
  periodosGenerados: string[];

  @Prop({ type: SchemaTypes.ObjectId, ref: 'Estudio', required: true, index: true })
  estudioId: Types.ObjectId;
}

export const TareaAutomaticaSchema = SchemaFactory.createForClass(TareaAutomatica);
