import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model, Types } from 'mongoose';
import {
  EstadoTarea,
  TareaPresentacion,
  TareaPresentacionDocument,
} from './schemas/tarea-presentacion.schema';
import { TareaAutomatica, TareaAutomaticaDocument } from './schemas/tarea-automatica.schema';
import { CreateTareaAutomaticaDto, UpdateTareaAutomaticaDto } from './dto/tarea-automatica.dto';

type Recurrencia = Pick<
  TareaAutomatica,
  'meses' | 'diaInicio' | 'diaVencimiento' | 'semanaVencimiento' | 'diaSemanaVencimiento'
>;

function periodoDe(fecha: Date): string {
  return `${fecha.getFullYear()}-${String(fecha.getMonth() + 1).padStart(2, '0')}`;
}

function periodoSiguiente(periodo: string): string {
  const [anio, mes] = periodo.split('-').map(Number);
  return mes === 12 ? `${anio + 1}-01` : `${anio}-${String(mes + 1).padStart(2, '0')}`;
}

/** Día `dia` del período (medianoche UTC, como guarda el tablero), acotado al último día del mes. */
function fechaDelPeriodo(periodo: string, dia: number): Date {
  const [anio, mes] = periodo.split('-').map(Number);
  const ultimoDia = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
  return new Date(Date.UTC(anio, mes - 1, Math.min(dia, ultimoDia)));
}

/** ¿Le toca crear tarjeta en el mes `mes` (1-12)? Sin meses cargados = todos. */
export function tocaEnElMes(plantilla: Pick<TareaAutomatica, 'meses'>, mes: number): boolean {
  return !plantilla.meses?.length || plantilla.meses.includes(mes);
}

/** Fecha del N.º día de la semana del período (ej. 1º viernes); `semana` 5 = el último del mes. */
export function fechaPorDiaDeSemana(periodo: string, semana: number, diaSemana: number): Date {
  const [anio, mes] = periodo.split('-').map(Number);
  const ultimoDia = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
  const primerDiaSemana = new Date(Date.UTC(anio, mes - 1, 1)).getUTCDay();
  let dia = 1 + ((diaSemana - primerDiaSemana + 7) % 7) + (semana - 1) * 7;
  while (dia > ultimoDia) dia -= 7;
  return new Date(Date.UTC(anio, mes - 1, dia));
}

/** Fechas de la tarjeta de un período: empieza el día de creación y vence según la regla cargada. */
export function fechasDeLaTarjeta(
  plantilla: Recurrencia,
  periodo: string,
): { fechaDesde: Date; fechaHasta?: Date } {
  const diaInicio = plantilla.diaInicio ?? 1;
  const fechaDesde = fechaDelPeriodo(periodo, diaInicio);
  if (plantilla.semanaVencimiento && plantilla.diaSemanaVencimiento != null) {
    return {
      fechaDesde,
      fechaHasta: fechaPorDiaDeSemana(
        periodo,
        plantilla.semanaVencimiento,
        plantilla.diaSemanaVencimiento,
      ),
    };
  }
  if (!plantilla.diaVencimiento) return { fechaDesde };
  return {
    fechaDesde,
    fechaHasta: fechaDelPeriodo(
      plantilla.diaVencimiento < diaInicio ? periodoSiguiente(periodo) : periodo,
      plantilla.diaVencimiento,
    ),
  };
}

@Injectable()
export class TareasAutomaticasService {
  private readonly logger = new Logger(TareasAutomaticasService.name);

  constructor(
    @InjectModel(TareaAutomatica.name)
    private readonly plantillaModel: Model<TareaAutomaticaDocument>,
    @InjectModel(TareaPresentacion.name)
    private readonly tareaModel: Model<TareaPresentacionDocument>,
  ) {}

  private poblada(id: Types.ObjectId) {
    return this.plantillaModel
      .findById(id)
      .populate('clienteId', 'nombre cuit')
      .populate('asignados', 'nombre')
      .exec();
  }

