import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AlertaSincronizacionArca, ArcaSyncService } from './arca-sync.service';
import { AlertaArcaEstado, AlertaArcaEstadoDocument } from './schemas/alerta-arca-estado.schema';

export interface EstadoNotificacionArca {
  leida: boolean;
  archivada: boolean;
  enPapelera: boolean;
}

export interface NotificacionArca {
  /** Clientes a los que no se les pudieron bajar los datos. Vacío = no hay notificación. */
  clientes: AlertaSincronizacionArca[];
  estado: EstadoNotificacionArca;
}

const SIN_TOCAR = { leida: false, archivada: false, enPapelera: false, eliminada: false };
const clave = (a: AlertaSincronizacionArca) => `${a.clienteId}:${a.motivo}`;

/**
 * Notificación única de la campanita del Inicio con TODOS los clientes que no se pudieron
 * sincronizar con ARCA (una sola, con el listado adentro, en vez de una por cliente), más
 * el estado propio de cada usuario.
 */
@Injectable()
export class AlertasArcaService {
  constructor(
    private readonly arcaSyncService: ArcaSyncService,
    @InjectModel(AlertaArcaEstado.name)
    private readonly estadoModel: Model<AlertaArcaEstadoDocument>,
  ) {}

  async obtener(estudioId: Types.ObjectId, userId: Types.ObjectId): Promise<NotificacionArca> {
    const clientes = await this.arcaSyncService.alertas(estudioId);
    const estado = await this.vigente(userId, clientes);
    if (estado.eliminada) return { clientes: [], estado: SIN_TOCAR };
    const { leida, archivada, enPapelera } = estado;
    return { clientes, estado: { leida, archivada, enPapelera } };
  }

  async actualizar(
    estudioId: Types.ObjectId,
    userId: Types.ObjectId,
    cambios: Partial<EstadoNotificacionArca> & { eliminada?: boolean },
  ): Promise<void> {
    const clientes = await this.arcaSyncService.alertas(estudioId);
    const base = await this.vigente(userId, clientes);
    await this.estadoModel
      .updateOne(
        { userId },
        { $set: { ...base, ...cambios, claves: clientes.map(clave) } },
        { upsert: true },
      )
      .exec();
  }

  /** El estado guardado vale mientras no aparezca un cliente (o un motivo) que no estaba. */
  private async vigente(userId: Types.ObjectId, clientes: AlertaSincronizacionArca[]) {
    const guardado = await this.estadoModel.findOne({ userId }).exec();
    if (!guardado) return SIN_TOCAR;
    const vistas = new Set(guardado.claves);
    if (clientes.some((c) => !vistas.has(clave(c)))) return SIN_TOCAR;
    const { leida, archivada, enPapelera, eliminada } = guardado;
    return { leida, archivada, enPapelera, eliminada };
  }
}
