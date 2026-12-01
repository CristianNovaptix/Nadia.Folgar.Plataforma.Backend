import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Types } from 'mongoose';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Permissions } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/permissions';
import { AuthenticatedUser } from '../common/types/authenticated-user';
import { TareasAutomaticasService } from './tareas-automaticas.service';
import { CreateTareaAutomaticaDto, UpdateTareaAutomaticaDto } from './dto/tarea-automatica.dto';
import { CreateTareaAdjuntoDto } from './dto/create-tarea-adjunto.dto';

/** Vive en Configuración → "Tareas" (Frontend), así que usa los permisos de esa sección. */
@ApiTags('tareas-automaticas')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('tareas-automaticas')
export class TareasAutomaticasController {
  constructor(private readonly service: TareasAutomaticasService) {}

  @Get()
  @Permissions(PERMISSIONS.CONFIGURACION_READ)
  findAll(@CurrentUser() user: AuthenticatedUser) {
    return this.service.findAll(new Types.ObjectId(user.estudioId));
  }

  @Post()
  @Permissions(PERMISSIONS.CONFIGURACION_WRITE)
  create(@Body() dto: CreateTareaAutomaticaDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.create(dto, new Types.ObjectId(user.estudioId));
  }

  @Patch(':id')
  @Permissions(PERMISSIONS.CONFIGURACION_WRITE)
  update(
    @Param('id') id: string,
    @Body() dto: UpdateTareaAutomaticaDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.update(id, dto, new Types.ObjectId(user.estudioId));
  }

  @Delete(':id')
  @Permissions(PERMISSIONS.CONFIGURACION_WRITE)
  remove(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.remove(id, new Types.ObjectId(user.estudioId));
  }

  @Get(':id/adjuntos')
  @Permissions(PERMISSIONS.CONFIGURACION_READ)
  findAdjuntos(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.findAdjuntos(id, new Types.ObjectId(user.estudioId));
  }

  @Post(':id/adjuntos')
  @Permissions(PERMISSIONS.CONFIGURACION_WRITE)
  addAdjunto(
    @Param('id') id: string,
    @Body() dto: CreateTareaAdjuntoDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.addAdjunto(
      id,
      dto,
      new Types.ObjectId(user.estudioId),
      new Types.ObjectId(user.userId),
    );
  }

  @Delete(':id/adjuntos/:adjuntoId')
  @Permissions(PERMISSIONS.CONFIGURACION_WRITE)
  removeAdjunto(
    @Param('id') id: string,
    @Param('adjuntoId') adjuntoId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.removeAdjunto(id, adjuntoId, new Types.ObjectId(user.estudioId));
  }
}
