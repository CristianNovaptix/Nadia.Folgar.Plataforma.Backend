import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { Model, Types } from 'mongoose';
import { Cliente, ClienteDocument } from '../clientes/schemas/cliente.schema';
import { SecretCipherService } from '../common/crypto/secret-cipher.service';
import { ArcaSyncService } from './arca-sync.service';
import { ARCA_PORTAL_PORT, ArcaLibroIva, ArcaPortalPort } from './ports/arca-portal.port';
import { IvaCatedralLibro, IvaCatedralLibroDocument } from './schemas/iva-catedral.schema';

const PERIODO = /^\d{4}-(0[1-9]|1[0-2])$/;
/** Cuánto se guarda en memoria un resultado ya terminado. */
const GUARDADO_MS = 30 * 60 * 1000;
const soloDigitos = (texto?: string) => (texto ?? '').replace(/\D/g, '');

/** El mes anterior al de hoy, en hora de Argentina ("AAAA-MM"). */
export function mesAnterior(hoy = new Date()): string {
  const [anio, mes] = hoy
    .toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' })
    .split('-')
    .map(Number);
  return mes === 1 ? `${anio - 1}-12` : `${anio}-${String(mes - 1).padStart(2, '0')}`;
}

export type EstadoLibroIva =
  | { estado: 'en_curso' }
  | { estado: 'error'; error: string }
  | ({ estado: 'listo' } & ArcaLibroIva);

/**
 * "Traer Libro IVA de ARCA" de la pestaña IVA Catedral: lo mismo que hacía el estudio a mano
 * en el Portal IVA. Entrar a ARCA tarda más que los 30 s que espera el hosting, así que el
 * pedido queda corriendo y la pantalla pregunta por el resultado.
 */
@Injectable()
export class LibroIvaService {
  private readonly logger = new Logger(LibroIvaService.name);
  private readonly pedidos = new Map<string, EstadoLibroIva>();

  constructor(
    @InjectModel(Cliente.name) private readonly clienteModel: Model<ClienteDocument>,
    @Inject(ARCA_PORTAL_PORT) private readonly arcaPortal: ArcaPortalPort,
    private readonly secretCipher: SecretCipherService,
    private readonly arcaSync: ArcaSyncService,
    @InjectModel(IvaCatedralLibro.name)
    private readonly libroModel: Model<IvaCatedralLibroDocument>,
  ) {}

  /**
   * Cada noche, después de la actualización de ARCA de todos los clientes, trae el Libro IVA del
   * mes anterior de cada uno y lo deja guardado: al abrir IVA Catedral ya está, sin espera (pedido
   * explícito; "día 1 y 11" se descartó porque el Libro IVA solo existe desde que el estudio empieza
   * la declaración). De a uno. Un mes que ya figura presentado no se vuelve a traer: no cambia.
   */
  @Cron('5 0 * * *', { timeZone: 'America/Argentina/Buenos_Aires' })
  async traerTodosDeNoche(): Promise<void> {
    await this.arcaSync.esperarNocturna();
    const periodo = mesAnterior();
    const clientes = await this.clienteModel
      .find({
        activo: { $ne: false },
        'credencialesArca.usuario': { $exists: true, $ne: '' },
        'credencialesArca.passwordCifrada': { $exists: true, $ne: '' },
      })
      .exec();
    let traidos = 0;
    let errores = 0;
    for (const cliente of clientes) {
      const propio = soloDigitos(cliente.cuit);
      const cuit = propio.length === 11 ? propio : soloDigitos(cliente.credencialesArca?.usuario);
      const clienteId = cliente._id.toString();
      const clave = this.clave(clienteId, periodo, cuit);
      if (this.pedidos.get(clave)?.estado === 'en_curso') continue;
      try {
        const ya = await this.libroModel
          .findOne({ estudioId: cliente.estudioId, clienteId: cliente._id, cuit, periodo })
          .select('presentado')
          .lean()
          .exec();
        if (ya?.presentado) continue;
        this.pedidos.set(clave, { estado: 'en_curso' });
        await this.traer(cliente, periodo, cuit);
        traidos += 1;
      } catch (error) {
        errores += 1;
        const mensaje = error instanceof Error ? error.message : 'error desconocido';
        this.logger.warn(`Libro IVA de noche ${periodo}, cliente ${clienteId}: ${mensaje}`);
      } finally {
        this.pedidos.delete(clave);
      }
    }
    this.logger.log(
      `traerTodosDeNoche ${periodo}: clientes=${clientes.length} traidos=${traidos} errores=${errores}`,
    );
  }

