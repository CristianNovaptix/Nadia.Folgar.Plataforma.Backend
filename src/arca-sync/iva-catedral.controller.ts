import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Types } from 'mongoose';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Permissions } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/permissions';
import { AuthenticatedUser } from '../common/types/authenticated-user';
import {
  GuardarFormaIvaCatedralDto,
  GuardarMesIvaCatedralDto,
  TraerLibroIvaDto,
} from './dto/iva-catedral.dto';
import { IvaCatedralService } from './iva-catedral.service';
import { LibroIvaService } from './libro-iva.service';

/** Pestaña "IVA para Catedral" de ARCA. Mismos permisos que el resto de ARCA. */
@ApiTags('iva-catedral')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('iva-catedral')
export class IvaCatedralController {
  constructor(
    private readonly ivaCatedralService: IvaCatedralService,
    private readonly libroIvaService: LibroIvaService,
  ) {}

  /** Empieza a bajar el Libro IVA de ARCA. Tarda más que la espera del hosting: se consulta con el GET. */
  @Post(':clienteId/:periodo/libro-iva')
  @HttpCode(202)
  @Permissions(PERMISSIONS.NOTIFICACIONES_WRITE)
  traerLibroIva(
    @Param('clienteId') clienteId: string,
    @Param('periodo') periodo: string,
    @Body() dto: TraerLibroIvaDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.libroIvaService.empezar(
      clienteId,
      periodo,
      dto.cuit,
      new Types.ObjectId(user.estudioId),
    );
  }

  @Get(':clienteId/:periodo/libro-iva')
  @Permissions(PERMISSIONS.NOTIFICACIONES_WRITE)
  estadoLibroIva(
    @Param('clienteId') clienteId: string,
    @Param('periodo') periodo: string,
    @Query('cuit') cuit: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.libroIvaService.estado(
      clienteId,
      periodo,
      cuit,
      new Types.ObjectId(user.estudioId),
    );
  }

  @Put(':clienteId/forma')
  @Permissions(PERMISSIONS.NOTIFICACIONES_WRITE)
  guardarForma(
    @Param('clienteId') clienteId: string,
    @Body() dto: GuardarFormaIvaCatedralDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.ivaCatedralService.guardarForma(clienteId, dto, new Types.ObjectId(user.estudioId));
  }

  @Get(':clienteId/:periodo')
  @Permissions(PERMISSIONS.NOTIFICACIONES_READ)
  findMes(
    @Param('clienteId') clienteId: string,
    @Param('periodo') periodo: string,
    @Query('cuit') cuit: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.ivaCatedralService.findMes(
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
    @Body() dto: GuardarMesIvaCatedralDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.ivaCatedralService.guardarMes(
      clienteId,
      periodo,
      dto,
      new Types.ObjectId(user.estudioId),
    );
  }

  @Delete(':clienteId/:periodo')
  @HttpCode(204)
  @Permissions(PERMISSIONS.NOTIFICACIONES_WRITE)
  descartarMes(
    @Param('clienteId') clienteId: string,
    @Param('periodo') periodo: string,
    @Query('cuit') cuit: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.ivaCatedralService.descartarMes(
      clienteId,
      periodo,
      cuit,
      new Types.ObjectId(user.estudioId),
    );
  }
}
