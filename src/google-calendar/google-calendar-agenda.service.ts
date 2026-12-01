import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { createHash } from 'crypto';
import { Cliente } from '../clientes/schemas/cliente.schema';
import { Feriado } from '../inicio/schemas/feriado.schema';
import { EstadoTarea, TareaPresentacion } from '../iva-tareas/schemas/tarea-presentacion.schema';
import { Vencimiento } from '../notificaciones/schemas/vencimiento.schema';
import { User } from '../users/schemas/user.schema';
import { feriadosArgentina } from './feriados-argentina';
import { CALENDAR_API, GoogleCalendarService } from './google-calendar.service';
import {
  GoogleCalendarCuenta,
  GoogleCalendarCuentaDocument,
} from './schemas/google-calendar-cuenta.schema';
import {
  GoogleCalendarPublicacion,
  TipoPublicacion,
} from './schemas/google-calendar-publicacion.schema';

const EVENTOS_URL = `${CALENDAR_API}/calendars/primary/events`;
const DIA_MS = 86_400_000;
/** Ventana publicada: desde una semana atrás hasta cuatro meses adelante. */
const DIAS_ATRAS = 7;
const DIAS_ADELANTE = 120;
/**
 * Escrituras a Google por cuenta y por vuelta: la primera publicación de la
 * titular puede ser de cientos de eventos y Google limita las llamadas por
 * minuto. Lo que no entra se publica en las vueltas siguientes (cada 5 min).
 */
const MAX_ESCRITURAS_POR_VUELTA = 100;
/** Colores de Google Calendar parecidos a los de la Agenda. */
const COLOR: Record<TipoPublicacion, string> = { vencimiento: '11', tarea: '9', feriado: '6' };

export interface PublicacionDeseada {
  tipo: TipoPublicacion;
  refId: string;
  /** "YYYY-MM-DD" */
  fecha: string;
  titulo: string;
  descripcion: string;
  hash: string;
}

type IdLike = Types.ObjectId | string;

const clave = (tipo: string, refId: string) => `${tipo}:${refId}`;
const diaIso = (fecha: Date) => fecha.toISOString().slice(0, 10);
const diaSiguiente = (dia: string) =>
  diaIso(new Date(new Date(`${dia}T00:00:00.000Z`).getTime() + DIA_MS));

/**
 * Publica en el Google Calendar de cada usuaria lo que le toca de la
 * plataforma, como eventos de todo el día que no la marcan ocupada:
 * - Tareas que vencen (`fechaHasta`, sin presentar): a las asignadas; si no hay,
 *   a quienes tienen el cliente a cargo; si tampoco, a la titular.
 * - Vencimientos: a quienes tienen el cliente a cargo y a su responsable
 *   titular (la elegida en el cliente, o la titular del estudio).
 * - Feriados nacionales y los cargados a mano: a todas.
 * Es solo plataforma → Google: lo que cambia en la plataforma se actualiza en
 * Google; si la usuaria borra el evento desde Google no se vuelve a crear
 * (`GoogleCalendarPublicacion.descartado`). Corre cada 5 minutos y al conectar.
 */
@Injectable()
export class GoogleCalendarAgendaService {
  private readonly logger = new Logger(GoogleCalendarAgendaService.name);
  private publicandoTodas = false;
  private readonly enCurso = new Set<string>();

  constructor(
    @InjectModel(GoogleCalendarCuenta.name)
    private readonly cuentaModel: Model<GoogleCalendarCuenta>,
    @InjectModel(GoogleCalendarPublicacion.name)
    private readonly publicacionModel: Model<GoogleCalendarPublicacion>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(Cliente.name) private readonly clienteModel: Model<Cliente>,
    @InjectModel(Vencimiento.name) private readonly vencimientoModel: Model<Vencimiento>,
    @InjectModel(TareaPresentacion.name) private readonly tareaModel: Model<TareaPresentacion>,
    @InjectModel(Feriado.name) private readonly feriadoModel: Model<Feriado>,
    private readonly googleCalendar: GoogleCalendarService,
    private readonly configService: ConfigService,
  ) {}

