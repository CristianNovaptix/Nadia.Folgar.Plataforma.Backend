import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Cliente, ClienteDocument } from '../clientes/schemas/cliente.schema';
import { GuardarFormaIvaCatedralDto, GuardarMesIvaCatedralDto } from './dto/iva-catedral.dto';
import {
  IvaCatedralForma,
  IvaCatedralFormaDocument,
  IvaCatedralLibro,
  IvaCatedralLibroDocument,
  IvaCatedralMes,
  IvaCatedralMesDocument,
} from './schemas/iva-catedral.schema';

const PERIODO = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * Pestaña "IVA para Catedral" de ARCA: guarda la forma de armar el archivo de
 * cada cliente y los comprobantes de cada mes que el usuario corrigió o subió.
 * El archivo en sí lo arma el Frontend.
 */
@Injectable()
export class IvaCatedralService {
  constructor(
    @InjectModel(Cliente.name) private readonly clienteModel: Model<ClienteDocument>,
    @InjectModel(IvaCatedralForma.name)
    private readonly formaModel: Model<IvaCatedralFormaDocument>,
    @InjectModel(IvaCatedralMes.name) private readonly mesModel: Model<IvaCatedralMesDocument>,
    @InjectModel(IvaCatedralLibro.name)
    private readonly libroModel: Model<IvaCatedralLibroDocument>,
  ) {}

  async findMes(
    clienteId: string,
    periodo: string,
    cuit: string | undefined,
    estudioId: Types.ObjectId,
  ) {
    const cliente = await this.findCliente(clienteId, estudioId);
    this.validarPeriodo(periodo);
    const filtro = { estudioId, clienteId: cliente._id, cuit, periodo };
    const [forma, mes, libro] = await Promise.all([
      this.formaModel.findOne({ estudioId, clienteId: cliente._id }).exec(),
      cuit ? this.mesModel.findOne(filtro).exec() : null,
      // El Libro IVA que ARCA entregó la última vez (de noche o desde la pantalla).
      cuit
        ? this.libroModel.findOne(filtro).select('compras ventas presentado traidoEn').lean().exec()
        : null,
    ]);
    return { forma, mes, libro };
  }

  async guardarForma(
    clienteId: string,
    dto: GuardarFormaIvaCatedralDto,
    estudioId: Types.ObjectId,
  ) {
    const cliente = await this.findCliente(clienteId, estudioId);
    return this.formaModel
      .findOneAndUpdate(
        { estudioId, clienteId: cliente._id },
        { $set: { ...dto, columnasEnCero: [...new Set(dto.columnasEnCero)] } },
        { new: true, upsert: true, setDefaultsOnInsert: true },
      )
      .exec();
  }

  async guardarMes(
    clienteId: string,
    periodo: string,
    dto: GuardarMesIvaCatedralDto,
    estudioId: Types.ObjectId,
  ) {
    const cliente = await this.findCliente(clienteId, estudioId);
    this.validarPeriodo(periodo);
    const cambios: Partial<IvaCatedralMes> = {};
    if (dto.compras) cambios.compras = dto.compras;
    if (dto.ventas) cambios.ventas = dto.ventas;
    if (typeof dto.presentado === 'string') cambios.presentado = dto.presentado;
    return this.mesModel
      .findOneAndUpdate(
        { estudioId, clienteId: cliente._id, cuit: dto.cuit, periodo },
        dto.presentado === null ? { $set: cambios, $unset: { presentado: '' } } : { $set: cambios },
        { new: true, upsert: true },
      )
      .exec();
  }

  /** "Volver a lo de ARCA": descarta lo corregido o subido de ese mes. */
  async descartarMes(
    clienteId: string,
    periodo: string,
    cuit: string,
    estudioId: Types.ObjectId,
  ): Promise<void> {
    const cliente = await this.findCliente(clienteId, estudioId);
    await this.mesModel.deleteOne({ estudioId, clienteId: cliente._id, cuit, periodo }).exec();
  }

  private validarPeriodo(periodo: string): void {
    if (!PERIODO.test(periodo)) throw new BadRequestException('El mes no es válido.');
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
