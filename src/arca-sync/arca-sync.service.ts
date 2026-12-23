import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Model, Types } from 'mongoose';
import { Cliente, ClienteDocument } from '../clientes/schemas/cliente.schema';
import { SecretCipherService } from '../common/crypto/secret-cipher.service';
import {
  ARCA_DATOS_VACIOS,
  ARCA_PORTAL_PORT,
  ArcaContribuyente,
  ArcaDatos,
  ArcaPortalPort,
} from './ports/arca-portal.port';
import {
  ArcaSincronizacion,
  ArcaSincronizacionDocument,
  ArcaSincronizacionEstado,
} from './schemas/arca-sincronizacion.schema';

export interface ClienteArcaResumen {
  clienteId: string;
  nombre: string;
  cuit: string;
  usuario: string;
  estado: ArcaSincronizacionEstado | 'nunca';
  ultimaSincronizacion?: Date;
  ultimoIntento?: Date;
  ultimoError?: string;
  /**
   * ARCA no dejó entrar con el usuario y la clave cargados en la ficha: no tiene sentido
   * reintentar hasta que se corrijan (la pantalla lo avisa y lleva a la ficha).
   */
  claveRechazada: boolean;
  /** El propio cliente primero y después las personas que representa en ARCA. */
  contribuyentes: ArcaContribuyente[];
  datosPorCuit: Record<string, ArcaDatos>;
}

/**
 * Cliente cuyas ventas y compras no se pueden bajar de ARCA, con qué hay que corregir.
 * Solo para la Contadora (rol `admin`).
 */
export interface AlertaSincronizacionArca {
  clienteId: string;
  nombre: string;
  cuit: string;
  /** Usuario de ARCA cargado en la ficha (puede ser el de quien lo representa). */
  usuario: string;
  motivo: 'sin_clave' | 'clave_rechazada' | 'sin_relacion' | 'sin_comprobantes';
  detalle: string;
  ultimoIntento?: Date;
}

/**
 * El último error es del ingreso a ARCA (CUIT o clave fiscal rechazados) y ARCA dijo por
 * qué. Sin detalle puede ser que ARCA tardó en abrir el portal: eso no cuenta como rechazo.
 */
export function esClaveRechazada(ultimoError?: string): boolean {
  return (
    /^ARCA (rechazó el CUIT|no aceptó la clave fiscal): /.test(ultimoError ?? '') &&
    !/: sin detalle$/.test(ultimoError ?? '')
  );
}

/**
 * Clientes activos con usuario y contraseña de ARCA cargados. `$ne: false` y no
 * `true`: hay clientes cargados antes de que existiera el campo `activo` que no lo
 * tienen guardado, y el resto de la plataforma los trata como activos.
 */
const FILTRO_CON_ARCA = {
  activo: { $ne: false },
  'credencialesArca.usuario': { $exists: true, $ne: '' },
  'credencialesArca.passwordCifrada': { $exists: true, $ne: '' },
};

@Injectable()
export class ArcaSyncService {
  private readonly logger = new Logger(ArcaSyncService.name);
  /** Clientes con una sincronización en curso, para no abrir dos navegadores contra el mismo. */
  /** Sincronizaciones en curso por cliente: un segundo pedido espera la misma en vez de abrir otra. */
  private readonly enCurso = new Map<string, Promise<ArcaSincronizacionDocument>>();
  /** La actualización de todos los clientes de esta noche, mientras corre. */
  private nocturna: Promise<void> | null = null;

  constructor(
    @InjectModel(Cliente.name) private readonly clienteModel: Model<ClienteDocument>,
    @InjectModel(ArcaSincronizacion.name)
    private readonly sincronizacionModel: Model<ArcaSincronizacionDocument>,
    @Inject(ARCA_PORTAL_PORT) private readonly arcaPortal: ArcaPortalPort,
    private readonly secretCipher: SecretCipherService,
  ) {}

