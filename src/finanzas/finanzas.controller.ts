import { Body, Controller, Delete, Get, Param, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Permissions } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/permissions';
import { AuthenticatedUser } from '../common/types/authenticated-user';
import { FinanzasService } from './finanzas.service';
import {
  ActualizarDeudaDto,
  AnularPagoDto,
  EditarPagoDto,
  GenerarDeudasDto,
  GuardarClasificacionDto,
  GuardarExtraDto,
  GuardarExtraMesDto,
  GuardarFacturasDto,
  GuardarHonorarioDto,
  GuardarPlanDto,
  RegistrarPagoDto,
} from './dto/finanzas.dto';

/**
 * Finanzas: métricas y honorarios. Las rutas sin `@Permissions` las puede
 * usar quien tenga Finanzas completo (`finanzas.read`) o quien solo cobra a
 * sus clientes a cargo (`finanzas.cobros`); el servicio decide qué clientes
 * ve cada uno (`FinanzasService.alcance`).
 */
@ApiTags('finanzas')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('finanzas')
export class FinanzasController {
  constructor(private readonly finanzasService: FinanzasService) {}

  @Get('metricas')
  @Permissions(PERMISSIONS.FINANZAS_READ)
  metricas(@CurrentUser() user: AuthenticatedUser) {
    return this.finanzasService.metricas(user);
  }

  @Get('facturadores')
  facturadores(@CurrentUser() user: AuthenticatedUser) {
    return this.finanzasService.facturadores(user);
  }

  @Get('honorarios')
  listar(@CurrentUser() user: AuthenticatedUser) {
    return this.finanzasService.listar(user);
  }

  /** Todos los meses de todos los clientes, para bajar la planilla en Excel o PDF. */
  @Get('honorarios/planilla')
  planilla(@CurrentUser() user: AuthenticatedUser) {
    return this.finanzasService.planilla(user);
  }

  @Get('honorarios/:clienteId')
  detalle(@Param('clienteId') clienteId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.finanzasService.detalle(clienteId, user);
  }

  @Put('honorarios/:clienteId')
  @Permissions(PERMISSIONS.FINANZAS_WRITE)
  guardar(
    @Param('clienteId') clienteId: string,
    @Body() dto: GuardarHonorarioDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.finanzasService.guardar(clienteId, dto, user);
  }

  /** En cuántas facturas se parte el honorario (quién emite cada una y con qué porcentaje). */
  @Put('honorarios/:clienteId/facturas')
  guardarFacturas(
    @Param('clienteId') clienteId: string,
    @Body() dto: GuardarFacturasDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.finanzasService.guardarFacturas(clienteId, dto, user);
  }

  /**
   * Pago del cliente sin elegir mes: cancela primero lo más viejo que deba y,
   * si sobra, queda a favor para los próximos meses (pago adelantado).
   */
  @Post('honorarios/:clienteId/pagos')
  registrarPagoCliente(
    @Param('clienteId') clienteId: string,
    @Body() dto: RegistrarPagoDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.finanzasService.registrarPagoCliente(clienteId, dto, user);
  }

  /** Anula lo que todavía no se usó de un pago adelantado. */
  /** Corrige el importe, el medio, la fecha o la nota de un pago adelantado. */
  @Patch('honorarios/:clienteId/adelantos/:adelantoId')
  @Permissions(PERMISSIONS.FINANZAS_WRITE)
  editarAdelanto(
    @Param('clienteId') clienteId: string,
    @Param('adelantoId') adelantoId: string,
    @Body() dto: EditarPagoDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.finanzasService.editarAdelanto(clienteId, adelantoId, dto, user);
  }

  @Patch('honorarios/:clienteId/adelantos/:adelantoId/anular')
  @Permissions(PERMISSIONS.FINANZAS_WRITE)
  anularAdelanto(
    @Param('clienteId') clienteId: string,
    @Param('adelantoId') adelantoId: string,
    @Body() dto: AnularPagoDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.finanzasService.anularAdelanto(clienteId, adelantoId, dto, user);
  }

  @Post('deudas/generar')
  @Permissions(PERMISSIONS.FINANZAS_WRITE)
  generarDeudas(@Body() dto: GenerarDeudasDto, @CurrentUser() user: AuthenticatedUser) {
    return this.finanzasService.generarDeudasManual(dto.periodo, dto.clienteId, user);
  }

  /** Cambia quién factura o el vencimiento de la deuda de un mes puntual. */
  @Patch('deudas/:deudaId')
  @Permissions(PERMISSIONS.FINANZAS_WRITE)
  actualizarDeuda(
    @Param('deudaId') deudaId: string,
    @Body() dto: ActualizarDeudaDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.finanzasService.actualizarDeuda(deudaId, dto, user);
  }

  /** Extra de un mes (se suma al honorario de ese mes). Lo carga quien registra el pago. */
  @Put('deudas/:deudaId/extra')
  guardarExtra(
    @Param('deudaId') deudaId: string,
    @Body() dto: GuardarExtraDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.finanzasService.guardarExtra(deudaId, dto, user);
  }

  /** Quita el extra de un mes; si el mes era solo ese extra, lo borra. */
  @Delete('deudas/:deudaId/extra')
  @Permissions(PERMISSIONS.FINANZAS_WRITE)
  eliminarExtra(@Param('deudaId') deudaId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.finanzasService.eliminarExtra(deudaId, user);
  }

  /** Extra de un mes del cliente; si ese mes todavía no tiene deuda, la crea. */
  @Put('honorarios/:clienteId/extra')
  guardarExtraDelMes(
    @Param('clienteId') clienteId: string,
    @Body() dto: GuardarExtraMesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.finanzasService.guardarExtraDelMes(clienteId, dto, user);
  }

  /** Clasificación del honorario del cliente. */
  @Put('honorarios/:clienteId/clasificacion')
  guardarClasificacion(
    @Param('clienteId') clienteId: string,
    @Body() dto: GuardarClasificacionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.finanzasService.guardarClasificacion(clienteId, dto, user);
  }

  /** Arma (o quita, sin cuotas) el plan de pago en cuotas de un mes. */
  @Put('deudas/:deudaId/plan')
  @Permissions(PERMISSIONS.FINANZAS_WRITE)
  guardarPlan(
    @Param('deudaId') deudaId: string,
    @Body() dto: GuardarPlanDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.finanzasService.guardarPlan(deudaId, dto, user);
  }

  @Post('deudas/:deudaId/pagos')
  registrarPago(
    @Param('deudaId') deudaId: string,
    @Body() dto: RegistrarPagoDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.finanzasService.registrarPago(deudaId, dto, user);
  }

  /** Corrige el importe, el medio, la fecha o la nota de un pago ya cargado. */
  @Patch('deudas/:deudaId/pagos/:pagoId')
  @Permissions(PERMISSIONS.FINANZAS_WRITE)
  editarPago(
    @Param('deudaId') deudaId: string,
    @Param('pagoId') pagoId: string,
    @Body() dto: EditarPagoDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.finanzasService.editarPago(deudaId, pagoId, dto, user);
  }

  @Patch('deudas/:deudaId/pagos/:pagoId/anular')
  @Permissions(PERMISSIONS.FINANZAS_WRITE)
  anularPago(
    @Param('deudaId') deudaId: string,
    @Param('pagoId') pagoId: string,
    @Body() dto: AnularPagoDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.finanzasService.anularPago(deudaId, pagoId, dto, user);
  }
}
