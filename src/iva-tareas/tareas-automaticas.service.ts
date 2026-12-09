import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { alcanceClientesContext } from '../common/database/alcance-clientes';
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
import { TareaAdjunto, TareaAdjuntoDocument } from './schemas/tarea-adjunto.schema';
import { CreateTareaAdjuntoDto } from './dto/create-tarea-adjunto.dto';

/** Lo que tenía la tarea programada antes de editarla, para saber qué cambió de verdad. */
type Foto = ReturnType<typeof fotoDe>;

function fotoDe(p: TareaAutomaticaDocument) {
  return {
    titulo: p.titulo,
    descripcion: p.descripcion,
    clienteId: p.clienteId?.toString(),
    jurisdiccion: p.jurisdiccion,
    prioridad: p.prioridad,
    portadaColor: p.portadaColor,
    etiquetas: p.etiquetas.map((e) => ({ texto: e.texto, color: e.color })),
    asignados: p.asignados.map((a) => a.toString()),
    checklist: p.checklist.map((i) => i.texto),
    fechas: JSON.stringify([
      p.diaInicio,
      p.diaVencimiento,
      p.semanaVencimiento,
      p.diaSemanaVencimiento,
    ]),
  };
}

/**
 * La colaboradora ve solo las tareas programadas de sus clientes (el filtro por cliente lo pone
 * `alcanceClientesPlugin`); las del estudio, sin cliente, quedan para la Contadora.
 */
const soloConCliente = (): FilterQuery<TareaAutomaticaDocument> =>
  alcanceClientesContext.getStore() ? { clienteId: { $ne: null } } : {};

const esImagen = (contentType: string) => contentType.startsWith('image/');

type Recurrencia = Pick<
  TareaAutomatica,
  'meses' | 'diaInicio' | 'diaVencimiento' | 'semanaVencimiento' | 'diaSemanaVencimiento'
>;

