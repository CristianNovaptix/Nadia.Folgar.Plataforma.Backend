import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Cliente, ClienteDocument } from '../clientes/schemas/cliente.schema';
import { GuardarMesPercepcionesArbaDto } from './dto/percepciones-arba.dto';
import {
  PercepcionesArbaMes,
  PercepcionesArbaMesDocument,
} from './schemas/percepciones-arba.schema';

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
  ) {}

  /**
   * El mes guardado y las alícuotas que se usaron por última vez para cada
   * comprador en meses anteriores (para sugerirlas: el padrón cambia poco).
   */
  async findMes(clienteId: string, periodo: string, cuit: string, estudioId: Types.ObjectId) {
    const cliente = await this.findCliente(clienteId, estudioId);
    this.validar(periodo, cuit);
    const [mes, anteriores] = await Promise.all([
      this.mesModel.findOne({ estudioId, clienteId: cliente._id, cuit, periodo }).exec(),
      this.mesModel
        .find(
          { estudioId, clienteId: cliente._id, cuit, periodo: { $lt: periodo } },
          { alicuotas: 1, periodo: 1 },
        )
        .sort({ periodo: 1 })
        .lean()
        .exec(),
    ]);
    const alicuotasAnteriores: Record<string, number> = {};
    for (const m of anteriores) Object.assign(alicuotasAnteriores, m.alicuotas ?? {});
    return { mes, alicuotasAnteriores };
  }

  async guardarMes(
    clienteId: string,
    periodo: string,
    dto: GuardarMesPercepcionesArbaDto,
    estudioId: Types.ObjectId,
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