  @Cron('*/5 * * * *')
  async publicarTodas(): Promise<void> {
    if (this.publicandoTodas || !this.googleCalendar.configurado) return;
    this.publicandoTodas = true;
    try {
      const cuentas = await this.cuentaModel.find({ requiereReconexion: { $ne: true } }).exec();
      for (const cuenta of cuentas) await this.publicarParaCuenta(cuenta);
    } finally {
      this.publicandoTodas = false;
    }
  }

  async publicarParaUsuario(userId: string): Promise<void> {
    const cuenta = await this.cuentaModel.findOne({ userId: new Types.ObjectId(userId) }).exec();
    if (cuenta) await this.publicarParaCuenta(cuenta);
  }

  async publicarParaCuenta(cuenta: GoogleCalendarCuentaDocument): Promise<void> {
    const uid = cuenta.userId.toString();
    if (this.enCurso.has(uid) || cuenta.requiereReconexion) return;
    this.enCurso.add(uid);
    try {
      const usuario = await this.userModel
        .findById(cuenta.userId)
        .select('estudioId clienteId activo')
        .lean()
        .exec();
      // Solo el personal del estudio: los usuarios del portal de clientes no reciben esto.
      if (!usuario || usuario.clienteId || usuario.activo === false) return;

      const hoy = Date.now();
      const desde = diaIso(new Date(hoy - DIAS_ATRAS * DIA_MS));
      const hasta = diaIso(new Date(hoy + DIAS_ADELANTE * DIA_MS));
      const deseadas = await this.armarDeseadas(cuenta.userId, usuario.estudioId, desde, hasta);
      const porClave = new Map(deseadas.map((d) => [clave(d.tipo, d.refId), d]));
      const publicadas = await this.publicacionModel.find({ userId: cuenta.userId }).exec();
      const publicadaPorClave = new Map(publicadas.map((p) => [clave(p.tipo, p.refId), p]));

      const pendientes =
        deseadas.some((d) => publicadaPorClave.get(clave(d.tipo, d.refId))?.hash !== d.hash) ||
        publicadas.some((p) => !porClave.has(clave(p.tipo, p.refId)));
      if (!pendientes) return;

      const accessToken = await this.googleCalendar.obtenerAccessToken(cuenta.refreshTokenCifrado);
      if (!accessToken) return;
      let escrituras = 0;

      for (const deseada of deseadas) {
        if (escrituras >= MAX_ESCRITURAS_POR_VUELTA) return;
        const publicada = publicadaPorClave.get(clave(deseada.tipo, deseada.refId));
        if (publicada?.hash === deseada.hash) continue;
        escrituras++;
        if (!publicada) {
          const { eventId, limite } = await this.crearEvento(accessToken, deseada);
          if (limite) return;
          if (eventId) {
            await this.publicacionModel.create({
              userId: cuenta.userId,
              tipo: deseada.tipo,
              refId: deseada.refId,
              eventId,
              fecha: deseada.fecha,
              hash: deseada.hash,
            });
          }
          continue;
        }
        // Cambió en la plataforma: se actualiza (o se vuelve a crear si ya no está en Google).
        const resultado = await this.actualizarEvento(accessToken, publicada.eventId, deseada);
        if (resultado === 'limite') return;
        let eventId: string | undefined = publicada.eventId;
        if (resultado === 'no-existe') {
          const nuevo = await this.crearEvento(accessToken, deseada);
          if (nuevo.limite) return;
          eventId = nuevo.eventId;
        } else if (resultado === 'error') {
          continue;
        }
        if (!eventId) continue;
        publicada.set({ eventId, fecha: deseada.fecha, hash: deseada.hash, descartado: false });
        await publicada.save();
      }

      for (const publicada of publicadas) {
        if (porClave.has(clave(publicada.tipo, publicada.refId))) continue;
        // Ya pasó: el evento queda en su calendario como historial, solo se olvida.
        if (publicada.fecha < desde) {
          await publicada.deleteOne();
          continue;
        }
        if (escrituras >= MAX_ESCRITURAS_POR_VUELTA) return;
        escrituras++;
        if (!publicada.descartado) {
          const borrado = await this.borrarEvento(accessToken, publicada.eventId);
          if (borrado === 'limite') return;
        }
        await publicada.deleteOne();
      }
    } catch (err) {
      this.logger.warn(
        `No se pudo publicar la agenda en Google Calendar: ${(err as Error).message}`,
      );
    } finally {
      this.enCurso.delete(uid);
    }
  }