  findAll(estudioId: Types.ObjectId) {
    return this.plantillaModel
      .find({ estudioId })
      .sort({ createdAt: 1, _id: 1 })
      .populate('clienteId', 'nombre cuit')
      .populate('asignados', 'nombre')
      .exec();
  }

  private async findOne(id: string, estudioId: Types.ObjectId): Promise<TareaAutomaticaDocument> {
    const plantilla = Types.ObjectId.isValid(id)
      ? await this.plantillaModel.findOne({ _id: id, estudioId }).exec()
      : null;
    if (!plantilla) throw new NotFoundException('Tarea automática no encontrada');
    return plantilla;
  }

  /** Copia al documento solo lo que vino en el DTO; `null` quita el dato. */
  private aplicar(plantilla: TareaAutomaticaDocument, dto: UpdateTareaAutomaticaDto): void {
    if (dto.titulo !== undefined) plantilla.titulo = dto.titulo.trim();
    if (dto.descripcion !== undefined) plantilla.descripcion = dto.descripcion || undefined;
    if (dto.clienteId !== undefined) {
      plantilla.clienteId = dto.clienteId ? new Types.ObjectId(dto.clienteId) : undefined;
    }
    if (dto.jurisdiccion !== undefined) plantilla.jurisdiccion = dto.jurisdiccion ?? undefined;
    if (dto.etiquetas) {
      plantilla.etiquetas = dto.etiquetas.map((e) => ({ texto: e.texto, color: e.color }));
    }
    if (dto.prioridad !== undefined) plantilla.prioridad = dto.prioridad ?? undefined;
    if (dto.asignados) plantilla.asignados = dto.asignados.map((id) => new Types.ObjectId(id));
    if (dto.checklist) {
      plantilla.checklist = dto.checklist.map((i) => ({ texto: i.texto, completado: false }));
    }
    if (dto.portadaColor !== undefined) plantilla.portadaColor = dto.portadaColor ?? undefined;
    if (dto.meses) plantilla.meses = [...new Set(dto.meses)].sort((a, b) => a - b);
    if (dto.diaInicio !== undefined) plantilla.diaInicio = dto.diaInicio ?? undefined;
    if (dto.diaVencimiento !== undefined) {
      plantilla.diaVencimiento = dto.diaVencimiento ?? undefined;
    }
    if (dto.semanaVencimiento !== undefined) {
      plantilla.semanaVencimiento = dto.semanaVencimiento ?? undefined;
    }
    if (dto.diaSemanaVencimiento !== undefined) {
      plantilla.diaSemanaVencimiento = dto.diaSemanaVencimiento ?? undefined;
    }
    if (dto.pausada !== undefined) plantilla.pausada = dto.pausada;
  }

  /** La da de alta y, si le toca este mes, crea ya su tarjeta en el tablero. */
  async create(dto: CreateTareaAutomaticaDto, estudioId: Types.ObjectId) {
    const plantilla = new this.plantillaModel({ estudioId, titulo: dto.titulo });
    this.aplicar(plantilla, dto);
    await plantilla.save();
    await this.generar(undefined, new Date().getDate(), { _id: plantilla._id });
    return this.poblada(plantilla._id);
  }

  /** Guarda los cambios, los pasa a las tarjetas abiertas ya creadas y crea la del mes si falta. */
  async update(id: string, dto: UpdateTareaAutomaticaDto, estudioId: Types.ObjectId) {
    const plantilla = await this.findOne(id, estudioId);
    this.aplicar(plantilla, dto);
    await plantilla.save();
    await this.actualizarTarjetasAbiertas(plantilla);
    await this.generar(undefined, new Date().getDate(), { _id: plantilla._id });
    return this.poblada(plantilla._id);
  }

  /** Deja de repetirse. Las tarjetas ya creadas quedan en el tablero. */
  async remove(id: string, estudioId: Types.ObjectId): Promise<void> {
    const plantilla = await this.findOne(id, estudioId);
    await this.plantillaModel.deleteOne({ _id: plantilla._id }).exec();
  }

