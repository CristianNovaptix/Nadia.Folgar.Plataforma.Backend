import { ConfiguracionModule } from '../configuracion/configuracion.module';
import { PercepcionesArbaLectorService } from './percepciones-arba-lector.service';
import {
  PercepcionesArbaPagina,
  PercepcionesArbaPaginaSchema,
} from './schemas/percepciones-arba-pagina.schema';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Cliente, ClienteSchema } from '../clientes/schemas/cliente.schema';
import { SecretCipherService } from '../common/crypto/secret-cipher.service';
import { ArcaSincronizacion, ArcaSincronizacionSchema } from './schemas/arca-sincronizacion.schema';
import { ARCA_PORTAL_PORT } from './ports/arca-portal.port';
import { ArcaPlaywrightAdapter } from './adapters/arca-playwright.adapter';
import { ArcaSyncService } from './arca-sync.service';
import { ArcaSyncController } from './arca-sync.controller';
import { AlertasArcaService } from './alertas-arca.service';
import { AlertaArcaEstado, AlertaArcaEstadoSchema } from './schemas/alerta-arca-estado.schema';
import {
  IvaCatedralForma,
  IvaCatedralFormaSchema,
  IvaCatedralLibro,
  IvaCatedralLibroSchema,
  IvaCatedralMes,
  IvaCatedralMesSchema,
} from './schemas/iva-catedral.schema';
import { IvaCatedralService } from './iva-catedral.service';
import { LibroIvaService } from './libro-iva.service';
import { IvaCatedralController } from './iva-catedral.controller';
import { PercepcionesArbaMes, PercepcionesArbaMesSchema } from './schemas/percepciones-arba.schema';
import { PercepcionesArbaService } from './percepciones-arba.service';
import { PercepcionesArbaController } from './percepciones-arba.controller';

/**
 * Sincronización automática con ARCA usando la clave fiscal de cada cliente
 * (`Cliente.credencialesArca`). Alimenta la pestaña ARCA de "Notificaciones"
 * del Frontend. `SecretCipherService` se registra acá por el mismo criterio
 * que en `ClientesModule`: no tiene estado.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Cliente.name, schema: ClienteSchema },
      { name: ArcaSincronizacion.name, schema: ArcaSincronizacionSchema },
      { name: AlertaArcaEstado.name, schema: AlertaArcaEstadoSchema },
      { name: IvaCatedralForma.name, schema: IvaCatedralFormaSchema },
      { name: IvaCatedralMes.name, schema: IvaCatedralMesSchema },
      { name: IvaCatedralLibro.name, schema: IvaCatedralLibroSchema },
      { name: PercepcionesArbaMes.name, schema: PercepcionesArbaMesSchema },
      { name: PercepcionesArbaPagina.name, schema: PercepcionesArbaPaginaSchema },
    ]),
    ConfiguracionModule,
  ],
  controllers: [ArcaSyncController, IvaCatedralController, PercepcionesArbaController],
  providers: [
    ArcaSyncService,
    AlertasArcaService,
    IvaCatedralService,
    LibroIvaService,
    PercepcionesArbaService,
    PercepcionesArbaLectorService,
    SecretCipherService,
    { provide: ARCA_PORTAL_PORT, useClass: ArcaPlaywrightAdapter },
  ],
})
export class ArcaSyncModule {}