  /** Al desconectar: saca de su calendario todo lo que publicó la plataforma. */
  async quitarPublicaciones(userId: string): Promise<void> {
    const uid = new Types.ObjectId(userId);
    const cuenta = await this.cuentaModel.findOne({ userId: uid }).exec();
    const publicadas = await this.publicacionModel.find({ userId: uid }).exec();
    const accessToken = cuenta
      ? await this.googleCalendar.obtenerAccessToken(cuenta.refreshTokenCifrado)
      : undefined;
    if (accessToken) {
      const aBorrar = publicadas.filter((p) => !p.descartado);
      // De a 5 en paralelo: con muchos eventos, la desconexión no tiene que tardar minutos.
      for (let i = 0; i < aBorrar.length; i += 5) {
        await Promise.all(
          aBorrar.slice(i, i + 5).map((p) => this.borrarEvento(accessToken, p.eventId)),
        );
      }
    }
    await this.publicacionModel.deleteMany({ userId: uid }).exec();
  }

  /** Lo que le corresponde ver en su Google Calendar a la usuaria, entre `desde` y `hasta`. */
  async armarDeseadas(
    userId: Types.ObjectId,
    estudioId: Types.ObjectId,
    desde: string,
    hasta: string,
  ): Promise<PublicacionDeseada[]> {
    const uid = userId.toString();
    const desdeFecha = new Date(`${desde}T00:00:00.000Z`);
    const hastaFecha = new Date(`${hasta}T23:59:59.999Z`);
    const [titulares, vencimientos, tareas, feriadosManuales] = await Promise.all([
      this.userModel.find({ estudioId, esTitular: true }).select('_id').lean().exec(),
      this.vencimientoModel
        .find({ estudioId, fecha: { $gte: desdeFecha, $lte: hastaFecha } })
        .lean()
        .exec(),
      this.tareaModel
        .find({
          estudioId,
          fechaHasta: { $gte: desdeFecha, $lte: hastaFecha },
          estado: { $ne: EstadoTarea.PRESENTADO },
        })
        .lean()
        .exec(),
      this.feriadoModel
        .find({ estudioId, fecha: { $gte: desde, $lte: hasta } })
        .lean()
        .exec(),
    ]);
    const titularIds = titulares.map((t) => String(t._id));

    const clienteIds = [
      ...new Set(
        [...vencimientos.map((v) => v.clienteId), ...tareas.map((t) => t.clienteId)]
          .filter(Boolean)
          .map(String),
      ),
    ];
    const clientes = clienteIds.length
      ? await this.clienteModel
          .find({ _id: { $in: clienteIds.map((id) => new Types.ObjectId(id)) } })
          .select('nombre responsableIds responsableTitularId')
          .lean()
          .exec()
      : [];
    const clientePorId = new Map(clientes.map((c) => [String(c._id), c]));
    const ids = (lista?: IdLike[]) => (lista ?? []).map(String);
    const titularDe = (c?: { responsableTitularId?: IdLike }) =>
      c?.responsableTitularId ? [String(c.responsableTitularId)] : titularIds;

    const pie = `Agendado por la plataforma del Estudio Nadia Folgar (${this.frontendUrl}). Se actualiza solo: los cambios se hacen en la plataforma.`;
    const deseadas: PublicacionDeseada[] = [];
    const agregar = (d: Omit<PublicacionDeseada, 'hash'>) =>
      deseadas.push({
        ...d,
        hash: createHash('sha1')
          .update(JSON.stringify([d.titulo, d.fecha, d.descripcion]))
          .digest('hex'),
      });

    for (const v of vencimientos) {
      const cliente = clientePorId.get(String(v.clienteId));
      const responsables = new Set([...ids(cliente?.responsableIds), ...titularDe(cliente)]);
      if (!responsables.has(uid)) continue;
      const detalle = v.descripcion ? ` · ${v.descripcion}` : '';
      agregar({
        tipo: 'vencimiento',
        refId: String(v._id),
        fecha: diaIso(new Date(v.fecha)),
        titulo: `Vence ${v.tipo}${detalle}${cliente ? ` — ${cliente.nombre}` : ''}`,
        descripcion: [cliente ? `Cliente: ${cliente.nombre}` : null, `Estado: ${v.estado}`, pie]
          .filter(Boolean)
          .join('\n'),
      });
    }

    for (const t of tareas) {
      const cliente = t.clienteId ? clientePorId.get(String(t.clienteId)) : undefined;
      const asignados = ids(t.asignados);
      const aCargo = ids(cliente?.responsableIds);
      const responsables = asignados.length
        ? asignados
        : aCargo.length
          ? aCargo
          : titularDe(cliente);
      if (!responsables.includes(uid)) continue;
      const nombre =
        t.titulo?.trim() || (t.jurisdiccion ? `Presentación ${t.jurisdiccion}` : 'Tarea');
      agregar({
        tipo: 'tarea',
        refId: String(t._id),
        fecha: diaIso(new Date(t.fechaHasta!)),
        titulo: `Tarea: ${nombre}${cliente ? ` — ${cliente.nombre}` : ''}`,
        descripcion: [
          cliente ? `Cliente: ${cliente.nombre}` : null,
          `Estado: ${t.estado.replace('_', ' ')}`,
          pie,
        ]
          .filter(Boolean)
          .join('\n'),
      });
    }

    const anios = new Set([Number(desde.slice(0, 4)), Number(hasta.slice(0, 4))]);
    for (const anio of anios) {
      for (const f of feriadosArgentina(anio)) {
        if (f.fecha < desde || f.fecha > hasta) continue;
        agregar({
          tipo: 'feriado',
          refId: `nac-${f.fecha}`,
          fecha: f.fecha,
          titulo: `Feriado: ${f.nombre}`,
          descripcion: pie,
        });
      }
    }
    for (const f of feriadosManuales) {
      agregar({
        tipo: 'feriado',
        refId: String(f._id),
        fecha: f.fecha,
        titulo: `Feriado: ${f.nombre}`,
        descripcion: pie,
      });
    }

    return deseadas.sort((a, b) => a.fecha.localeCompare(b.fecha));
  }

