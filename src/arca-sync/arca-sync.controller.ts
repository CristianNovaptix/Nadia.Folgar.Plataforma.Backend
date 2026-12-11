import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { veTodosLosClientes } from '../common/database/alcance-clientes';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Types } from 'mongoose';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Permissions } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/permissions';
import { AuthenticatedUser } from '../common/types/authenticated-user';
import { ArcaSyncService } from './arca-sync.service';
import { AlertasArcaService } from './alertas-arca.service';
import { UpdateNotificacionArcaDto } from './dto/update-notificacion-arca.dto';

/**
 * Pestaña ARCA de "Notificaciones" del Frontend. Nunca devuelve la clave
 * fiscal: solo el estado de la última sincronización y los 4 bloques leídos.
 */
@ApiTags('arca-sync')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('arca-sync')
export class ArcaSyncController {
  constructor(
    private readonly arcaSyncService: ArcaSyncService,
    private readonly alertasArcaService: AlertasArcaService,
  ) {}

  @Get()
  @Permissions(PERMISSIONS.NOTIFICACIONES_READ)
  findAll(@CurrentUser() user: AuthenticatedUser) {
    return this.arcaSyncService.findAll(new Types.ObjectId(user.estudioId));
  }

  /** Clientes cuyas ventas y compras no se pueden bajar de ARCA: solo la Contadora (rol `admin`). */
  @Get('alertas')
  @Permissions(PERMISSIONS.NOTIFICACIONES_READ)
  alertas(@CurrentUser() user: AuthenticatedUser) {
    if (!veTodosLosClientes(user)) {
      throw new ForbiddenException('Solo la Contadora ve las alertas de sincronización con ARCA');
    }
    return this.arcaSyncService.alertas(new Types.ObjectId(user.estudioId));
  }

  /**
   * La misma alerta como UNA notificación de la campanita del Inicio (con el listado de
   * clientes adentro) y el estado propio de quien la mira: leída, archivada, papelera.
   */
  @Get('alertas/notificacion')
  @Permissions(PERMISSIONS.NOTIFICACIONES_READ)
  notificacion(@CurrentUser() user: AuthenticatedUser) {
    this.soloContadora(user);
    return this.alertasArcaService.obtener(
      new Types.ObjectId(user.estudioId),
      new Types.ObjectId(user.userId),
    );
  }

  @Patch('alertas/notificacion')
  @Permissions(PERMISSIONS.NOTIFICACIONES_READ)
  actualizarNotificacion(
    @Body() dto: UpdateNotificacionArcaDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    this.soloContadora(user);
    return this.alertasArcaService.actualizar(
      new Types.ObjectId(user.estudioId),
      new Types.ObjectId(user.userId),
      dto,
    );
  }

  /** Eliminación definitiva: no vuelve a aparecer salvo que falle un cliente nuevo. */
  @Delete('alertas/notificacion')
  @Permissions(PERMISSIONS.NOTIFICACIONES_READ)
  eliminarNotificacion(@CurrentUser() user: AuthenticatedUser) {
    this.soloContadora(user);
    return this.alertasArcaService.actualizar(
      new Types.ObjectId(user.estudioId),
      new Types.ObjectId(user.userId),
      { eliminada: true, enPapelera: false },
    );
  }

  private soloContadora(user: AuthenticatedUser) {
    if (!veTodosLosClientes(user)) {
      throw new ForbiddenException('Solo la Contadora ve las alertas de sincronización con ARCA');
    }
  }

  @Get(':clienteId')
  @Permissions(PERMISSIONS.NOTIFICACIONES_READ)
  findOne(@Param('clienteId') clienteId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.arcaSyncService.findOne(clienteId, new Types.ObjectId(user.estudioId));
  }

  /** "Actualizar ahora": no espera a la sincronización automática diaria. */
  @Post(':clienteId/sincronizar')
  @Permissions(PERMISSIONS.NOTIFICACIONES_WRITE)
  sincronizar(@Param('clienteId') clienteId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.arcaSyncService.sincronizarCliente(clienteId, new Types.ObjectId(user.estudioId));
  }
}
