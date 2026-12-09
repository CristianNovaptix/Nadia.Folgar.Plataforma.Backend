import { Body, Controller, Get, Param, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Types } from 'mongoose';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Permissions } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/permissions';
import { AuthenticatedUser } from '../common/types/authenticated-user';
import { GuardarMesPercepcionesArbaDto } from './dto/percepciones-arba.dto';
import { PercepcionesArbaService } from './percepciones-arba.service';

/** Pestaña "Percepciones ARBA" de ARCA. Mismos permisos que el resto de ARCA. */
@ApiTags('percepciones-arba')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('percepciones-arba')
export class PercepcionesArbaController {
  constructor(private readonly percepcionesArbaService: PercepcionesArbaService) {}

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
    );
  }
}