  async findAll(estudioId: Types.ObjectId): Promise<ClienteArcaResumen[]> {
    const [clientes, sincronizaciones] = await Promise.all([
      this.clienteModel
        .find({ ...FILTRO_CON_ARCA, estudioId })
        .sort({ nombre: 1 })
        .exec(),
      this.sincronizacionModel.find({ estudioId }).exec(),
    ]);
    const porCliente = new Map(sincronizaciones.map((s) => [s.clienteId.toString(), s]));
    return clientes.map((cliente) =>
      this.toResumen(cliente, porCliente.get(cliente._id.toString())),
    );
  }

  async findOne(clienteId: string, estudioId: Types.ObjectId): Promise<ClienteArcaResumen> {
    const cliente = await this.findClienteConArca(clienteId, estudioId);
    const sincronizacion = await this.sincronizacionModel
      .findOne({ estudioId, clienteId: cliente._id })
      .exec();
    return this.toResumen(cliente, sincronizacion ?? undefined);
  }

  async sincronizarCliente(
    clienteId: string,
    estudioId: Types.ObjectId,
  ): Promise<ClienteArcaResumen> {
    const cliente = await this.findClienteConArca(clienteId, estudioId);
    const sincronizacion = await this.sincronizar(cliente);
    return this.toResumen(cliente, sincronizacion);
  }