/** Mes ("YYYY-MM") y día de hoy en Argentina (UTC-3), sin depender de la hora del servidor. */
export function hoyEnArgentina(ahora: Date = new Date()): { periodo: string; dia: number } {
  const local = new Date(ahora.getTime() - 3 * 60 * 60 * 1000);
  return {
    periodo: `${local.getUTCFullYear()}-${String(local.getUTCMonth() + 1).padStart(2, '0')}`,
    dia: local.getUTCDate(),
  };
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

/**
 * ¿Le toca crear tarjeta en el período "YYYY-MM"? Con `cadaMeses` 2 o más (ej. cada 60 días) se
 * cuenta desde `desdePeriodo` sin mirar `meses`; si no, vale la lista de meses.
 */
export function tocaEnElPeriodo(
  plantilla: Pick<TareaAutomatica, 'meses' | 'cadaMeses' | 'desdePeriodo'>,
  periodo: string,
): boolean {
  const [anio, mes] = periodo.split('-').map(Number);
  const cada = plantilla.cadaMeses ?? 1;
  if (cada <= 1) return tocaEnElMes(plantilla, mes);
  if (!plantilla.desdePeriodo) return true;
  const [anioDesde, mesDesde] = plantilla.desdePeriodo.split('-').map(Number);
  const pasaron = (anio - anioDesde) * 12 + (mes - mesDesde);
  return pasaron >= 0 && pasaron % cada === 0;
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
    @InjectModel(TareaAdjunto.name)
    private readonly adjuntoModel: Model<TareaAdjuntoDocument>,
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
      .find({ estudioId, ...soloConCliente() })
      .sort({ createdAt: 1, _id: 1 })
      .populate('clienteId', 'nombre cuit')
      .populate('asignados', 'nombre')
      .exec();
  }

  private async findOne(id: string, estudioId: Types.ObjectId): Promise<TareaAutomaticaDocument> {
    const plantilla = Types.ObjectId.isValid(id)
      ? await this.plantillaModel.findOne({ _id: id, estudioId, ...soloConCliente() }).exec()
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
    if (dto.cadaMeses !== undefined) plantilla.cadaMeses = dto.cadaMeses ?? undefined;
    if (dto.desdePeriodo !== undefined) plantilla.desdePeriodo = dto.desdePeriodo ?? undefined;
    // "Cada N meses" sin mes de arranque: cuenta desde el mes en que se eligió.
    if ((plantilla.cadaMeses ?? 1) > 1 && !plantilla.desdePeriodo) {
      plantilla.desdePeriodo = hoyEnArgentina().periodo;
    }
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

    const alcance = alcanceClientesContext.getStore();
    if (alcance && !alcance.clienteIds.some((id) => id.equals(plantilla.clienteId))) {
      throw new BadRequestException('Elegí uno de tus clientes a cargo para esta tarea.');
    }
  }

  /** La da de alta y, si le toca este mes, crea ya su tarjeta en el tablero. */
  async create(dto: CreateTareaAutomaticaDto, estudioId: Types.ObjectId) {
    const plantilla = new this.plantillaModel({ estudioId, titulo: dto.titulo });
    this.aplicar(plantilla, dto);
    await plantilla.save();
    await this.generar(undefined, hoyEnArgentina().dia, { _id: plantilla._id });
    return this.poblada(plantilla._id);
  }

  /** Guarda los cambios, los pasa a las tarjetas abiertas ya creadas y crea la del mes si falta. */
  async update(id: string, dto: UpdateTareaAutomaticaDto, estudioId: Types.ObjectId) {
    const plantilla = await this.findOne(id, estudioId);
    const antes = fotoDe(plantilla);
    this.aplicar(plantilla, dto);
    await plantilla.save();
    await this.actualizarTarjetasAbiertas(plantilla, antes);
    await this.generar(undefined, hoyEnArgentina().dia, { _id: plantilla._id });
    return this.poblada(plantilla._id);
  }

  /** Deja de repetirse. Las tarjetas ya creadas quedan en el tablero. */
  async remove(id: string, estudioId: Types.ObjectId): Promise<void> {
    const plantilla = await this.findOne(id, estudioId);
    await this.plantillaModel.deleteOne({ _id: plantilla._id }).exec();
    await this.adjuntoModel.deleteMany({ tareaId: plantilla._id, estudioId }).exec();
  }

  /** Tarjetas de esta tarea programada del mes en curso en adelante, sin presentar ni en papelera. */
  private tarjetasAbiertas(plantilla: TareaAutomaticaDocument) {
    return this.tareaModel
      .find({
        estudioId: plantilla.estudioId,
        tareaAutomaticaId: plantilla._id,
        estado: { $ne: EstadoTarea.PRESENTADO },
        enPapelera: { $ne: true },
        periodo: { $gte: hoyEnArgentina().periodo },
      })
      .exec();
  }

  // ── Adjuntos de la tarea programada (se copian a cada tarjeta que genera) ──────────────

  async findAdjuntos(id: string, estudioId: Types.ObjectId) {
    const plantilla = await this.findOne(id, estudioId);
    return this.adjuntoModel
      .find({ tareaId: plantilla._id, estudioId })
      .sort({ createdAt: -1 })
      .exec();
  }

  private async copiarAdjunto(
    adjunto: TareaAdjuntoDocument,
    tarjeta: TareaPresentacionDocument,
  ): Promise<void> {
    const copia = await this.adjuntoModel.create({
      tareaId: tarjeta._id,
      nombre: adjunto.nombre,
      contentType: adjunto.contentType,
      contenidoBase64: adjunto.contenidoBase64,
      tamanioBytes: adjunto.tamanioBytes,
      subidoPor: adjunto.subidoPor,
      origenAdjuntoId: adjunto._id,
      estudioId: adjunto.estudioId,
    });
    if (esImagen(adjunto.contentType)) {
      tarjeta.portadaAdjuntoId = copia._id;
      tarjeta.portadaColor = undefined;
      await tarjeta.save();
    }
  }

  /** Lo suma a la tarea programada y a sus tarjetas abiertas ya creadas. */
  async addAdjunto(
    id: string,
    dto: CreateTareaAdjuntoDto,
    estudioId: Types.ObjectId,
    subidoPor?: Types.ObjectId,
  ) {
    const plantilla = await this.findOne(id, estudioId);
    const adjunto = await this.adjuntoModel.create({
      tareaId: plantilla._id,
      nombre: dto.nombre,
      contentType: dto.contentType,
      contenidoBase64: dto.contenidoBase64,
      tamanioBytes: dto.tamanioBytes,
      subidoPor,
      estudioId,
    });
    for (const tarjeta of await this.tarjetasAbiertas(plantilla)) {
      await this.copiarAdjunto(adjunto, tarjeta);
    }
    return adjunto;
  }

  /** Lo saca de la tarea programada y de sus tarjetas abiertas (los subidos a mano no se tocan). */
  async removeAdjunto(id: string, adjuntoId: string, estudioId: Types.ObjectId): Promise<void> {
    const plantilla = await this.findOne(id, estudioId);
    const adjunto = Types.ObjectId.isValid(adjuntoId)
      ? await this.adjuntoModel
          .findOne({ _id: adjuntoId, tareaId: plantilla._id, estudioId })
          .exec()
      : null;
    if (!adjunto) throw new NotFoundException('Adjunto no encontrado');
    await adjunto.deleteOne();

    for (const tarjeta of await this.tarjetasAbiertas(plantilla)) {
      const copias = await this.adjuntoModel
        .find({ tareaId: tarjeta._id, origenAdjuntoId: adjunto._id, estudioId })
        .exec();
      if (copias.length === 0) continue;
      await this.adjuntoModel.deleteMany({ _id: { $in: copias.map((c) => c._id) } }).exec();
      if (copias.some((c) => tarjeta.portadaAdjuntoId?.equals(c._id))) {
        const restantes = await this.adjuntoModel
          .find({ tareaId: tarjeta._id, estudioId })
          .sort({ createdAt: -1 })
          .exec();
        tarjeta.portadaAdjuntoId = restantes.find((a) => esImagen(a.contentType))?._id;
        await tarjeta.save();
      }
    }
  }

  /**
   * Lleva a las tarjetas abiertas SOLO lo que cambió en la tarea programada (comparando con
   * `antes`): lo que alguien le tocó a mano a la tarjeta en el tablero y no se cambió acá, queda.
   * En etiquetas, asignados y checklist se conserva además lo que la tarjeta sumó por su cuenta,
   * y del checklist lo ya tildado.
   */
  private async actualizarTarjetasAbiertas(
    plantilla: TareaAutomaticaDocument,
    antes: Foto,
  ): Promise<void> {
    const ahora = fotoDe(plantilla);
    const cambio = (campo: keyof Foto) =>
      JSON.stringify(antes[campo] ?? null) !== JSON.stringify(ahora[campo] ?? null);
    if (!(Object.keys(ahora) as (keyof Foto)[]).some(cambio)) return;

    for (const tarjeta of await this.tarjetasAbiertas(plantilla)) {
      if (cambio('titulo')) tarjeta.titulo = plantilla.titulo;
      if (cambio('descripcion')) tarjeta.descripcion = plantilla.descripcion;
      if (cambio('clienteId')) tarjeta.clienteId = plantilla.clienteId;
      if (cambio('jurisdiccion')) tarjeta.jurisdiccion = plantilla.jurisdiccion;
      if (cambio('prioridad')) tarjeta.prioridad = plantilla.prioridad;
      if (cambio('portadaColor')) tarjeta.portadaColor = plantilla.portadaColor;
      if (cambio('etiquetas')) {
        const deAntes = new Set(antes.etiquetas.map((e) => e.texto));
        const nuevas = new Set(ahora.etiquetas.map((e) => e.texto));
        const propias = tarjeta.etiquetas.filter(
          (e) => !deAntes.has(e.texto) && !nuevas.has(e.texto),
        );
        tarjeta.etiquetas = [
          ...ahora.etiquetas,
          ...propias.map((e) => ({ texto: e.texto, color: e.color })),
        ];
      }
      if (cambio('asignados')) {
        const propios = tarjeta.asignados.filter(
          (a) => !antes.asignados.includes(a.toString()) && !ahora.asignados.includes(a.toString()),
        );
        tarjeta.asignados = [...plantilla.asignados, ...propios];
      }
      if (cambio('checklist')) {
        const hechos = new Set(tarjeta.checklist.filter((i) => i.completado).map((i) => i.texto));
        const propios = tarjeta.checklist.filter(
          (i) => !antes.checklist.includes(i.texto) && !ahora.checklist.includes(i.texto),
        );
        tarjeta.checklist = [
          ...ahora.checklist.map((texto) => ({ texto, completado: hechos.has(texto) })),
          ...propios.map((i) => ({ texto: i.texto, completado: i.completado })),
        ];
      }
      if (cambio('fechas')) {
        const { fechaDesde, fechaHasta } = fechasDeLaTarjeta(plantilla, tarjeta.periodo);
        tarjeta.fechaDesde = fechaDesde;
        tarjeta.fechaHasta = fechaHasta;
      }
      await tarjeta.save();
    }
  }

  /**
   * Crea la tarjeta de `periodo` de cada tarea automática activa a la que le toque ese mes y
   * todavía no la tenga. `diaDelMes` deja para más adelante las que se crean otro día.
   */
  async generar(
    periodo: string = hoyEnArgentina().periodo,
    diaDelMes?: number,
    filtro: FilterQuery<TareaAutomaticaDocument> = {},
  ): Promise<number> {
    const plantillas = await this.plantillaModel
      .find({ ...filtro, pausada: { $ne: true }, periodosGenerados: { $ne: periodo } })
      .exec();
    let creadas = 0;

    for (const plantilla of plantillas) {
      if (!tocaEnElPeriodo(plantilla, periodo)) continue;
      if (diaDelMes !== undefined && diaDelMes < (plantilla.diaInicio ?? 1)) continue;

      const posicion = await this.tareaModel
        .countDocuments({ estudioId: plantilla.estudioId, estado: EstadoTarea.PENDIENTE })
        .exec();
      const tarjeta = await this.tareaModel.create({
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
      // Del más viejo al más nuevo: la última imagen queda de portada, igual que en el tablero.
      const adjuntos = await this.adjuntoModel
        .find({ tareaId: plantilla._id, estudioId: plantilla.estudioId })
        .sort({ createdAt: 1 })
        .exec();
      for (const adjunto of adjuntos) await this.copiarAdjunto(adjunto, tarjeta);
      await this.plantillaModel
        .updateOne({ _id: plantilla._id }, { $addToSet: { periodosGenerados: periodo } })
        .exec();
      creadas += 1;
    }
    return creadas;
  }

  /**
   * Todos los días apenas empieza el día (00:01, hora de Argentina): el día 1 crea las del mes;
   * el resto de los días, las que falten.
   */
  @Cron('1 0 * * *', { timeZone: 'America/Argentina/Buenos_Aires' })
  async generarCron(): Promise<void> {
    const hoy = hoyEnArgentina();
    const creadas = await this.generar(hoy.periodo, hoy.dia);
    this.logger.log(`Tareas automáticas: creadas=${creadas}`);
  }
}
