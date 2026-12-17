import {
  BadRequestException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Post,
  Query,
  Redirect,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuthenticatedUser } from '../common/types/authenticated-user';
import { GoogleCalendarAgendaService } from './google-calendar-agenda.service';
import { GoogleCalendarService } from './google-calendar.service';

/** Rango máximo que se puede pedir de una vez (la Agenda pide un mes con algo de margen). */
const MAX_RANGO_MS = 100 * 24 * 60 * 60 * 1000;

/** "Sincronizar cuenta" de la Agenda del estudio: cada usuario conecta su propio Google Calendar. */
@ApiTags('google-calendar')
@Controller('google-calendar')
export class GoogleCalendarController {
  constructor(
    private readonly googleCalendar: GoogleCalendarService,
    private readonly agenda: GoogleCalendarAgendaService,
  ) {}

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get('estado')
  estado(@CurrentUser() user: AuthenticatedUser) {
    // El Google Calendar es personal: mirando como otra persona no se muestra.
    if (user.viendoComo) {
      return { configurado: false, conectado: false, push: false, requiereReconexion: false };
    }
    return this.googleCalendar.estado(user.userId);
  }

  /** Devuelve la URL de Google a la que el Frontend redirige (no redirige acá: hace falta el token). */
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get('conectar')
  conectar(@CurrentUser() user: AuthenticatedUser) {
    if (user.viendoComo) {
      throw new ForbiddenException('Estás viendo como otra persona: es solo para mirar');
    }
    return { url: this.googleCalendar.urlConexion(user.userId, user.estudioId) };
  }

  /** Vuelta de Google: público, el usuario sale del `state` firmado. */
  @Get('callback')
  @Redirect('', 302)
  async callback(
    @Query('code') code?: string,
    @Query('state') state?: string,
    @Query('error') error?: string,
  ) {
    const { url, userId } = await this.googleCalendar.completarConexion(code, state, error);
    // Vencimientos, tareas y feriados: en segundo plano, pueden ser cientos de eventos.
    if (userId) void this.agenda.publicarParaUsuario(userId);
    return { url };
  }

  /** Eventos del Google Calendar propio de la usuaria (`desde`/`hasta` en ISO). */
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get('eventos')
  eventos(
    @CurrentUser() user: AuthenticatedUser,
    @Query('desde') desde?: string,
    @Query('hasta') hasta?: string,
  ) {
    if (user.viendoComo) return [];
    const inicio = new Date(desde ?? '');
    const fin = new Date(hasta ?? '');
    if (Number.isNaN(inicio.getTime()) || Number.isNaN(fin.getTime()) || fin <= inicio) {
      throw new BadRequestException(
        'desde y hasta tienen que ser fechas ISO válidas, con desde < hasta',
      );
    }
    if (fin.getTime() - inicio.getTime() > MAX_RANGO_MS) {
      throw new BadRequestException('El rango pedido es demasiado largo');
    }
    return this.googleCalendar.listarEventos(user.userId, inicio, fin);
  }

  /**
   * Webhook de push de Google Calendar: Google avisa acá cada cambio en el
   * calendario de una cuenta conectada. Público (lo llama Google); el canal y
   * su token se validan en el servicio. Siempre 200, para que Google no reintente.
   */
  @ApiExcludeEndpoint()
  @SkipThrottle()
  @Post('notificaciones')
  @HttpCode(200)
  async notificaciones(
    @Headers('x-goog-channel-id') canalId?: string,
    @Headers('x-goog-channel-token') token?: string,
    @Headers('x-goog-resource-id') resourceId?: string,
    @Headers('x-goog-resource-state') estado?: string,
  ) {
    await this.googleCalendar.recibirAviso({ canalId, token, resourceId, estado });
    return { ok: true };
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Delete()
  async desconectar(@CurrentUser() user: AuthenticatedUser) {
    await this.agenda.quitarPublicaciones(user.userId);
    await this.googleCalendar.desconectar(user.userId);
    return { ok: true };
  }
}
