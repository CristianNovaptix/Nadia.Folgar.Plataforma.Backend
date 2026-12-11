import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import { SecretCipherService } from '../common/crypto/secret-cipher.service';
import { Cliente, ClienteSchema } from '../clientes/schemas/cliente.schema';
import { Feriado, FeriadoSchema } from '../inicio/schemas/feriado.schema';
import { Reunion, ReunionSchema } from '../inicio/schemas/reunion.schema';
import {
  TareaPresentacion,
  TareaPresentacionSchema,
} from '../iva-tareas/schemas/tarea-presentacion.schema';
import { Vencimiento, VencimientoSchema } from '../notificaciones/schemas/vencimiento.schema';
import { RealtimeModule } from '../realtime/realtime.module';
import { User, UserSchema } from '../users/schemas/user.schema';
import {
  GoogleCalendarCuenta,
  GoogleCalendarCuentaSchema,
} from './schemas/google-calendar-cuenta.schema';
import {
  GoogleCalendarPublicacion,
  GoogleCalendarPublicacionSchema,
} from './schemas/google-calendar-publicacion.schema';
import { GoogleCalendarAgendaService } from './google-calendar-agenda.service';
import { GoogleCalendarService } from './google-calendar.service';
import { GoogleCalendarController } from './google-calendar.controller';

@Module({
  imports: [
    JwtModule.register({}),
    RealtimeModule,
    MongooseModule.forFeature([
      { name: GoogleCalendarCuenta.name, schema: GoogleCalendarCuentaSchema },
      { name: GoogleCalendarPublicacion.name, schema: GoogleCalendarPublicacionSchema },
      { name: Reunion.name, schema: ReunionSchema },
      { name: User.name, schema: UserSchema },
      { name: Cliente.name, schema: ClienteSchema },
      { name: Vencimiento.name, schema: VencimientoSchema },
      { name: TareaPresentacion.name, schema: TareaPresentacionSchema },
      { name: Feriado.name, schema: FeriadoSchema },
    ]),
  ],
  controllers: [GoogleCalendarController],
  providers: [GoogleCalendarService, GoogleCalendarAgendaService, SecretCipherService],
  exports: [GoogleCalendarService],
})
export class GoogleCalendarModule {}
