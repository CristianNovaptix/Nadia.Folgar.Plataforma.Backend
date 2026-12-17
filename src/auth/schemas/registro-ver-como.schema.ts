import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, SchemaTypes, Types } from 'mongoose';
import { baseSchemaOptions } from '../../common/database/base-schema.options';

export type RegistroVerComoDocument = HydratedDocument<RegistroVerComo>;

/** Quién miró la plataforma como otra persona y cuándo (`createdAt`). */
@Schema(baseSchemaOptions)
export class RegistroVerComo {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Estudio', required: true, index: true })
  estudioId: Types.ObjectId;

  /** La Contadora que miró. */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true })
  adminId: Types.ObjectId;

  @Prop({ required: true, enum: ['colaboradora', 'cliente'] })
  tipo: 'colaboradora' | 'cliente';

  /** Usuario (colaboradora) o cliente elegido. */
  @Prop({ type: SchemaTypes.ObjectId, required: true })
  personaId: Types.ObjectId;

  @Prop({ required: true })
  nombre: string;
}

export const RegistroVerComoSchema = SchemaFactory.createForClass(RegistroVerComo);
