import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, SchemaTypes, Types } from 'mongoose';
import { baseSchemaOptions } from '../../common/database/base-schema.options';

export type ReunionDocument = HydratedDocument<Reunion>;

/** Reunión/meet cargada a mano (card "Reuniones / Meets" del Inicio) — con un cliente o con cualquier otra persona. */
@Schema(baseSchemaOptions)
export class Reunion {
  @Prop({ required: true, trim: true })
  titulo: string;

  @Prop({ required: true, index: true })
  fecha: Date;

  /** Opcional: una reunión puede no ser con un cliente de la cartera. */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Cliente' })
  clienteId?: Types.ObjectId;

  /** Link de Meet/Zoom/etc. */
  @Prop({ trim: true })
  enlace?: string;

  /** Quién la cargó. Las reuniones viejas no lo tienen y se siguen viendo para todos. */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', index: true })
  creadoPor?: Types.ObjectId;

  /** Integrantes de Personal invitados: la reunión aparece también en su calendario. */
  @Prop({ type: [{ type: SchemaTypes.ObjectId, ref: 'User' }], default: [], index: true })
  miembros: Types.ObjectId[];

  /** Papelera del calendario: oculta la reunión hasta restaurarla o eliminarla definitivamente. */
  @Prop({ default: false, index: true })
  enPapelera: boolean;

  /**
   * Evento de Google Calendar de la reunión. Desde el 01-12-2026 hay uno solo:
   * el del organizador (`organizador: true`, quien la creó si tiene la cuenta
   * conectada), con el resto de los participantes como invitados — Google les
   * manda la invitación y la agenda en su propio calendario. Las entradas sin
   * `organizador` son copias sueltas del esquema anterior (un evento por
   * participante): se borran la próxima vez que se sincroniza la reunión.
   */
  @Prop({
    type: [
      {
        _id: false,
        userId: { type: SchemaTypes.ObjectId, ref: 'User' },
        eventId: String,
        organizador: Boolean,
      },
    ],
    default: [],
  })
  googleEventos: Array<{ userId: Types.ObjectId; eventId: string; organizador?: boolean }>;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'Estudio', required: true, index: true })
  estudioId: Types.ObjectId;
}

export const ReunionSchema = SchemaFactory.createForClass(Reunion);
