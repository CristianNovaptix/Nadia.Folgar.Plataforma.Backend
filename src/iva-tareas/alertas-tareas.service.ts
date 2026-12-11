import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { IvaTareasService } from './iva-tareas.service';
import { AlertaTareaEstado, AlertaTareaEstadoDocument } from './schemas/alerta-tarea-estado.schema';
import {
  AlertaTareaLlegada,
  AlertaTareaLlegadaDocument,
} from './schemas/alerta-tarea-llegada.schema';
import {
  CLIENTE_ESTUDIO,
  TareaPresentacion,
  TareaPresentacionDocument,
} from './schemas/tarea-presentacion.schema';
import { UpdateAlertaTareaDto } from './dto/update-alerta-tarea.dto';

export interface AlertaTarea {
  leida: boolean;
  archivada: boolean;
  enPapelera: boolean;
  /** Cuándo llegó la notificación (guardado la primera vez que apareció). */
  llegoEn: Date;
}

/**
 * Centro de notificaciones de la campanita del Inicio: tareas no presentadas
 * vencidas o por vencer (`IvaTareasService.findAlertasVencimiento`) más el
 * estado propio de cada usuario (`AlertaTareaEstado`).
 */
@Injectable()
export class AlertasTareasService {
  constructor(
    private readonly ivaTareasService: IvaTareasService,
    @InjectModel(AlertaTareaEstado.name)
    private readonly estadoModel: Model<AlertaTareaEstadoDocument>,
    @InjectModel(TareaPresentacion.name)
    private readonly tareaModel: Model<TareaPresentacionDocument>,
    @InjectModel(AlertaTareaLlegada.name)
    private readonly llegadaModel: Model<AlertaTareaLlegadaDocument>,
  ) {}

  async listar(estudioId: Types.ObjectId, userId: Types.ObjectId, horas: number) {
    const tareas = await this.ivaTareasService.findAlertasVencimiento(estudioId, horas);
    const estados = await this.estadoModel
      .find({ userId, tareaId: { $in: tareas.map((t) => t._id) } })
      .exec();
    const estadoPorTarea = new Map(estados.map((e) => [e.tareaId.toString(), e]));
    const llegadas = await this.llegadas(tareas, horas);

    return tareas.flatMap((tarea) => {
      const estado = estadoPorTarea.get(tarea._id.toString());
      const vigente =
        estado && estado.fechaHasta.getTime() === tarea.fechaHasta?.getTime() ? estado : undefined;
      if (vigente?.eliminada) return [];
      const alerta: AlertaTarea = {
        leida: vigente?.leida ?? false,
        archivada: vigente?.archivada ?? false,
        enPapelera: vigente?.enPapelera ?? false,
        llegoEn: llegadas.get(tarea._id.toString()) ?? new Date(),
      };
      const datos = tarea.toJSON();
      return [{ ...datos, clienteId: datos.clienteId ?? CLIENTE_ESTUDIO, alerta }];
    });
  }

  /**
   * Cuándo llegó cada notificación. La primera vez que una tarea aparece como vencida (o como
   * por vencer) se guarda el momento en que pasó a estarlo —o el de su alta, si se creó ya
   * dentro del aviso— y después siempre se devuelve ese mismo.
   */
  private async llegadas(
    tareas: TareaPresentacionDocument[],
    horas: number,
  ): Promise<Map<string, Date>> {
    const ahora = new Date();
    const hoy = ahora.toISOString().slice(0, 10);
    const tipoDe = (fechaHasta: Date) =>
      fechaHasta.toISOString().slice(0, 10) < hoy ? ('vencida' as const) : ('por_vencer' as const);
    const clave = (tareaId: Types.ObjectId, fechaHasta: Date, tipo: string) =>
      `${tareaId.toString()}|${fechaHasta.getTime()}|${tipo}`;

    const guardadas = await this.llegadaModel
      .find({ tareaId: { $in: tareas.map((t) => t._id) } })
      .exec();
    const porClave = new Map(
      guardadas.map((l) => [clave(l.tareaId, l.fechaHasta, l.tipo), l.llegoEn]),
    );

    const nuevas: AlertaTareaLlegada[] = [];
    const resultado = new Map<string, Date>();
    for (const tarea of tareas) {
      if (!tarea.fechaHasta) continue;
      const tipo = tipoDe(tarea.fechaHasta);
      let llegoEn = porClave.get(clave(tarea._id, tarea.fechaHasta, tipo));
      if (!llegoEn) {
        const paso =
          tipo === 'vencida'
            ? tarea.fechaHasta.getTime() + 24 * 3_600_000
            : tarea.fechaHasta.getTime() - horas * 3_600_000;
        const alta = (tarea as { createdAt?: Date }).createdAt?.getTime() ?? 0;
        llegoEn = new Date(Math.min(ahora.getTime(), Math.max(paso, alta)));
        nuevas.push({ tareaId: tarea._id, fechaHasta: tarea.fechaHasta, tipo, llegoEn });
      }
      resultado.set(tarea._id.toString(), llegoEn);
    }
    if (nuevas.length) {
      // Dos pedidos a la vez pueden querer guardar la misma: el índice único deja una sola.
      await this.llegadaModel.insertMany(nuevas, { ordered: false }).catch(() => undefined);
    }
    return resultado;
  }

  async actualizar(
    estudioId: Types.ObjectId,
    userId: Types.ObjectId,
    tareaId: string,
    cambios: UpdateAlertaTareaDto & { eliminada?: boolean },
  ): Promise<void> {
    const tarea = await this.tareaModel.findOne({ _id: tareaId, estudioId }).exec();
    if (!tarea?.fechaHasta) {
      throw new NotFoundException('Notificación no encontrada');
    }
    const actual = await this.estadoModel.findOne({ userId, tareaId: tarea._id }).exec();
    const mismoVencimiento = actual?.fechaHasta.getTime() === tarea.fechaHasta.getTime();
    const base = mismoVencimiento
      ? {
          leida: actual.leida,
          archivada: actual.archivada ?? false,
          enPapelera: actual.enPapelera,
          eliminada: actual.eliminada,
        }
      : { leida: false, archivada: false, enPapelera: false, eliminada: false };

    await this.estadoModel
      .updateOne(
        { userId, tareaId: tarea._id },
        { $set: { ...base, ...cambios, fechaHasta: tarea.fechaHasta } },
        { upsert: true },
      )
      .exec();
  }

  async marcarTodasLeidas(
    estudioId: Types.ObjectId,
    userId: Types.ObjectId,
    horas: number,
  ): Promise<void> {
    const alertas = await this.listar(estudioId, userId, horas);
    await Promise.all(
      alertas
        .filter((a) => !a.alerta.leida && !a.alerta.enPapelera && !a.alerta.archivada)
        .map((a) => this.actualizar(estudioId, userId, a._id.toString(), { leida: true })),
    );
  }
}
