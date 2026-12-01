import { Injectable, Logger, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { randomBytes, randomUUID, timingSafeEqual } from 'crypto';
import { SecretCipherService } from '../common/crypto/secret-cipher.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { Reunion, ReunionDocument } from '../inicio/schemas/reunion.schema';
import { User } from '../users/schemas/user.schema';
import {
  GoogleCalendarCuenta,
  GoogleCalendarCuentaDocument,
} from './schemas/google-calendar-cuenta.schema';
import { GoogleCalendarPublicacion } from './schemas/google-calendar-publicacion.schema';

const SCOPES = 'openid email https://www.googleapis.com/auth/calendar.events';
const ZONA_HORARIA = 'America/Argentina/Buenos_Aires';
/** `Reunion` no tiene hora de fin: el evento de Google dura una hora. */
const DURACION_MS = 60 * 60 * 1000;
export const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
const EVENTOS_URL = `${CALENDAR_API}/calendars/primary/events`;
/** Cuánto se le pide a Google que dure un canal de push (puede dar menos). */
const TTL_CANAL_S = 7 * 24 * 60 * 60;
/** El canal se renueva cuando le queda menos que esto. */
const MARGEN_RENOVACION_MS = 24 * 60 * 60 * 1000;
/** Google suele mandar varios avisos seguidos por un mismo cambio: se espera antes de leer. */
const DEBOUNCE_MS = 2000;
/** Con push activo, el cron de respaldo igual relee cada cuenta cada tanto por si se perdió un aviso. */
const RESPALDO_CON_PUSH_MS = 15 * 60 * 1000;

/** Evento de socket que le dice al Frontend que recargue la Agenda. */
export const EVENTO_AGENDA_ACTUALIZADA = 'agenda:actualizada';

interface AsistenteGoogle {
  email?: string;
  displayName?: string;
  self?: boolean;
  organizer?: boolean;
  responseStatus?: string;
}

interface EventoGoogle {
  id: string;
  status?: string;
  summary?: string;
  location?: string;
  htmlLink?: string;
  hangoutLink?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  organizer?: { email?: string; self?: boolean };
  attendees?: AsistenteGoogle[];
  extendedProperties?: { private?: Record<string, string>; shared?: Record<string, string> };
}

export interface EstadoGoogleCalendar {
  configurado: boolean;
  conectado: boolean;
  email?: string;
  /** Google avisa los cambios al instante (canal de push vigente). */
  push: boolean;
  requiereReconexion: boolean;
}

/** Evento del Google Calendar propio de la usuaria, tal como lo muestra su Agenda. */
export interface EventoAgendaGoogle {
  id: string;
  titulo: string;
  /** ISO con hora, o "YYYY-MM-DD" si es de todo el día. */
  inicio: string;
  fin?: string;
  todoElDia: boolean;
  ubicacion?: string;
  /** Link al evento en Google Calendar. */
  enlace?: string;
  videollamada?: string;
  /** Si es una reunión de la plataforma (la Agenda ya la muestra como tal). */
  reunionId?: string;
  esOrganizadora: boolean;
}

type SendUpdates = 'all' | 'none';

/**
 * Google Calendar de cada usuaria del estudio. Cada una conecta su propia cuenta
 * (OAuth con `access_type=offline`) y su Agenda muestra su propio calendario.
 *
 * Reuniones de la plataforma: se crean en el calendario de quien la organiza
 * (quien la creó, o el primer participante con la cuenta conectada) con el resto
 * de los participantes como invitados — Google les manda la invitación y la
 * agenda en su calendario. Al editarla, mandarla a la papelera o eliminarla en
 * la plataforma, Google avisa a los invitados.
 *
 * Google → plataforma: con `GOOGLE_CALENDAR_WEBHOOK_URL` cada cuenta tiene un
 * canal de push (`events.watch`); ante cada aviso se leen los cambios con sync
 * incremental (`syncToken`), se aplican a las reuniones y se avisa por socket
 * para que la Agenda se recargue sola. Un cron cada 2 minutos hace lo mismo
 * como respaldo (y es el único mecanismo en local, sin URL pública).
 *
 * Vencimientos, tareas y feriados los publica `GoogleCalendarAgendaService`.
 * Nunca rompe el guardado de una reunión: si Google falla, solo se loguea.
 * Usa las mismas credenciales OAuth de Google que el login social.
 */
@Injectable()
export class GoogleCalendarService implements OnModuleDestroy {
  private readonly logger = new Logger(GoogleCalendarService.name);
  private sincronizandoDesdeGoogle = false;
  private readonly accessTokens = new Map<string, { token: string; vence: number }>();
  private readonly avisosPendientes = new Map<string, NodeJS.Timeout>();
  private readonly cuentasEnCurso = new Set<string>();
  private readonly cuentasARepetir = new Set<string>();

  constructor(
    @InjectModel(GoogleCalendarCuenta.name)
    private readonly cuentaModel: Model<GoogleCalendarCuenta>,
    @InjectModel(Reunion.name) private readonly reunionModel: Model<Reunion>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(GoogleCalendarPublicacion.name)
    private readonly publicacionModel: Model<GoogleCalendarPublicacion>,
    private readonly configService: ConfigService,
    private readonly jwtService: JwtService,
    private readonly cipher: SecretCipherService,
    private readonly realtime: RealtimeGateway,
  ) {}

  onModuleDestroy(): void {
    for (const t of this.avisosPendientes.values()) clearTimeout(t);
    this.avisosPendientes.clear();
  }

  private get oauth() {
    const clientId = this.configService.get<string>('GOOGLE_OAUTH_CLIENT_ID');
    const clientSecret = this.configService.get<string>('GOOGLE_OAUTH_CLIENT_SECRET');
    const callbackUrl =
      this.configService.get<string>('GOOGLE_CALENDAR_CALLBACK_URL') ||
      `http://localhost:${this.configService.get<number>('PORT', 3000)}/${this.configService.get<string>('API_PREFIX', 'api/v1')}/google-calendar/callback`;
    return clientId && clientSecret ? { clientId, clientSecret, callbackUrl } : null;
  }

  get configurado(): boolean {
    return Boolean(this.oauth);
  }

  private get webhookUrl(): string | undefined {
    return this.configService.get<string>('GOOGLE_CALENDAR_WEBHOOK_URL') || undefined;
  }

  private get frontendUrl(): string {
    return this.configService
      .get<string>('FRONTEND_URL', 'http://localhost:5173')
      .replace(/\/$/, '');
  }

  async estado(userId: string): Promise<EstadoGoogleCalendar> {
    const cuenta = await this.cuentaModel.findOne({ userId: new Types.ObjectId(userId) }).exec();
    return {
      configurado: Boolean(this.oauth),
      conectado: Boolean(cuenta),
      email: cuenta?.email,
      push: Boolean(cuenta?.canalExpira && cuenta.canalExpira.getTime() > Date.now()),
      requiereReconexion: Boolean(cuenta?.requiereReconexion),
    };
  }

  urlConexion(userId: string, estudioId: string): string {
    const oauth = this.oauth;
    if (!oauth) {
      throw new ServiceUnavailableException(
        'La conexión con Google no está configurada en el Backend',
      );
    }
    const state = this.jwtService.sign(
      { sub: userId, estudioId, tipo: 'google-calendar' },
      { secret: this.configService.get<string>('JWT_SECRET'), expiresIn: '10m' },
    );
    const params = new URLSearchParams({
      client_id: oauth.clientId,
      redirect_uri: oauth.callbackUrl,
      response_type: 'code',
      scope: SCOPES,
      access_type: 'offline',
      prompt: 'consent select_account',
      include_granted_scopes: 'true',
      state,
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  /** Callback de Google: guarda la cuenta y devuelve a dónde redirigir en el Frontend. */
  async completarConexion(
    code?: string,
    state?: string,
    error?: string,
  ): Promise<{ url: string; userId?: string }> {
    const volver = (resultado: string, mensaje?: string) => {
      const params = new URLSearchParams({ googleCalendar: resultado });
      if (mensaje) params.set('mensaje', mensaje);
      return `${this.frontendUrl}/?${params.toString()}`;
    };
    if (error || !code || !state)
      return { url: volver('error', 'No se completó la conexión con Google') };

    let payload: { sub: string; estudioId: string; tipo: string };
    try {
      payload = this.jwtService.verify(state, {
        secret: this.configService.get<string>('JWT_SECRET'),
      });
      if (payload.tipo !== 'google-calendar') throw new Error('state inválido');
    } catch {
      return { url: volver('error', 'El pedido de conexión venció, probá de nuevo') };
    }

    try {
      const oauth = this.oauth!;
      const token = await this.postToken({
        code,
        client_id: oauth.clientId,
        client_secret: oauth.clientSecret,
        redirect_uri: oauth.callbackUrl,
        grant_type: 'authorization_code',
      });
      if (!token.refresh_token) throw new Error('Google no devolvió un refresh token');

      const perfil = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${token.access_token}` },
      });
      const { email } = (await perfil.json()) as { email?: string };

      const userId = new Types.ObjectId(payload.sub);
      const anterior = await this.cuentaModel.findOne({ userId }).exec();
      if (anterior?.canalId && anterior.canalResourceId) {
        await this.detenerCanal(token.access_token, anterior.canalId, anterior.canalResourceId);
      }
      const refreshTokenCifrado = this.cipher.encrypt(token.refresh_token);
      this.accessTokens.set(refreshTokenCifrado, {
        token: token.access_token,
        vence: Date.now() + ((token.expires_in ?? 3600) - 60) * 1000,
      });
      const cuenta = await this.cuentaModel
        .findOneAndUpdate(
          { userId },
          {
            $set: {
              userId,
              email: email ?? 'Cuenta de Google',
              refreshTokenCifrado,
              requiereReconexion: false,
            },
            $unset: { syncToken: 1, canalId: 1, canalResourceId: 1, canalToken: 1, canalExpira: 1 },
          },
          { upsert: true, new: true },
        )
        .exec();
      // Punto de partida de los cambios (la primera lectura no aplica nada) y canal de push.
      await this.sincronizarCuentaDesdeGoogle(cuenta);
      await this.asegurarCanal(cuenta);
      await this.sincronizarProximas(payload.sub, payload.estudioId);
      return { url: volver('conectado'), userId: payload.sub };
    } catch (err) {
      this.logger.warn(`No se pudo conectar Google Calendar: ${(err as Error).message}`);
      return { url: volver('error', 'No se pudo conectar la cuenta de Google') };
    }
  }

  /**
   * Desconecta la cuenta: corta el push, saca de su Google Calendar las reuniones
   * que organizaba (Google avisa a los invitados) y las pasa a otro participante
   * con la cuenta conectada, si hay.
   */
  async desconectar(userId: string): Promise<void> {
    const uid = new Types.ObjectId(userId);
    const cuenta = await this.cuentaModel.findOne({ userId: uid }).exec();
    if (!cuenta) return;
    const accessToken = await this.obtenerAccessToken(cuenta.refreshTokenCifrado);
    if (accessToken && cuenta.canalId && cuenta.canalResourceId) {
      await this.detenerCanal(accessToken, cuenta.canalId, cuenta.canalResourceId);
    }
    const reuniones = await this.reunionModel.find({ 'googleEventos.userId': uid }).exec();
    for (const reunion of reuniones) {
      for (const evento of reunion.googleEventos.filter((e) => e.userId.equals(uid))) {
        await this.borrarEvento(
          cuenta.refreshTokenCifrado,
          evento.eventId,
          evento.organizador ? 'all' : 'none',
        );
      }
      reunion.googleEventos = reunion.googleEventos.filter((e) => !e.userId.equals(uid));
      await reunion.save();
    }
    const refreshToken = this.descifrar(cuenta.refreshTokenCifrado);
    if (refreshToken) {
      await fetch(
        `https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(refreshToken)}`,
        {
          method: 'POST',
        },
      ).catch(() => undefined);
    }
    this.accessTokens.delete(cuenta.refreshTokenCifrado);
    await cuenta.deleteOne();
    for (const reunion of reuniones) {
      if (!reunion.enPapelera && new Date(reunion.fecha).getTime() >= Date.now()) {
        await this.sincronizarReunion(reunion._id);
      }
    }
  }

  /**
   * Deja la reunión en Google igual que en la plataforma: un solo evento en el
   * calendario de quien la organiza, con el resto de los participantes como
   * invitados. Si está en la papelera o nadie tiene la cuenta conectada, la
   * borra. Las copias sueltas del esquema anterior (un evento por participante)
   * se borran sin avisar a nadie.
   */
  async sincronizarReunion(reunionId: Types.ObjectId | string): Promise<void> {
    try {
      const reunion = await this.reunionModel
        .findById(reunionId)
        .populate('clienteId', 'nombre')
        .exec();
      if (!reunion) return;

      const participantes = reunion.enPapelera
        ? []
        : [
            ...new Set(
              [reunion.creadoPor, ...(reunion.miembros ?? [])].filter(Boolean).map(String),
            ),
          ];
      const involucrados = new Set([
        ...participantes,
        ...reunion.googleEventos.map((e) => e.userId.toString()),
      ]);
      if (involucrados.size === 0) return;

      const cuentas = await this.cuentaModel
        .find({ userId: { $in: [...involucrados].map((id) => new Types.ObjectId(id)) } })
        .exec();
      const cuentaDe = new Map(
        cuentas.filter((c) => !c.requiereReconexion).map((c) => [c.userId.toString(), c]),
      );
      // Organiza quien la creó; si no tiene la cuenta conectada, el primer participante que sí.
      const organizadorId = participantes.find((id) => cuentaDe.has(id));
      const actual = reunion.googleEventos.find(
        (e) => e.organizador && e.userId.toString() === organizadorId,
      );

      for (const evento of reunion.googleEventos) {
        if (evento === actual) continue;
        const cuenta = cuentaDe.get(evento.userId.toString());
        if (cuenta) {
          await this.borrarEvento(
            cuenta.refreshTokenCifrado,
            evento.eventId,
            evento.organizador ? 'all' : 'none',
          );
        }
      }

      let googleEventos: Array<{ userId: Types.ObjectId; eventId: string; organizador?: boolean }> =
        [];
      if (organizadorId) {
        const invitados = await this.invitados(
          participantes.filter((id) => id !== organizadorId),
          cuentaDe,
        );
        const eventId = await this.guardarEvento(
          cuentaDe.get(organizadorId)!.refreshTokenCifrado,
          reunion,
          invitados,
          actual?.eventId,
        );
        if (eventId) {
          googleEventos = [
            { userId: new Types.ObjectId(organizadorId), eventId, organizador: true },
          ];
        } else if (actual) {
          googleEventos = [actual];
        }
      }
      await this.reunionModel.updateOne({ _id: reunion._id }, { $set: { googleEventos } }).exec();
    } catch (err) {
      this.logger.warn(
        `No se pudo sincronizar la reunión ${String(reunionId)}: ${(err as Error).message}`,
      );
    }
  }

  /** Antes de eliminar una reunión para siempre: la saca de Google (y Google avisa a los invitados). */
  async quitarReunion(reunion: ReunionDocument): Promise<void> {
    try {
      if (!reunion.googleEventos?.length) return;
      const cuentas = await this.cuentaModel
        .find({ userId: { $in: reunion.googleEventos.map((e) => e.userId) } })
        .exec();
      for (const evento of reunion.googleEventos) {
        const cuenta = cuentas.find((c) => c.userId.equals(evento.userId));
        if (cuenta) {
          await this.borrarEvento(
            cuenta.refreshTokenCifrado,
            evento.eventId,
            evento.organizador ? 'all' : 'none',
          );
        }
      }
    } catch (err) {
      this.logger.warn(
        `No se pudo quitar la reunión de Google Calendar: ${(err as Error).message}`,
      );
    }
  }

  /** Eventos del Google Calendar propio de la usuaria entre dos fechas (para su Agenda). */
  async listarEventos(userId: string, desde: Date, hasta: Date): Promise<EventoAgendaGoogle[]> {
    const cuenta = await this.cuentaModel.findOne({ userId: new Types.ObjectId(userId) }).exec();
    if (!cuenta || cuenta.requiereReconexion) return [];
    const accessToken = await this.obtenerAccessToken(cuenta.refreshTokenCifrado);
    if (!accessToken) return [];

    const items: EventoGoogle[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({
        timeMin: desde.toISOString(),
        timeMax: hasta.toISOString(),
        singleEvents: 'true',
        orderBy: 'startTime',
        maxResults: '2500',
      });
      if (pageToken) params.set('pageToken', pageToken);
      const res = await fetch(`${EVENTOS_URL}?${params.toString()}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) {
        this.logger.warn(`Google Calendar respondió ${res.status} al listar eventos`);
        return [];
      }
      const data = (await res.json()) as { items?: EventoGoogle[]; nextPageToken?: string };
      items.push(...(data.items ?? []));
      pageToken = data.nextPageToken;
    } while (pageToken);

    return (
      items
        .filter((e) => e.status !== 'cancelled')
        // Vencimientos, tareas y feriados publicados por la plataforma: la Agenda ya los muestra.
        .filter((e) => !e.extendedProperties?.private?.folgarTipo)
        .filter((e) => !e.attendees?.some((a) => a.self && a.responseStatus === 'declined'))
        .map((e) => ({
          id: e.id,
          titulo: e.summary?.trim() || '(Sin título)',
          inicio: e.start?.dateTime ?? e.start?.date ?? '',
          fin: e.end?.dateTime ?? e.end?.date,
          todoElDia: !e.start?.dateTime,
          ubicacion: e.location || undefined,
          enlace: e.htmlLink,
          videollamada: e.hangoutLink,
          reunionId: e.extendedProperties?.shared?.folgarReunionId,
          esOrganizadora: Boolean(e.organizer?.self),
        }))
        .filter((e) => e.inicio)
    );
  }

  // ---------------------------------------------------------------------------
  // Push: canal de Google por cuenta + webhook
  // ---------------------------------------------------------------------------

  /** Crea o renueva el canal de push de la cuenta si no tiene uno vigente. */
  async asegurarCanal(cuenta: GoogleCalendarCuentaDocument): Promise<void> {
    const url = this.webhookUrl;
    if (!url || !this.oauth || cuenta.requiereReconexion) return;
    if (
      cuenta.canalId &&
      cuenta.canalExpira &&
      cuenta.canalExpira.getTime() - Date.now() > MARGEN_RENOVACION_MS
    ) {
      return;
    }
    const accessToken = await this.obtenerAccessToken(cuenta.refreshTokenCifrado);
    if (!accessToken) return;
    try {
      const id = randomUUID();
      const token = randomBytes(24).toString('hex');
      const res = await fetch(`${EVENTOS_URL}/watch`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id,
          type: 'web_hook',
          address: url,
          token,
          params: { ttl: String(TTL_CANAL_S) },
        }),
      });
      if (!res.ok) {
        this.logger.warn(`Google Calendar respondió ${res.status} al crear el canal de push`);
        return;
      }
      const data = (await res.json()) as { resourceId: string; expiration?: string };
      const expira = new Date(Number(data.expiration) || Date.now() + TTL_CANAL_S * 1000);
      const anterior =
        cuenta.canalId && cuenta.canalResourceId
          ? { id: cuenta.canalId, resourceId: cuenta.canalResourceId }
          : null;
      await this.cuentaModel
        .updateOne(
          { _id: cuenta._id },
          {
            $set: {
              canalId: id,
              canalResourceId: data.resourceId,
              canalToken: token,
              canalExpira: expira,
            },
          },
        )
        .exec();
      cuenta.canalId = id;
      cuenta.canalResourceId = data.resourceId;
      cuenta.canalToken = token;
      cuenta.canalExpira = expira;
      if (anterior) await this.detenerCanal(accessToken, anterior.id, anterior.resourceId);
    } catch (err) {
      this.logger.warn(`No se pudo crear el canal de push: ${(err as Error).message}`);
    }
  }

  private async detenerCanal(accessToken: string, id: string, resourceId: string): Promise<void> {
    await fetch(`${CALENDAR_API}/channels/stop`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, resourceId }),
    }).catch(() => undefined);
  }

  /** Renueva los canales que están por vencer y crea los que faltan. */
  @Cron(CronExpression.EVERY_HOUR)
  async renovarCanales(): Promise<void> {
    if (!this.webhookUrl || !this.oauth) return;
    const limite = new Date(Date.now() + MARGEN_RENOVACION_MS);
    const cuentas = await this.cuentaModel
      .find({
        requiereReconexion: { $ne: true },
        $or: [{ canalExpira: { $exists: false } }, { canalExpira: { $lt: limite } }],
      })
      .exec();
    for (const cuenta of cuentas) await this.asegurarCanal(cuenta);
  }

  /**
   * Aviso de Google (`POST /google-calendar/notificaciones`): solo trae
   * cabeceras, sin el cambio. Se valida el canal y se leen los cambios de esa
   * cuenta un instante después (Google suele mandar varios avisos seguidos).
   */
  async recibirAviso(aviso: {
    canalId?: string;
    token?: string;
    resourceId?: string;
    estado?: string;
  }): Promise<void> {
    if (!aviso.canalId) return;
    const cuenta = await this.cuentaModel.findOne({ canalId: aviso.canalId }).exec();
    if (
      !cuenta ||
      !tokenIgual(cuenta.canalToken, aviso.token) ||
      (aviso.resourceId && cuenta.canalResourceId !== aviso.resourceId)
    ) {
      this.logger.warn('Aviso de Google Calendar descartado: canal desconocido o token inválido');
      return;
    }
    // "sync" es el primer aviso de un canal recién creado: no hay cambios todavía.
    if (aviso.estado === 'sync') return;
    this.programarSincronizacion(cuenta._id.toString());
  }

  private programarSincronizacion(cuentaId: string): void {
    const previa = this.avisosPendientes.get(cuentaId);
    if (previa) clearTimeout(previa);
    this.avisosPendientes.set(
      cuentaId,
      setTimeout(() => {
        this.avisosPendientes.delete(cuentaId);
        void this.cuentaModel
          .findById(cuentaId)
          .exec()
          .then((cuenta) => (cuenta ? this.sincronizarCuentaDesdeGoogle(cuenta) : undefined))
          .catch((err: Error) =>
            this.logger.warn(`No se pudo procesar el aviso de Google: ${err.message}`),
          );
      }, DEBOUNCE_MS),
    );
  }

  // ---------------------------------------------------------------------------
  // Google → plataforma
  // ---------------------------------------------------------------------------

  /** Respaldo del push (y único mecanismo sin URL pública): lee los cambios de cada cuenta. */
  @Cron('*/2 * * * *')
  async sincronizarDesdeGoogle(): Promise<void> {
    if (!this.oauth || this.sincronizandoDesdeGoogle) return;
    this.sincronizandoDesdeGoogle = true;
    try {
      const ahora = Date.now();
      const cuentas = await this.cuentaModel.find({ requiereReconexion: { $ne: true } }).exec();
      for (const cuenta of cuentas) {
        const conPush = Boolean(cuenta.canalExpira && cuenta.canalExpira.getTime() > ahora);
        const reciente =
          cuenta.ultimaSincronizacion &&
          ahora - cuenta.ultimaSincronizacion.getTime() < RESPALDO_CON_PUSH_MS;
        if (conPush && reciente) continue;
        await this.sincronizarCuentaDesdeGoogle(cuenta);
      }
    } finally {
      this.sincronizandoDesdeGoogle = false;
    }
  }

  /** Lee los cambios del calendario de una cuenta y los aplica. Una sola lectura a la vez por cuenta. */
  async sincronizarCuentaDesdeGoogle(cuenta: GoogleCalendarCuentaDocument): Promise<void> {
    const id = cuenta._id.toString();
    if (this.cuentasEnCurso.has(id)) {
      this.cuentasARepetir.add(id);
      return;
    }
    this.cuentasEnCurso.add(id);
    try {
      await this.leerCambios(cuenta);
    } finally {
      this.cuentasEnCurso.delete(id);
    }
    if (this.cuentasARepetir.delete(id)) {
      const actualizada = await this.cuentaModel.findById(id).exec();
      if (actualizada) await this.sincronizarCuentaDesdeGoogle(actualizada);
    }
  }

  private async leerCambios(cuenta: GoogleCalendarCuentaDocument): Promise<void> {
    try {
      const accessToken = await this.obtenerAccessToken(cuenta.refreshTokenCifrado);
      if (!accessToken) return;

      const eventos: EventoGoogle[] = [];
      let pageToken: string | undefined;
      let nextSyncToken: string | undefined;
      do {
        const params = new URLSearchParams({ showDeleted: 'true', maxResults: '2500' });
        if (cuenta.syncToken) params.set('syncToken', cuenta.syncToken);
        if (pageToken) params.set('pageToken', pageToken);
        const res = await fetch(`${EVENTOS_URL}?${params.toString()}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (res.status === 410) {
          // Google invalidó el token: se rehace la sincronización completa en la próxima vuelta.
          await this.cuentaModel
            .updateOne({ _id: cuenta._id }, { $unset: { syncToken: 1 } })
            .exec();
          return;
        }
        if (!res.ok) {
          this.logger.warn(`Google Calendar respondió ${res.status} al leer cambios`);
          return;
        }
        const data = (await res.json()) as {
          items?: EventoGoogle[];
          nextPageToken?: string;
          nextSyncToken?: string;
        };
        eventos.push(...(data.items ?? []));
        pageToken = data.nextPageToken;
        nextSyncToken = data.nextSyncToken;
      } while (pageToken);

      // La primera lectura solo toma el punto de partida: no hay cambios previos que aplicar.
      const estudiosConReunionesCambiadas = new Set<string>();
      if (cuenta.syncToken) {
        for (const evento of eventos) {
          if (evento.extendedProperties?.private?.folgarTipo) {
            // Vencimiento/tarea/feriado publicado: si lo borró desde Google, no se vuelve a crear.
            if (evento.status === 'cancelled') {
              await this.publicacionModel
                .updateOne(
                  { userId: cuenta.userId, eventId: evento.id },
                  { $set: { descartado: true } },
                )
                .exec();
            }
            continue;
          }
          const reunion = await this.aplicarCambioDeGoogle(cuenta.userId, evento);
          if (reunion) estudiosConReunionesCambiadas.add(reunion.estudioId.toString());
        }
      }
      await this.cuentaModel
        .updateOne(
          { _id: cuenta._id },
          {
            $set: {
              ultimaSincronizacion: new Date(),
              ...(nextSyncToken ? { syncToken: nextSyncToken } : {}),
            },
          },
        )
        .exec();

      if (cuenta.syncToken && eventos.length > 0) {
        this.realtime.emitToUsuario(cuenta.userId.toString(), EVENTO_AGENDA_ACTUALIZADA, {
          origen: 'google',
        });
      }
      for (const estudioId of estudiosConReunionesCambiadas) {
        this.realtime.emitToEstudio(estudioId, EVENTO_AGENDA_ACTUALIZADA, {
          origen: 'google',
          reuniones: true,
        });
      }
    } catch (err) {
      this.logger.warn(
        `No se pudieron leer los cambios de Google Calendar: ${(err as Error).message}`,
      );
    }
  }

  /** Aplica a la reunión un cambio hecho en Google. Devuelve la reunión si cambió algo. */
  private async aplicarCambioDeGoogle(
    userId: Types.ObjectId,
    evento: EventoGoogle,
  ): Promise<ReunionDocument | null> {
    const reunion = await this.reunionModel
      .findOne({ googleEventos: { $elemMatch: { userId, eventId: evento.id } } })
      .exec();
    if (!reunion || reunion.enPapelera) return null;
    const entrada = reunion.googleEventos.find(
      (e) => e.userId.equals(userId) && e.eventId === evento.id,
    );
    const esOrganizador = Boolean(entrada?.organizador);

    if (evento.status === 'cancelled') {
      if (esOrganizador || reunion.creadoPor?.equals(userId)) {
        // Lo borró quien la organiza: va a la papelera (se puede restaurar desde la plataforma).
        reunion.enPapelera = true;
      } else {
        // Copia suelta del esquema anterior: lo borró un invitado, deja de participar.
        reunion.miembros = reunion.miembros.filter((m) => !m.equals(userId));
      }
      reunion.googleEventos = reunion.googleEventos.filter(
        (e) => !(e.userId.equals(userId) && e.eventId === evento.id),
      );
      await reunion.save();
      await this.sincronizarReunion(reunion._id);
      return reunion;
    }

    let cambio = false;
    const titulo = evento.summary?.trim();
    if (titulo && titulo !== reunion.titulo) {
      reunion.titulo = titulo;
      cambio = true;
    }
    // Los eventos de todo el día no tienen hora: se deja la de la reunión.
    const fecha = evento.start?.dateTime ? new Date(evento.start.dateTime) : undefined;
    if (
      fecha &&
      !Number.isNaN(fecha.getTime()) &&
      fecha.getTime() !== new Date(reunion.fecha).getTime()
    ) {
      reunion.fecha = fecha;
      cambio = true;
    }
    const enlace = evento.location?.trim() || undefined;
    if (enlace !== (reunion.enlace || undefined)) {
      reunion.enlace = enlace;
      cambio = true;
    }
    // Invitadas que rechazaron la invitación desde Google: dejan de participar.
    if (esOrganizador && evento.attendees?.length) {
      const rechazos = new Set(
        evento.attendees
          .filter((a) => a.responseStatus === 'declined' && a.email && !a.organizer)
          .map((a) => a.email!.toLowerCase()),
      );
      if (rechazos.size) {
        const quienes = await this.usuariosPorEmail(reunion.miembros, rechazos);
        if (quienes.length) {
          reunion.miembros = reunion.miembros.filter((m) => !quienes.some((q) => q.equals(m)));
          cambio = true;
        }
      }
    }
    if (!cambio) return null;
    await reunion.save();
    // Si el cambio vino del evento del organizador, Google ya avisó a los invitados. Si vino
    // de una copia del esquema anterior, se pasa la reunión al esquema de invitaciones.
    if (!esOrganizador) await this.sincronizarReunion(reunion._id);
    return reunion;
  }

  /** Al conectar la cuenta: sube las reuniones futuras en las que participa. */
  private async sincronizarProximas(userId: string, estudioId: string): Promise<void> {
    const uid = new Types.ObjectId(userId);
    const reuniones = await this.reunionModel
      .find({
        estudioId: new Types.ObjectId(estudioId),
        fecha: { $gte: new Date() },
        enPapelera: { $ne: true },
        $or: [{ creadoPor: uid }, { miembros: uid }],
      })
      .select('_id')
      .exec();
    for (const r of reuniones) await this.sincronizarReunion(r._id);
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  /** Email al que se invita a cada participante: el de su Google conectado, o el de su usuario. */
  private async invitados(
    userIds: string[],
    cuentaDe: Map<string, GoogleCalendarCuentaDocument>,
  ): Promise<Array<{ email: string; displayName?: string }>> {
    if (!userIds.length) return [];
    const usuarios = await this.userModel
      .find({ _id: { $in: userIds.map((id) => new Types.ObjectId(id)) } })
      .select('nombre email')
      .lean()
      .exec();
    const lista: Array<{ email: string; displayName?: string }> = [];
    for (const id of userIds) {
      const usuario = usuarios.find((u) => String(u._id) === id);
      const conectado = cuentaDe.get(id)?.email;
      const email = conectado && conectado.includes('@') ? conectado : usuario?.email;
      if (email) lista.push({ email: email.toLowerCase(), displayName: usuario?.nombre });
    }
    return lista;
  }

  private async usuariosPorEmail(
    entre: Types.ObjectId[],
    emails: Set<string>,
  ): Promise<Types.ObjectId[]> {
    if (!entre.length) return [];
    const lista = [...emails];
    const [usuarios, cuentas] = await Promise.all([
      this.userModel
        .find({
          _id: { $in: entre },
          $or: [{ email: { $in: lista } }, { emailInstitucional: { $in: lista } }],
        })
        .select('_id')
        .lean()
        .exec(),
      this.cuentaModel
        .find({ userId: { $in: entre }, email: { $in: lista } })
        .select('userId')
        .lean()
        .exec(),
    ]);
    const ids = new Set([
      ...usuarios.map((u) => String(u._id)),
      ...cuentas.map((c) => String(c.userId)),
    ]);
    return [...ids].map((id) => new Types.ObjectId(id));
  }

  private async guardarEvento(
    refreshTokenCifrado: string,
    reunion: ReunionDocument,
    invitados: Array<{ email: string; displayName?: string }>,
    eventId?: string,
  ): Promise<string | undefined> {
    const accessToken = await this.obtenerAccessToken(refreshTokenCifrado);
    if (!accessToken) return undefined;
    const headers = { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' };

    // Respuestas ya dadas por los invitados: se conservan al actualizar la lista.
    let existente: EventoGoogle | undefined;
    if (eventId) {
      const res = await fetch(`${EVENTOS_URL}/${encodeURIComponent(eventId)}`, { headers });
      if (res.ok) existente = (await res.json()) as EventoGoogle;
      else if (res.status !== 404 && res.status !== 410) {
        // Error transitorio de Google: no se crea otro evento (quedaría duplicado), se reintenta la próxima vez.
        this.logger.warn(`Google Calendar respondió ${res.status} al leer un evento`);
        return eventId;
      }
      if (existente?.status === 'cancelled') existente = undefined;
    }
    const respuestas = new Map(
      (existente?.attendees ?? []).map((a) => [a.email?.toLowerCase(), a.responseStatus]),
    );

    const inicio = new Date(reunion.fecha);
    const cliente =
      reunion.clienteId && typeof reunion.clienteId === 'object' && 'nombre' in reunion.clienteId
        ? String((reunion.clienteId as unknown as { nombre: string }).nombre)
        : undefined;
    const descripcion = [
      cliente ? `Cliente: ${cliente}` : null,
      reunion.enlace ? `Link: ${reunion.enlace}` : null,
      'Agendada desde la plataforma del Estudio Nadia Folgar.',
    ]
      .filter(Boolean)
      .join('\n');
    const cuerpo = JSON.stringify({
      summary: reunion.titulo,
      description: descripcion,
      location: reunion.enlace || undefined,
      start: { dateTime: inicio.toISOString(), timeZone: ZONA_HORARIA },
      end: {
        dateTime: new Date(inicio.getTime() + DURACION_MS).toISOString(),
        timeZone: ZONA_HORARIA,
      },
      attendees: invitados.map((i) => ({
        email: i.email,
        displayName: i.displayName,
        responseStatus: respuestas.get(i.email) ?? 'needsAction',
      })),
      extendedProperties: { shared: { folgarReunionId: reunion._id.toString() } },
    });

    if (existente) {
      const res = await fetch(
        `${EVENTOS_URL}/${encodeURIComponent(existente.id)}?sendUpdates=all`,
        {
          method: 'PATCH',
          headers,
          body: cuerpo,
        },
      );
      if (res.ok) return existente.id;
      this.logger.warn(`Google Calendar respondió ${res.status} al actualizar un evento`);
      return existente.id;
    }
    // No existe (o lo borraron a mano en Google): se crea y Google manda las invitaciones.
    const res = await fetch(`${EVENTOS_URL}?sendUpdates=all`, {
      method: 'POST',
      headers,
      body: cuerpo,
    });
    if (!res.ok) {
      this.logger.warn(`Google Calendar respondió ${res.status} al crear un evento`);
      return undefined;
    }
    const creado = (await res.json()) as { id: string };
    return creado.id;
  }

  private async borrarEvento(
    refreshTokenCifrado: string,
    eventId: string,
    sendUpdates: SendUpdates = 'none',
  ): Promise<void> {
    const accessToken = await this.obtenerAccessToken(refreshTokenCifrado);
    if (!accessToken) return;
    await fetch(`${EVENTOS_URL}/${encodeURIComponent(eventId)}?sendUpdates=${sendUpdates}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
    }).catch(() => undefined);
  }

  /**
   * Access token vigente para la cuenta (cacheado hasta un minuto antes de que
   * venza). Si Google rechaza el refresh token, la cuenta queda marcada para
   * reconectar y no se la vuelve a intentar.
   */
  async obtenerAccessToken(refreshTokenCifrado: string): Promise<string | undefined> {
    const cacheado = this.accessTokens.get(refreshTokenCifrado);
    if (cacheado && cacheado.vence > Date.now()) return cacheado.token;
    const oauth = this.oauth;
    const refreshToken = this.descifrar(refreshTokenCifrado);
    if (!oauth || !refreshToken) return undefined;
    try {
      const token = await this.postToken({
        refresh_token: refreshToken,
        client_id: oauth.clientId,
        client_secret: oauth.clientSecret,
        grant_type: 'refresh_token',
      });
      this.accessTokens.set(refreshTokenCifrado, {
        token: token.access_token,
        vence: Date.now() + ((token.expires_in ?? 3600) - 60) * 1000,
      });
      return token.access_token;
    } catch (err) {
      const mensaje = (err as Error).message;
      if (mensaje === 'invalid_grant') {
        await this.cuentaModel
          .updateOne({ refreshTokenCifrado }, { $set: { requiereReconexion: true } })
          .exec()
          .catch(() => undefined);
      }
      this.logger.warn(`No se pudo renovar el acceso a Google Calendar: ${mensaje}`);
      return undefined;
    }
  }

  private descifrar(valor: string): string | undefined {
    try {
      return this.cipher.decrypt(valor);
    } catch {
      return undefined;
    }
  }

  private async postToken(
    body: Record<string, string>,
  ): Promise<{ access_token: string; refresh_token?: string; expires_in?: number }> {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body),
    });
    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
    };
    if (!res.ok || !data.access_token)
      throw new Error(data.error ?? `Google respondió ${res.status}`);
    return {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_in: data.expires_in,
    };
  }
}

function tokenIgual(esperado?: string, recibido?: string): boolean {
  if (!esperado || !recibido) return false;
  const a = Buffer.from(esperado);
  const b = Buffer.from(recibido);
  return a.length === b.length && timingSafeEqual(a, b);
}