  /**
   * Sincronización automática diaria (12 de la noche, al empezar el día, hora de Argentina)
   * de todos los clientes con clave fiscal de ARCA, para que al abrir uno ya estén sus
   * datos guardados.
   */
  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT, { timeZone: 'America/Argentina/Buenos_Aires' })
  async sincronizarTodos(): Promise<void> {
    this.nocturna = this.sincronizarCadaCliente().finally(() => (this.nocturna = null));
    await this.nocturna;
  }

  /** Espera a que termine la actualización de la noche (no falla aunque ella falle). */
  async esperarNocturna(): Promise<void> {
    await this.nocturna?.catch(() => undefined);
  }

  private async sincronizarCadaCliente(): Promise<void> {
    const clientes = await this.clienteModel.find(FILTRO_CON_ARCA).exec();
    let errores = 0;
    // De a uno a la vez: cada uno abre un navegador y no conviene saturar a ARCA.
    for (const cliente of clientes) {
      if (this.enCurso.has(cliente._id.toString())) continue;
      const resultado = await this.sincronizar(cliente);
      if (resultado.estado === ArcaSincronizacionEstado.ERROR) errores += 1;
    }
    this.logger.log(`sincronizarTodos: clientes=${clientes.length} errores=${errores}`);
  }

  /**
   * Clientes activos con CUIT cuyas ventas y compras de "Mis Comprobantes" no se
   * pudieron bajar: sin clave fiscal, clave rechazada, la clave no los representa o
   * falta habilitar Mis Comprobantes en el Administrador de Relaciones. Un cliente
   * sin clave propia no alerta si otro cliente ya lo trae como representado.
   */
  async alertas(estudioId: Types.ObjectId): Promise<AlertaSincronizacionArca[]> {
    const [clientes, sincronizaciones] = await Promise.all([
      this.clienteModel
        .find({ estudioId, activo: { $ne: false }, cuit: { $exists: true, $ne: '' } })
        .select('nombre cuit credencialesArca.usuario credencialesArca.passwordCifrada')
        .sort({ nombre: 1 })
        .lean()
        .exec(),
      // Solo lo necesario de cada CUIT: si trajo comprobantes y la nota de ARCA.
      this.sincronizacionModel
        .aggregate<{
          clienteId: Types.ObjectId;
          estado: ArcaSincronizacionEstado;
          ultimoError?: string;
          ultimoIntento?: Date;
          porCuit: { k: string; comprobantes: boolean; nota?: string }[];
        }>([
          { $match: { estudioId } },
          {
            $project: {
              clienteId: 1,
              estado: 1,
              ultimoError: 1,
              ultimoIntento: 1,
              porCuit: {
                $map: {
                  input: { $objectToArray: { $ifNull: ['$datosPorCuit', {}] } },
                  as: 'd',
                  in: {
                    k: '$$d.k',
                    comprobantes: { $isArray: '$$d.v.comprobantes' },
                    nota: '$$d.v.notas.comprobantes',
                  },
                },
              },
            },
          },
        ])
        .exec(),
    ]);
    const porCliente = new Map(sincronizaciones.map((s) => [s.clienteId.toString(), s]));
    const conComprobantes = new Set(
      sincronizaciones.flatMap((s) => s.porCuit.filter((d) => d.comprobantes).map((d) => d.k)),
    );

    const alertas: AlertaSincronizacionArca[] = [];
    for (const cliente of clientes) {
      const cuit = (cliente.cuit ?? '').replace(/\D/g, '');
      if (cuit.length !== 11) continue;
      const usuario = cliente.credencialesArca?.usuario ?? '';
      const base = {
        clienteId: cliente._id.toString(),
        nombre: cliente.nombre,
        cuit: cliente.cuit,
        usuario,
      };
      const tieneClave = Boolean(usuario && cliente.credencialesArca?.passwordCifrada);
      const sync = porCliente.get(cliente._id.toString());
      if (!tieneClave) {
        if (!conComprobantes.has(cuit)) {
          alertas.push({
            ...base,
            motivo: 'sin_clave',
            detalle: 'No tiene la clave fiscal de ARCA cargada en su ficha.',
          });
        }
        continue;
      }
      // Todavía no se sincronizó (se hace sola a la noche): no hay nada que corregir aún.
      if (!sync || sync.estado === ArcaSincronizacionEstado.SINCRONIZANDO) continue;
      const alerta = { ...base, ultimoIntento: sync.ultimoIntento };
      if (sync.estado === ArcaSincronizacionEstado.ERROR) {
        alertas.push({
          ...alerta,
          motivo: 'clave_rechazada',
          detalle: `No se pudo entrar a ARCA con el usuario ${usuario}: ${sync.ultimoError ?? 'error desconocido'}. Revisá la clave fiscal.`,
        });
        continue;
      }
      const datos = sync.porCuit.find((d) => d.k === cuit);
      if (!datos) {
        alertas.push({
          ...alerta,
          motivo: 'sin_relacion',
          detalle:
            `La clave fiscal de ${usuario} no representa al CUIT ${cliente.cuit}. ` +
            'Hay que asignar la relación en el Administrador de Relaciones de ARCA.',
        });
      } else if (!datos.comprobantes) {
        alertas.push({
          ...alerta,
          motivo: 'sin_comprobantes',
          detalle:
            datos.nota ??
            `No se pudieron bajar las ventas y compras de "Mis Comprobantes" del CUIT ${cliente.cuit}.`,
        });
      }
    }
    return alertas;
  }

  /** Espera a que termine la sincronización en curso de ese cliente: dos entradas a la vez se pisan la sesión. */
  async esperarEnCurso(clienteId: string): Promise<void> {
    await this.enCurso.get(clienteId)?.catch(() => undefined);
  }

  private sincronizar(cliente: ClienteDocument): Promise<ArcaSincronizacionDocument> {
    const id = cliente._id.toString();
    const enCurso = this.enCurso.get(id);
    if (enCurso) return enCurso;
    const sincronizacion = this.sincronizarAhora(cliente).finally(() => this.enCurso.delete(id));
    this.enCurso.set(id, sincronizacion);
    return sincronizacion;
  }

  private async sincronizarAhora(cliente: ClienteDocument): Promise<ArcaSincronizacionDocument> {
    const id = cliente._id.toString();
    const filtro = { estudioId: cliente.estudioId, clienteId: cliente._id };
    await this.sincronizacionModel
      .updateOne(
        filtro,
        { $set: { estado: ArcaSincronizacionEstado.SINCRONIZANDO, ultimoIntento: new Date() } },
        { upsert: true },
      )
      .exec();

    let update: Partial<ArcaSincronizacion>;
    try {
      const { contribuyentes, datosPorCuit } = await this.arcaPortal.sincronizar({
        cuit: cliente.credencialesArca!.usuario!.replace(/\D/g, ''),
        password: this.secretCipher.decrypt(cliente.credencialesArca!.passwordCifrada!),
      });
      update = {
        estado: ArcaSincronizacionEstado.OK,
        ultimaSincronizacion: new Date(),
        ultimoError: undefined,
        contribuyentes,
        datosPorCuit,
      };
    } catch (error) {
      const mensaje = error instanceof Error ? error.message : 'error desconocido';
      this.logger.warn(`No se pudo sincronizar con ARCA el cliente ${id}: ${mensaje}`);
      update = { estado: ArcaSincronizacionEstado.ERROR, ultimoError: mensaje };
    }

    const { ultimoError, ...set } = update;
    return (await this.sincronizacionModel
      .findOneAndUpdate(
        filtro,
        ultimoError ? { $set: { ...set, ultimoError } } : { $set: set, $unset: { ultimoError: 1 } },
        { new: true, upsert: true },
      )
      .exec())!;
  }

  private async findClienteConArca(
    clienteId: string,
    estudioId: Types.ObjectId,
  ): Promise<ClienteDocument> {
    if (!Types.ObjectId.isValid(clienteId)) {
      throw new NotFoundException('Cliente no encontrado');
    }
    const cliente = await this.clienteModel
      .findOne({ ...FILTRO_CON_ARCA, _id: clienteId, estudioId })
      .exec();
    if (!cliente) {
      throw new NotFoundException('Cliente no encontrado o sin credenciales de ARCA cargadas');
    }
    return cliente;
  }

  private toResumen(
    cliente: ClienteDocument,
    sync?: ArcaSincronizacionDocument,
  ): ClienteArcaResumen {
    const cuitPropio = (cliente.credencialesArca?.usuario ?? cliente.cuit ?? '').replace(/\D/g, '');
    const fichaEditada = (cliente as { updatedAt?: Date }).updatedAt;
    return {
      clienteId: cliente._id.toString(),
      nombre: cliente.nombre,
      cuit: cliente.cuit,
      usuario: cliente.credencialesArca?.usuario ?? '',
      // Una sincronización guardada antes de separar los datos por CUIT se trata como
      // "nunca": así la pantalla la vuelve a traer sola al abrir el cliente.
      estado:
        sync && (sync.datosPorCuit || sync.estado !== ArcaSincronizacionEstado.OK)
          ? sync.estado
          : 'nunca',
      ultimaSincronizacion: sync?.ultimaSincronizacion,
      ultimoIntento: sync?.ultimoIntento,
      ultimoError: sync?.ultimoError,
      // Si la ficha se tocó después del intento fallido, puede que ya esté corregida: deja de
      // contar como rechazada y la pantalla vuelve a intentar sola al abrir el cliente.
      claveRechazada:
        sync?.estado === ArcaSincronizacionEstado.ERROR &&
        esClaveRechazada(sync.ultimoError) &&
        !(fichaEditada && sync.ultimoIntento && fichaEditada > sync.ultimoIntento),
      contribuyentes: sync?.contribuyentes?.length
        ? sync.contribuyentes
        : [{ cuit: cuitPropio, nombre: cliente.nombre }],
      datosPorCuit: Object.fromEntries(
        Object.entries(sync?.datosPorCuit ?? {}).map(([cuit, datos]) => [
          cuit,
          { ...ARCA_DATOS_VACIOS, ...datos },
        ]),
      ),
    };
  }
}
