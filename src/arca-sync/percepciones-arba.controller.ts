import { Body, Controller, Delete, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Types } from 'mongoose';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Permissions } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/permissions';
import { AuthenticatedUser } from '../common/types/authenticated-user';
import {
  BorrarComprobantesDto,
  GuardarFacturasPaginaDto,
  GuardarMesPercepcionesArbaDto,
  LeerPaginaPercepcionesArbaDto,
} from './dto/percepciones-arba.dto';
import { PercepcionesArbaService } from './percepciones-arba.service';

/** Pestaña "Percepciones ARBA" de ARCA. Mismos permisos que el resto de ARCA. */
@ApiTags('percepciones-arba')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('percepciones-arba')
export class PercepcionesArbaController {
  constructor(private readonly percepcionesArbaService: PercepcionesArbaService) {}

  /** Los meses trabajados del agente (`cuit`), del más nuevo al más viejo. */
  @Get(':clienteId')
  @Permissions(PERMISSIONS.NOTIFICACIONES_READ)
  listarMeses(
    @Param('clienteId') clienteId: string,
    @Query('cuit') cuit: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.percepcionesArbaService.listarMeses(
      clienteId,
      cuit,
      new Types.ObjectId(user.estudioId),
    );
  }

  /** Sube una página (o foto) de las facturas del mes y la lee con IA. */
  @Post(':clienteId/:periodo/paginas')
  @Permissions(PERMISSIONS.NOTIFICACIONES_WRITE)
  leerPagina(
    @Param('clienteId') clienteId: string,
    @Param('periodo') periodo: string,
    @Body() dto: LeerPaginaPercepcionesArbaDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.percepcionesArbaService.leerPagina(
      clienteId,
      periodo,
      dto,
      new Types.ObjectId(user.estudioId),
    );
  }

  @Post(':clienteId/paginas/:paginaId/leer')
  @Permissions(PERMISSIONS.NOTIFICACIONES_WRITE)
  volverALeer(
    @Param('clienteId') clienteId: string,
    @Param('paginaId') paginaId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.percepcionesArbaService.volverALeer(
      clienteId,
      paginaId,
      new Types.ObjectId(user.estudioId),
    );
  }

  @Put(':clienteId/paginas/:paginaId/facturas')
  @Permissions(PERMISSIONS.NOTIFICACIONES_WRITE)
  guardarFacturas(
    @Param('clienteId') clienteId: string,
    @Param('paginaId') paginaId: string,
    @Body() dto: GuardarFacturasPaginaDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.percepcionesArbaService.guardarFacturas(
      clienteId,
      paginaId,
      dto,
      new Types.ObjectId(user.estudioId),
    );
  }

  @Get(':clienteId/paginas/:paginaId/imagen')
  @Permissions(PERMISSIONS.NOTIFICACIONES_READ)
  imagenPagina(
    @Param('clienteId') clienteId: string,
    @Param('paginaId') paginaId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.percepcionesArbaService.imagenPagina(
      clienteId,
      paginaId,
      new Types.ObjectId(user.estudioId),
    );
  }

  @Delete(':clienteId/:periodo/archivos')
  @Permissions(PERMISSIONS.NOTIFICACIONES_WRITE)
  borrarArchivo(
    @Param('clienteId') clienteId: string,
    @Param('periodo') periodo: string,
    @Query('cuit') cuit: string,
    @Query('archivo') archivo: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.percepcionesArbaService.borrarArchivo(
      clienteId,
      periodo,
      cuit,
      archivo,
      new Types.ObjectId(user.estudioId),
    );
  }

  /** Borra comprobantes leídos de las facturas (selección del Detalle). */
  @Post(':clienteId/:periodo/comprobantes/borrar')
  @Permissions(PERMISSIONS.NOTIFICACIONES_WRITE)
  borrarComprobantes(
    @Param('clienteId') clienteId: string,
    @Param('periodo') periodo: string,
    @Body() dto: BorrarComprobantesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.percepcionesArbaService.borrarComprobantes(
      clienteId,
      periodo,
      dto,
      new Types.ObjectId(user.estudioId),
    );
  }

  /** Empezar de nuevo: borra facturas, CSV, correcciones y confirmación del mes. */
  @Delete(':clienteId/:periodo')
  @Permissions(PERMISSIONS.NOTIFICACIONES_WRITE)
  vaciarMes(
    @Param('clienteId') clienteId: string,
    @Param('periodo') periodo: string,
    @Query('cuit') cuit: string,
    @Query('conservarAlicuotas') conservarAlicuotas: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.percepcionesArbaService.vaciarMes(
      clienteId,
      periodo,
      cuit,
      conservarAlicuotas === 'true',
      new Types.ObjectId(user.estudioId),
    );
  }

  @Get(':clienteId/:periodo')
  @Permissions(PERMISSIONS.NOTIFICACIONES_READ)
  findMes(
    @Param('clienteId') clienteId: string,
    @Param('periodo') periodo: string,
    @Query('cuit') cuit: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.percepcionesArbaService.findMes(
      clienteId,
      periodo,
      cuit,
      new Types.ObjectId(user.estudioId),
    );
  }

  @Put(':clienteId/:periodo')
  @Permissions(PERMISSIONS.NOTIFICACIONES_WRITE)
  guardarMes(
    @Param('clienteId') clienteId: string,
    @Param('periodo') periodo: string,
    @Body() dto: GuardarMesPercepcionesArbaDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.percepcionesArbaService.guardarMes(
      clienteId,
      periodo,
      dto,
      new Types.ObjectId(user.estudioId),
      user,
    );
  }
}
