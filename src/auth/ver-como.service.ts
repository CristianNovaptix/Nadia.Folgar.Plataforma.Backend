import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Model, Types } from 'mongoose';
import { AuthenticatedUser } from '../common/types/authenticated-user';
import { User, UserDocument } from '../users/schemas/user.schema';
import { Role, RoleDocument } from '../roles/schemas/role.schema';
import { Cliente, ClienteDocument } from '../clientes/schemas/cliente.schema';
import { AuthService } from './auth.service';
import { VerComoDto } from './dto/ver-como.dto';
import { RegistroVerComo, RegistroVerComoDocument } from './schemas/registro-ver-como.schema';

const DURACION = '1h';

/**
 * "Cambiar de rol": la Contadora ve la plataforma como una colaboradora o un
 * cliente. El token que se emite es el de esa persona (mismos permisos y mismo
 * alcance de clientes) más `viendoComo`, que lo vuelve de solo lectura
 * (`JwtAuthGuard`). No lleva refresh token: se termina solo a la hora.
 */
@Injectable()
export class VerComoService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Role.name) private readonly roleModel: Model<RoleDocument>,
    @InjectModel(Cliente.name) private readonly clienteModel: Model<ClienteDocument>,
    @InjectModel(RegistroVerComo.name)
    private readonly registroModel: Model<RegistroVerComoDocument>,
    private readonly authService: AuthService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  async entrar(admin: AuthenticatedUser, dto: VerComoDto): Promise<{ accessToken: string }> {
    if (!admin.roles.includes('admin')) {
      throw new ForbiddenException('Solo la Contadora puede cambiar de rol');
    }
    const estudioId = new Types.ObjectId(admin.estudioId);
    const { contexto, nombre, sinAcceso } =
      dto.tipo === 'colaboradora'
        ? await this.colaboradora(dto.id, estudioId)
        : await this.cliente(dto.id, estudioId);

    await this.registroModel.create({
      estudioId,
      adminId: new Types.ObjectId(admin.userId),
      tipo: dto.tipo,
      personaId: new Types.ObjectId(dto.id),
      nombre,
    });

    const payload: AuthenticatedUser = {
      ...contexto,
      debeCambiarPassword: false,
      viendoComo: { adminId: admin.userId, tipo: dto.tipo, nombre, sinAcceso },
    };
    return {
      accessToken: this.jwtService.sign(payload as unknown as Record<string, unknown>, {
        secret: this.configService.get<string>('JWT_SECRET'),
        expiresIn: DURACION,
      }),
    };
  }

  private async colaboradora(id: string, estudioId: Types.ObjectId) {
    const user = await this.userModel
      .findOne({ _id: new Types.ObjectId(id), estudioId, eliminado: { $ne: true } })
      .populate('roleIds')
      .exec();
    if (!user || user.activo === false) {
      throw new NotFoundException('No se encontró esa colaboradora activa');
    }
    // Antes de `contextoDe`, que completa el email con el nombre.
    const sinAcceso = !user.email;
    const contexto = this.contextoDe(user);
    if (contexto.clienteId || contexto.roles.some((r) => r === 'admin' || r === 'cliente')) {
      throw new ForbiddenException('Solo se puede ver como una colaboradora');
    }
    return { contexto, nombre: user.nombre, sinAcceso };
  }

  private async cliente(id: string, estudioId: Types.ObjectId) {
    const cliente = await this.clienteModel
      .findOne({ _id: new Types.ObjectId(id), estudioId })
      .exec();
    if (!cliente) throw new NotFoundException('Cliente no encontrado');

    const user = await this.userModel
      .findOne({ clienteId: cliente._id, estudioId, activo: { $ne: false } })
      .populate('roleIds')
      .exec();
    if (user) {
      const contexto = this.contextoDe(user);
      // Un usuario de portal con otro rol encima no se puede usar para ver de más.
      if (contexto.roles.length !== 1 || contexto.roles[0] !== 'cliente') {
        throw new ForbiddenException('El usuario de ese cliente no tiene el rol cliente');
      }
      return { contexto, nombre: cliente.nombre, sinAcceso: false };
    }

    // Todavía sin usuario de portal: se arma cómo lo vería, sin crearle nada.
    const rol = await this.roleModel.findOne({ nombre: 'cliente' }).exec();
    if (!rol) throw new NotFoundException('No se encontró el rol de sistema "cliente"');
    const contexto: AuthenticatedUser = {
      userId: cliente._id.toString(),
      email: cliente.email ?? '',
      roles: ['cliente'],
      permissions: [...rol.permisos],
      estudioId: estudioId.toString(),
      clienteId: cliente._id.toString(),
      debeCambiarPassword: false,
    };
    return { contexto, nombre: cliente.nombre, sinAcceso: true };
  }

  /** Sin email no se puede iniciar sesión, pero sí mirar: el nombre ocupa ese lugar (no se guarda). */
  private contextoDe(user: UserDocument): AuthenticatedUser {
    if (!user.email) user.email = user.nombre;
    return this.authService.buildUserContext(user);
  }
}
