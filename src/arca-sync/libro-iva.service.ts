import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Cliente, ClienteDocument } from '../clientes/schemas/cliente.schema';
import { SecretCipherService } from '../common/crypto/secret-cipher.service';
import { ArcaSyncService } from './arca-sync.service';
import { ARCA_PORTAL_PORT, ArcaLibroIva, ArcaPortalPort } from './ports/arca-portal.port';

const PERIODO = /^\d{4}-(0[1-9]|1[0-2])$/;
/** Cuánto se guarda en memoria un resultado ya terminado. */
const GUARDADO_MS = 30 * 60 * 1000;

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
  ) {}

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
    const credenciales = {
      cuit: usuario.replace(/\D/g, ''),
      password: this.secretCipher.decrypt(passwordCifrada),
    };
    this.pedidos.set(clave, { estado: 'en_curso' });
    void this.arcaSync
      .esperarEnCurso(clienteId)
      .then(() => this.arcaPortal.descargarLibroIva(credenciales, cuit, periodo))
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