  /**
   * Lleva los datos de la tarea automática a sus tarjetas del mes en curso en adelante que no
   * estén presentadas ni en la papelera. Del checklist se conserva lo ya tildado.
   */
  private async actualizarTarjetasAbiertas(plantilla: TareaAutomaticaDocument): Promise<void> {
    const tarjetas = await this.tareaModel
      .find({
        estudioId: plantilla.estudioId,
        tareaAutomaticaId: plantilla._id,
        estado: { $ne: EstadoTarea.PRESENTADO },
        enPapelera: { $ne: true },
        periodo: { $gte: periodoDe(new Date()) },
      })
      .exec();

    for (const tarjeta of tarjetas) {
      const hechos = new Set(tarjeta.checklist.filter((i) => i.completado).map((i) => i.texto));
      const { fechaDesde, fechaHasta } = fechasDeLaTarjeta(plantilla, tarjeta.periodo);
      tarjeta.titulo = plantilla.titulo;
      tarjeta.descripcion = plantilla.descripcion;
      tarjeta.clienteId = plantilla.clienteId;
      tarjeta.jurisdiccion = plantilla.jurisdiccion;
      tarjeta.etiquetas = plantilla.etiquetas.map((e) => ({ texto: e.texto, color: e.color }));
      tarjeta.prioridad = plantilla.prioridad;
      tarjeta.asignados = [...plantilla.asignados];
      tarjeta.portadaColor = plantilla.portadaColor;
      tarjeta.checklist = plantilla.checklist.map((i) => ({
        texto: i.texto,
        completado: hechos.has(i.texto),
      }));
      tarjeta.fechaDesde = fechaDesde;
      tarjeta.fechaHasta = fechaHasta;
      await tarjeta.save();
    }
  }

  /**
   * Crea la tarjeta de `periodo` de cada tarea automática activa a la que le toque ese mes y
   * todavía no la tenga. `diaDelMes` deja para más adelante las que se crean otro día.
   */
  async generar(
    periodo: string = periodoDe(new Date()),
    diaDelMes?: number,
    filtro: FilterQuery<TareaAutomaticaDocument> = {},
  ): Promise<number> {
    const mes = Number(periodo.split('-')[1]);
    const plantillas = await this.plantillaModel
      .find({ ...filtro, pausada: { $ne: true }, periodosGenerados: { $ne: periodo } })
      .exec();
    let creadas = 0;

    for (const plantilla of plantillas) {
      if (!tocaEnElMes(plantilla, mes)) continue;
      if (diaDelMes !== undefined && diaDelMes < (plantilla.diaInicio ?? 1)) continue;

      const posicion = await this.tareaModel
        .countDocuments({ estudioId: plantilla.estudioId, estado: EstadoTarea.PENDIENTE })
        .exec();
      await this.tareaModel.create({
        ...(plantilla.clienteId ? { clienteId: plantilla.clienteId } : {}),
        titulo: plantilla.titulo,
        descripcion: plantilla.descripcion,
        jurisdiccion: plantilla.jurisdiccion,
        etiquetas: plantilla.etiquetas.map((e) => ({ texto: e.texto, color: e.color })),
        prioridad: plantilla.prioridad,
        asignados: [...plantilla.asignados],
        portadaColor: plantilla.portadaColor,
        checklist: plantilla.checklist.map((i) => ({ texto: i.texto, completado: false })),
        periodo,
        ...fechasDeLaTarjeta(plantilla, periodo),
        estado: EstadoTarea.PENDIENTE,
        posicion,
        tareaAutomaticaId: plantilla._id,
        estudioId: plantilla.estudioId,
      });
      await this.plantillaModel
        .updateOne({ _id: plantilla._id }, { $addToSet: { periodosGenerados: periodo } })
        .exec();
      creadas += 1;
    }
    return creadas;
  }

  /** Todos los días a la 1:05: el día 1 crea las del mes; el resto de los días, las que falten. */
  @Cron('5 1 * * *')
  async generarCron(): Promise<void> {
    const hoy = new Date();
    const creadas = await this.generar(periodoDe(hoy), hoy.getDate());
    this.logger.log(`Tareas automáticas: creadas=${creadas}`);
  }
}