  private get frontendUrl(): string {
    return this.configService
      .get<string>('FRONTEND_URL', 'http://localhost:5173')
      .replace(/\/$/, '');
  }

  private cuerpo(d: PublicacionDeseada): string {
    return JSON.stringify({
      summary: d.titulo,
      description: d.descripcion,
      start: { date: d.fecha },
      end: { date: diaSiguiente(d.fecha) },
      // No la marca como ocupada: es un recordatorio, no una reunión.
      transparency: 'transparent',
      colorId: COLOR[d.tipo],
      extendedProperties: { private: { folgarTipo: d.tipo, folgarRefId: d.refId } },
    });
  }

  private esLimite(status: number): boolean {
    return status === 429 || status === 403;
  }

  private async crearEvento(
    accessToken: string,
    d: PublicacionDeseada,
  ): Promise<{ eventId?: string; limite?: boolean }> {
    const res = await fetch(EVENTOS_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: this.cuerpo(d),
    });
    if (this.esLimite(res.status)) return { limite: true };
    if (!res.ok) {
      this.logger.warn(`Google Calendar respondió ${res.status} al publicar un ${d.tipo}`);
      return {};
    }
    return { eventId: ((await res.json()) as { id: string }).id };
  }

  private async actualizarEvento(
    accessToken: string,
    eventId: string,
    d: PublicacionDeseada,
  ): Promise<'ok' | 'no-existe' | 'error' | 'limite'> {
    const res = await fetch(`${EVENTOS_URL}/${encodeURIComponent(eventId)}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: this.cuerpo(d),
    });
    if (res.ok) return 'ok';
    if (res.status === 404 || res.status === 410) return 'no-existe';
    if (this.esLimite(res.status)) return 'limite';
    this.logger.warn(`Google Calendar respondió ${res.status} al actualizar un ${d.tipo}`);
    return 'error';
  }

  private async borrarEvento(accessToken: string, eventId: string): Promise<'ok' | 'limite'> {
    const res = await fetch(`${EVENTOS_URL}/${encodeURIComponent(eventId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
    }).catch(() => undefined);
    return res && this.esLimite(res.status) ? 'limite' : 'ok';
  }
}
