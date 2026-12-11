import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, SchemaTypes, Types } from 'mongoose';
import { baseSchemaOptions } from '../../common/database/base-schema.options';

export type GoogleCalendarCuentaDocument = HydratedDocument<GoogleCalendarCuenta>;

/**
 * Cuenta de Google Calendar que conectó un usuario ("Sincronizar cuenta" en la
 * Agenda del estudio). Una por usuario: cada uno sincroniza la suya. Vive aparte
 * de `User` para que el refresh token (cifrado) nunca viaje en las respuestas de `/users`.
 */
@Schema(baseSchemaOptions)
export class GoogleCalendarCuenta {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true, unique: true })
  userId: Types.ObjectId;

  /** Email de la cuenta de Google conectada (solo para mostrarlo). */
  @Prop({ required: true, trim: true })
  email: string;

  /** Refresh token de Google, cifrado con `SecretCipherService`. */
  @Prop({ required: true })
  refreshTokenCifrado: string;

  /** `nextSyncToken` de Google: desde dónde leer los cambios hechos en su calendario. */
  @Prop()
  syncToken?: string;

  /** Última vez que se leyeron sus cambios (por push o por el cron de respaldo). */
  @Prop()
  ultimaSincronizacion?: Date;

  /**
   * Canal de push (`events.watch`): Google avisa a `GOOGLE_CALENDAR_WEBHOOK_URL`
   * cada cambio en su calendario. `canalToken` viaja en cada aviso y se compara
   * para descartar llamadas que no vengan de Google. Vence (`canalExpira`) y se
   * renueva solo antes de que pase.
   */
  @Prop({ index: true })
  canalId?: string;

  @Prop()
  canalResourceId?: string;

  @Prop()
  canalToken?: string;

  @Prop()
  canalExpira?: Date;

  /**
   * Google rechazó el refresh token (la usuaria revocó el acceso o, con la app
   * en modo "Prueba" de Google Cloud, venció a los 7 días): hay que volver a
   * conectar. Mientras tanto no se intenta sincronizar esta cuenta.
   */
  @Prop({ default: false })
  requiereReconexion: boolean;
}

export const GoogleCalendarCuentaSchema = SchemaFactory.createForClass(GoogleCalendarCuenta);
