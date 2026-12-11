import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Cliente, ClienteDocument } from '../clientes/schemas/cliente.schema';
import {
  GuardarFacturasPaginaDto,
  GuardarMesPercepcionesArbaDto,
  LeerPaginaPercepcionesArbaDto,
} from './dto/percepciones-arba.dto';
import {
  PercepcionesArbaMes,
  PercepcionesArbaMesDocument,
} from './schemas/percepciones-arba.schema';
import {
  FacturaLeida,
  PercepcionesArbaPagina,
  PercepcionesArbaPaginaDocument,
} from './schemas/percepciones-arba-pagina.schema';
import { PercepcionesArbaLectorService } from './percepciones-arba-lector.service';

const PERIODO = /^\d{4}-(0[1-9]|1[0-2])$/;
const CUIT = /^\d{11}$/;

/**
 * Pestaña "Percepciones ARBA" de ARCA: guarda por mes las alícuotas del padrón
 * de cada comprador y las correcciones de la colaboradora. El lote para ARBA lo
 * arma el Frontend.
 */
@Injectable()
export class PercepcionesArbaService {
  constructor(
    @InjectModel(Cliente.name) private readonly clienteModel: Model<ClienteDocument>,
    @InjectModel(PercepcionesArbaMes.name)
    private readonly mesModel: Model<PercepcionesArbaMesDocument>,
    @InjectModel(PercepcionesArbaPagina.name)
    private readonly paginaModel: Model<PercepcionesArbaPaginaDocument>,
    private readonly lector: PercepcionesArbaLectorService,
  ) {}

  /**
   * Los meses trabajados de un agente, del más nuevo al más viejo: con facturas subidas,
   * datos guardados o lote confirmado. Para el listado de la pestaña.
   */
  async listarMeses(clienteId: string, cuit: string, estudioId: Types.ObjectId) {
    const cliente = await this.findCliente(clienteId, estudioId);
    if (!CUIT.test(cuit ?? '')) throw new BadRequestException('El CUIT no es válido.');
    const filtro = { estudioId, clienteId: cliente._id, cuit };
    const [meses, paginas] = await Promise.all([
      this.mesModel
        .find(filtro, { periodo: 1, confirmacion: 1, updatedAt: 1, ventas: 1 })
        .lean()
        .exec(),
      this.paginaModel
        .aggregate<{
          _id: string;
          archivos: string[];
          paginas: number;
          conError: number;
          comprobantes: number;
          actualizado: Date;
        }>([
          { $match: filtro },
          {
            $group: {
              _id: '$periodo',
              archivos: { $addToSet: '$archivo' },
              paginas: { $sum: 1 },
              conError: { $sum: { $cond: [{ $ifNull: ['$error', false] }, 1, 0] } },
              comprobantes: { $sum: { $size: { $ifNull: ['$facturas', []] } } },
              actualizado: { $max: '$updatedAt' },
            },
          },
        ])
        .exec(),
    ]);
    const porPeriodo = new Map<string, Record<string, unknown>>();
    for (const p of paginas) {
      porPeriodo.set(p._id, {
        periodo: p._id,
        archivos: p.archivos.length,
        paginas: p.paginas,
        paginasConError: p.conError,
        comprobantesLeidos: p.comprobantes,
        actualizado: p.actualizado,
      });
    }
    for (const m of meses as unknown as Array<{
      periodo: string;
      updatedAt: Date;
      ventas?: unknown;
      confirmacion?: unknown;
    }>) {
      const fila: Record<string, unknown> = porPeriodo.get(m.periodo) ?? {
        periodo: m.periodo,
        archivos: 0,
        paginas: 0,
        paginasConError: 0,
        comprobantesLeidos: 0,
      };
      const actualizado = fila.actualizado as Date | undefined;
      porPeriodo.set(m.periodo, {
        ...fila,
        csvSubido: Boolean(m.ventas),
        confirmacion: m.confirmacion ?? null,
        actualizado: actualizado && actualizado > m.updatedAt ? actualizado : m.updatedAt,
      });
    }
    return [...porPeriodo.values()].sort((a, b) =>
      String(b.periodo).localeCompare(String(a.periodo)),
    );
  }

  /**
   * El mes guardado y las alícuotas que se usaron por última vez para cada
   * comprador en meses anteriores (para sugerirlas: el padrón cambia poco).
   */
  async findMes(clienteId: string, periodo: string, cuit: string, estudioId: Types.ObjectId) {
    const cliente = await this.findCliente(clienteId, estudioId);
    this.validar(periodo, cuit);
    const [mes, anteriores, paginas] = await Promise.all([
      this.mesModel.findOne({ estudioId, clienteId: cliente._id, cuit, periodo }).exec(),
      this.mesModel
        .find(
          { estudioId, clienteId: cliente._id, cuit, periodo: { $lt: periodo } },
          { alicuotas: 1, periodo: 1 },
        )
        .sort({ periodo: 1 })
        .lean()
        .exec(),
      this.paginaModel
        .find({ estudioId, clienteId: cliente._id, cuit, periodo })
        .sort({ createdAt: 1, pagina: 1 })
        .exec(),
    ]);
    const alicuotasAnteriores: Record<string, number> = {};
    for (const m of anteriores) Object.assign(alicuotasAnteriores, m.alicuotas ?? {});
    return { mes, alicuotasAnteriores, paginas };
  }

