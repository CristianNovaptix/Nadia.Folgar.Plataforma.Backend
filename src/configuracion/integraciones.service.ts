import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { IntegracionIa, IntegracionIaDocument } from './schemas/integracion-ia.schema';
import { Estudio, EstudioDocument } from '../tenancy/schemas/estudio.schema';
import { ProveedorIA } from '../common/enums/proveedor-ia.enum';
import { ConectarIntegracionDto } from './dto/conectar-integracion.dto';
import { SecretCipherService } from '../common/crypto/secret-cipher.service';
import { ProveedorIaValidatorService } from './proveedor-ia-validator.service';

/** Forma que sale hacia el Frontend — nunca la key completa, solo el preview. */
export interface IntegracionMasked {
  proveedor: ProveedorIA;
  apiKeyPreview: string;
  modelo?: string;
  conectadoPor: Types.ObjectId;
  updatedAt: Date;
}

/** Credencial descifrada, de uso interno — solo la consume `AiProviderResolverService`, nunca sale de este módulo. */
export interface CredencialDescifrada {
  apiKey: string;
  modelo?: string;
}

/**
 * Conectar/desconectar proveedores de IA y elegir el motor por defecto del
 * estudio (Configuración → Integraciones). No hay OAuth real disponible para
 * OpenAI/Anthropic (verificado antes de construir esto) — el usuario pega la
 * key generada a mano en el panel del proveedor, y acá se valida contra el
 * proveedor real (`ProveedorIaValidatorService`) antes de cifrarla y
 * guardarla, para que el flujo sea confiable pese a no ser un clic único.
 */
export interface ConfigNotificaciones {
  anticipacionAvisoTareasHoras: number;
  avisarTareas: boolean;
  avisarSincronizacionArca: boolean;
  notificacionesApagadas: string[];
}

/** Los estudios anteriores a estas opciones no las tienen guardadas: valen "sí". */
const configNotificaciones = (
  estudio: Partial<ConfigNotificaciones> | null,
): ConfigNotificaciones => ({
  anticipacionAvisoTareasHoras: estudio?.anticipacionAvisoTareasHoras ?? 48,
  avisarTareas: estudio?.avisarTareas ?? true,
  avisarSincronizacionArca: estudio?.avisarSincronizacionArca ?? true,
  notificacionesApagadas: estudio?.notificacionesApagadas ?? [],
});

@Injectable()
export class IntegracionesService {
  private readonly logger = new Logger(IntegracionesService.name);

  constructor(
    @InjectModel(IntegracionIa.name)
    private readonly integracionModel: Model<IntegracionIaDocument>,
    @InjectModel(Estudio.name) private readonly estudioModel: Model<EstudioDocument>,
    private readonly secretCipher: SecretCipherService,
    private readonly validator: ProveedorIaValidatorService,
  ) {}

  async listar(
    estudioId: Types.ObjectId,
  ): Promise<{ integraciones: IntegracionMasked[]; motorIaPorDefecto?: ProveedorIA }> {
    const [integraciones, estudio] = await Promise.all([
      this.integracionModel.find({ estudioId }).exec(),
      this.estudioModel.findById(estudioId).exec(),
    ]);
    return {
      integraciones: integraciones.map((doc) => this.toMasked(doc)),
      motorIaPorDefecto: estudio?.motorIaPorDefecto,
    };
  }

  /** Valida la key contra el proveedor real antes de cifrarla y guardarla. Conectar de nuevo el mismo proveedor reemplaza la key anterior. */
  async conectar(
    estudioId: Types.ObjectId,
    userId: Types.ObjectId,
    dto: ConectarIntegracionDto,
  ): Promise<IntegracionMasked> {
    await this.validator.validar(dto.proveedor, dto.apiKey);

    const integracion = await this.integracionModel
      .findOneAndUpdate(
        { estudioId, proveedor: dto.proveedor },
        {
          apiKeyCifrada: this.secretCipher.encrypt(dto.apiKey),
          apiKeyPreview: `····${dto.apiKey.slice(-4)}`,
          modelo: dto.modelo,
          conectadoPor: userId,
          estudioId,
          proveedor: dto.proveedor,
        },
        { upsert: true, new: true },
      )
      .exec();

    return this.toMasked(integracion);
  }

  async desconectar(estudioId: Types.ObjectId, proveedor: ProveedorIA): Promise<void> {
    await this.integracionModel.deleteOne({ estudioId, proveedor }).exec();
  }

  /** Rechaza si el proveedor elegido no tiene una integración conectada — no tiene sentido elegir como default algo que no funciona. */
  async setMotorPorDefecto(
    estudioId: Types.ObjectId,
    proveedor: ProveedorIA,
  ): Promise<EstudioDocument> {
    const conectada = await this.integracionModel.findOne({ estudioId, proveedor }).exec();
    if (!conectada) {
      throw new BadRequestException(
        'Conectá esa integración en Configuración → Integraciones antes de elegirla como motor por defecto',
      );
    }

    const estudio = await this.estudioModel
      .findByIdAndUpdate(estudioId, { motorIaPorDefecto: proveedor }, { new: true })
      .exec();
    if (!estudio) {
      throw new NotFoundException('Estudio no encontrado');
    }
    return estudio;
  }

  async obtenerConfigNotificaciones(estudioId: Types.ObjectId): Promise<ConfigNotificaciones> {
    const estudio = await this.estudioModel.findById(estudioId).exec();
    return configNotificaciones(estudio);
  }

  /** Solo cambia lo que viene: un cliente viejo que manda solo la anticipación no apaga nada. */
  async actualizarConfigNotificaciones(
    estudioId: Types.ObjectId,
    cambios: Partial<ConfigNotificaciones>,
  ): Promise<ConfigNotificaciones> {
    const set = Object.fromEntries(Object.entries(cambios).filter(([, v]) => v !== undefined));
    const estudio = await this.estudioModel.findByIdAndUpdate(estudioId, set, { new: true }).exec();
    if (!estudio) {
      throw new NotFoundException('Estudio no encontrado');
    }
    return configNotificaciones(estudio);
  }

  /** Uso interno de `AiProviderResolverService` — nunca se expone vía controller. */
  async obtenerCredencialDescifrada(
    estudioId: Types.ObjectId,
    proveedor: ProveedorIA,
  ): Promise<CredencialDescifrada | null> {
    const integracion = await this.integracionModel.findOne({ estudioId, proveedor }).exec();
    if (!integracion) {
      return null;
    }
    try {
      return {
        apiKey: this.secretCipher.decrypt(integracion.apiKeyCifrada),
        modelo: integracion.modelo,
      };
    } catch (err) {
      // Key guardada con otra SECRETS_ENCRYPTION_KEY (se cambió en el .env): ya no se puede
      // descifrar. Sin esto el extracto fallaba con el mensaje crudo de Node ("Unsupported
      // state or unable to authenticate data"), que no dice qué hacer.
      this.logger.error(
        `No se pudo descifrar la API key de ${proveedor} del estudio ${estudioId.toString()}: ${(err as Error).message}`,
      );
      throw new Error(
        `La API key de ${proveedor} guardada en Configuración → Integraciones ya no se puede leer (cambió la clave de cifrado del servidor). Volvé a conectarla ahí.`,
      );
    }
  }

  private toMasked(doc: IntegracionIaDocument): IntegracionMasked {
    return {
      proveedor: doc.proveedor,
      apiKeyPreview: doc.apiKeyPreview,
      modelo: doc.modelo,
      conectadoPor: doc.conectadoPor,
      updatedAt: (doc as unknown as { updatedAt: Date }).updatedAt,
    };
  }
}