  /** Entra a ARCA, trae el Libro IVA y lo deja guardado. */
  private async traer(
    cliente: ClienteDocument,
    periodo: string,
    cuit: string,
  ): Promise<ArcaLibroIva> {
    const { usuario, passwordCifrada } = cliente.credencialesArca ?? {};
    if (!usuario || !passwordCifrada) {
      throw new BadRequestException('El cliente no tiene la clave fiscal de ARCA cargada.');
    }
    await this.arcaSync.esperarEnCurso(cliente._id.toString());
    const libro = await this.arcaPortal.descargarLibroIva(
      { cuit: soloDigitos(usuario), password: this.secretCipher.decrypt(passwordCifrada) },
      cuit,
      periodo,
    );
    // Si no se puede guardar, igual se entrega: quien lo pidió lo tiene en pantalla.
    await this.libroModel
      .updateOne(
        { estudioId: cliente.estudioId, clienteId: cliente._id, cuit, periodo },
        {
          $set: {
            compras: libro.compras,
            ventas: libro.ventas,
            presentado: libro.presentado ?? '',
            traidoEn: new Date(),
          },
        },
        { upsert: true },
      )
      .exec()
      .catch((error: Error) =>
        this.logger.warn(`No se pudo guardar el Libro IVA: ${error.message}`),
      );
    return libro;
  }

  async empezar(
    clienteId: string,
    periodo: string,
    cuit: string,
    estudioId: Types.ObjectId,
  ): Promise<EstadoLibroIva> {
    if (!PERIODO.test(periodo)) throw new BadRequestException('El mes no es válido.');
    const cliente = await this.findCliente(clienteId, estudioId);
    const clave = this.clave(clienteId, periodo, cuit);
    if (this.pedidos.get(clave)?.estado === 'en_curso') return { estado: 'en_curso' };

    const { usuario, passwordCifrada } = cliente.credencialesArca ?? {};
    if (!usuario || !passwordCifrada) {
      throw new BadRequestException('El cliente no tiene la clave fiscal de ARCA cargada.');
    }
    this.pedidos.set(clave, { estado: 'en_curso' });
    void this.traer(cliente, periodo, cuit)
      .then((libro): EstadoLibroIva => ({ estado: 'listo', ...libro }))
      .catch((error): EstadoLibroIva => {
        const mensaje = error instanceof Error ? error.message : 'error desconocido';
        this.logger.warn(`Libro IVA ${periodo} del cliente ${clienteId}: ${mensaje}`);
        return { estado: 'error', error: mensaje };
      })
      .then((resultado) => {
        this.pedidos.set(clave, resultado);
        setTimeout(() => {
          if (this.pedidos.get(clave) === resultado) this.pedidos.delete(clave);
        }, GUARDADO_MS).unref();
      });
    return { estado: 'en_curso' };
  }

  async estado(
    clienteId: string,
    periodo: string,
    cuit: string,
    estudioId: Types.ObjectId,
  ): Promise<EstadoLibroIva> {
    await this.findCliente(clienteId, estudioId);
    return (
      this.pedidos.get(this.clave(clienteId, periodo, cuit)) ?? {
        estado: 'error',
        error: 'La descarga se interrumpió. Volvé a intentarlo.',
      }
    );
  }

  private clave(clienteId: string, periodo: string, cuit: string): string {
    return `${clienteId}|${periodo}|${cuit}`;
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