  /**
   * Guarda una página de las facturas del mes y la lee con IA. Si la IA falla,
   * la página queda guardada con el error para volver a intentarlo.
   */
  async leerPagina(
    clienteId: string,
    periodo: string,
    dto: LeerPaginaPercepcionesArbaDto,
    estudioId: Types.ObjectId,
  ) {
    const cliente = await this.findCliente(clienteId, estudioId);
    this.validar(periodo, dto.cuit);
    const filtro = {
      estudioId,
      clienteId: cliente._id,
      cuit: dto.cuit,
      periodo,
      archivo: dto.archivo,
      pagina: dto.pagina,
    };
    const pagina = await this.paginaModel
      .findOneAndUpdate(
        filtro,
        { $set: { imagen: dto.imagen, facturas: [] }, $unset: { error: '' } },
        { new: true, upsert: true, setDefaultsOnInsert: true },
      )
      .exec();
    return this.leer(pagina, dto.imagen, estudioId);
  }

  async volverALeer(clienteId: string, paginaId: string, estudioId: Types.ObjectId) {
    const pagina = await this.findPagina(clienteId, paginaId, estudioId, true);
    return this.leer(pagina, pagina.imagen, estudioId);
  }

  /** Correcciones de la colaboradora a lo que leyó la IA en una página. */
  async guardarFacturas(
    clienteId: string,
    paginaId: string,
    dto: GuardarFacturasPaginaDto,
    estudioId: Types.ObjectId,
  ) {
    const pagina = await this.findPagina(clienteId, paginaId, estudioId);
    pagina.facturas = dto.facturas as unknown as FacturaLeida[];
    pagina.markModified('facturas');
    await pagina.save();
    return pagina;
  }

  async imagenPagina(clienteId: string, paginaId: string, estudioId: Types.ObjectId) {
    const pagina = await this.findPagina(clienteId, paginaId, estudioId, true);
    return { imagen: pagina.imagen };
  }

  /** Borra todas las páginas de un archivo subido. */
  async borrarArchivo(
    clienteId: string,
    periodo: string,
    cuit: string,
    archivo: string,
    estudioId: Types.ObjectId,
  ) {
    const cliente = await this.findCliente(clienteId, estudioId);
    this.validar(periodo, cuit);
    const { deletedCount } = await this.paginaModel
      .deleteMany({ estudioId, clienteId: cliente._id, cuit, periodo, archivo })
      .exec();
    return { borradas: deletedCount };
  }

  private async leer(
    pagina: PercepcionesArbaPaginaDocument,
    imagen: string,
    estudioId: Types.ObjectId,
  ) {
    try {
      pagina.facturas = await this.lector.leer(imagen, estudioId);
      pagina.error = undefined;
    } catch (error) {
      pagina.facturas = [];
      pagina.error = error instanceof Error ? error.message : 'No se pudo leer la página.';
    }
    await pagina.save();
    const resto: Partial<PercepcionesArbaPagina> = pagina.toObject();
    delete resto.imagen;
    return resto;
  }

  private async findPagina(
    clienteId: string,
    paginaId: string,
    estudioId: Types.ObjectId,
    conImagen = false,
  ): Promise<PercepcionesArbaPaginaDocument> {
    const cliente = await this.findCliente(clienteId, estudioId);
    if (!Types.ObjectId.isValid(paginaId)) throw new NotFoundException('Página no encontrada');
    const consulta = this.paginaModel.findOne({ _id: paginaId, estudioId, clienteId: cliente._id });
    const pagina = await (conImagen ? consulta.select('+imagen') : consulta).exec();
    if (!pagina) throw new NotFoundException('Página no encontrada');
    return pagina;
  }

  async guardarMes(
    clienteId: string,
    periodo: string,
    dto: GuardarMesPercepcionesArbaDto,
    estudioId: Types.ObjectId,
    usuario?: { userId: string; email: string },
  ) {
    const cliente = await this.findCliente(clienteId, estudioId);
    this.validar(periodo, dto.cuit);
    const set: Record<string, unknown> = {};
    const unset: Record<string, ''> = {};
    if (dto.alicuotas) {
      for (const [cuit, alicuota] of Object.entries(dto.alicuotas)) {
        if (!CUIT.test(cuit) || typeof alicuota !== 'number' || !(alicuota > 0) || alicuota > 20) {
          throw new BadRequestException(`Alícuota no válida para ${cuit}.`);
        }
      }
      set.alicuotas = dto.alicuotas;
    }
    if (dto.ventas === null) unset.ventas = '';
    else if (dto.ventas) set.ventas = dto.ventas;
    if (dto.ediciones) set.ediciones = dto.ediciones;
    if (dto.confirmacion === null) unset.confirmacion = '';
    else if (dto.confirmacion) {
      set.confirmacion = {
        ...dto.confirmacion,
        usuarioId: usuario?.userId ?? '',
        usuario: usuario?.email ?? '',
        fecha: new Date(),
      };
    }
    return this.mesModel
      .findOneAndUpdate(
        { estudioId, clienteId: cliente._id, cuit: dto.cuit, periodo },
        { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
        { new: true, upsert: true, setDefaultsOnInsert: true },
      )
      .exec();
  }

  private validar(periodo: string, cuit: string): void {
    if (!PERIODO.test(periodo)) throw new BadRequestException('El mes no es válido.');
    if (!CUIT.test(cuit ?? '')) throw new BadRequestException('El CUIT no es válido.');
  }

  private async findCliente(
    clienteId: string,
    estudioId: Types.ObjectId,
  ): Promise<ClienteDocument> {
    if (!Types.ObjectId.isValid(clienteId)) throw new NotFoundException('Cliente no encontrado');
    const cliente = await this.clienteModel.findOne({ _id: clienteId, estudioId }).exec();
    if (!cliente) throw new NotFoundException('Cliente no encontrado');
    return cliente;
  }
}
