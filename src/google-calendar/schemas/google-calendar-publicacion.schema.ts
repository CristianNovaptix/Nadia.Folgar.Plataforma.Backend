import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, SchemaTypes, Types } from 'mongoose';
import { baseSchemaOptions } from '../../common/database/base-schema.options';

export type GoogleCalendarPublicacionDocument = HydratedDocument<GoogleCalendarPublicacion>;

export type TipoPublicacion = 'vencimiento' | 'tarea' | 'feriado';

/**
 * Qué vencimiento, tarea o feriado de la plataforma está publicado en el
 * Google Calendar de qué usuaria, y con qué evento. Lo mantiene
 * `GoogleCalendarAgendaService`: crea, actualiza o borra el evento cuando el
 * dato de la plataforma cambia (`hash`). Si la usuaria borra el evento desde
 * Google queda `descartado` y no se vuelve a crear mientras el dato no cambie.
 */
@Schema(baseSchemaOptions)
export class GoogleCalendarPublicacion {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true, index: true })
  userId: Types.ObjectId;

  @Prop({ required: true, enum: ['vencimiento', 'tarea', 'feriado'] })
  tipo: TipoPublicacion;

  /** `_id` del vencimiento/tarea/feriado manual, o `nac-YYYY-MM-DD` para un feriado nacional. */
  @Prop({ required: true })
  refId: string;

  @Prop({ required: true })
  eventId: string;

  /** Día del evento ("YYYY-MM-DD"): las publicaciones viejas no se tocan más. */
  @Prop({ required: true })
  fecha: string;

  /** Huella de título/fecha/descripción con la que se publicó. */
  @Prop({ required: true })
  hash: string;

  @Prop({ default: false })
  descartado: boolean;
}

export const GoogleCalendarPublicacionSchema =
  SchemaFactory.createForClass(GoogleCalendarPublicacion);
GoogleCalendarPublicacionSchema.index({ userId: 1, tipo: 1, refId: 1 }, { unique: true });
GoogleCalendarPublicacionSchema.index({ userId: 1, eventId: 1 });
