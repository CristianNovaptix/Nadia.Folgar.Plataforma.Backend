import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { baseSchemaOptions } from '../../common/database/base-schema.options';

export type AlertaTareaLlegadaDocument = HydratedDocument<AlertaTareaLlegada>;

/**
 * Cuándo llegó una notificación de la campanita del Inicio (igual para todos los usuarios).
 * Se guarda la primera vez que la tarea aparece como vencida o como por vencer, y no se
 * vuelve a tocar: así la hora no cambia aunque después se cambie la anticipación. Si la
 * tarea cambia de vencimiento, o pasa de "por vencer" a "vencida", es una llegada nueva.
 */
@Schema(baseSchemaOptions)
export class AlertaTareaLlegada {
  @Prop({ type: Types.ObjectId, ref: 'TareaPresentacion', required: true })
  tareaId: Types.ObjectId;

  @Prop({ type: Date, required: true })
  fechaHasta: Date;

  @Prop({ type: String, enum: ['vencida', 'por_vencer'], required: true })
  tipo: 'vencida' | 'por_vencer';

  @Prop({ type: Date, required: true })
  llegoEn: Date;
}

export const AlertaTareaLlegadaSchema = SchemaFactory.createForClass(AlertaTareaLlegada);
AlertaTareaLlegadaSchema.index({ tareaId: 1, fechaHasta: 1, tipo: 1 }, { unique: true });
