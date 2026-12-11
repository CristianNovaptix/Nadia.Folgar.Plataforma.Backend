import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { baseSchemaOptions } from '../../common/database/base-schema.options';

export type AlertaArcaEstadoDocument = HydratedDocument<AlertaArcaEstado>;

/**
 * Estado, para UN usuario, de la notificación única "no se pudo sincronizar con ARCA"
 * de la campanita del Inicio: leída, archivada, en papelera o eliminada. El listado de
 * clientes no se guarda acá (se calcula). `claves` son los clientes y motivos que tenía
 * el listado cuando se tocó el estado: si aparece uno que no estaba, es una notificación
 * nueva y vuelve a la bandeja sin leer.
 */
@Schema(baseSchemaOptions)
export class AlertaArcaEstado {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, unique: true })
  userId: Types.ObjectId;

  @Prop({ type: [String], default: [] })
  claves: string[];

  @Prop({ default: false })
  leida: boolean;

  @Prop({ default: false })
  archivada: boolean;

  @Prop({ default: false })
  enPapelera: boolean;

  @Prop({ default: false })
  eliminada: boolean;
}

export const AlertaArcaEstadoSchema = SchemaFactory.createForClass(AlertaArcaEstado);
