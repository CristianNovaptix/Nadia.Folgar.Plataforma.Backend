import { ExecutionContext, ForbiddenException, NotFoundException } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { JwtService } from '@nestjs/jwt';
import { Types } from 'mongoose';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { AuthenticatedUser } from '../common/types/authenticated-user';
import { AuthService } from './auth.service';
import { VerComoService } from './ver-como.service';

const estudioId = new Types.ObjectId();
const admin = {
  userId: new Types.ObjectId().toString(),
  roles: ['admin'],
  estudioId: estudioId.toString(),
} as unknown as AuthenticatedUser;
const id = new Types.ObjectId().toString();

const consulta = (valor: unknown) => {
  const q = { populate: () => q, exec: () => Promise.resolve(valor) };
  return q;
};

function armar({ user, cliente }: { user?: unknown; cliente?: unknown }) {
  const jwt = new JwtService();
  const config = { get: () => 'secreto' } as never;
  const registro = { create: jest.fn().mockResolvedValue({}) };
  const userModel = { findOne: jest.fn(() => consulta(user ?? null)) };
  const service = new VerComoService(
    userModel as never,
    { findOne: () => consulta({ permisos: ['portal.documentos.read'] }) } as never,
    { findOne: () => consulta(cliente ?? null) } as never,
    registro as never,
    new AuthService({} as never, jwt, config),
    jwt,
    config,
  );
  return { service, registro, userModel, leer: (t: string) => jwt.decode<AuthenticatedUser>(t) };
}

const usuario = (rol: string, extra = {}) => ({
  _id: new Types.ObjectId(id),
  nombre: 'Daiana',
  email: 'daiana@folgar.com.ar',
  roleIds: [{ nombre: rol, permisos: ['clientes.read'] }],
  estudioId,
  debeCambiarPassword: true,
  ...extra,
});

describe('VerComoService', () => {
  it('arma la sesión de la colaboradora, marcada y registrada', async () => {
    const { service, registro, userModel, leer } = armar({ user: usuario('contador') });
    const { accessToken } = await service.entrar(admin, { tipo: 'colaboradora', id });
    expect(leer(accessToken)).toMatchObject({
      userId: id,
      roles: ['contador'],
      permissions: ['clientes.read'],
      debeCambiarPassword: false,
      viendoComo: { adminId: admin.userId, nombre: 'Daiana', sinAcceso: false },
    });
    expect(userModel.findOne).toHaveBeenCalledWith(expect.objectContaining({ estudioId }));
    expect(registro.create).toHaveBeenCalledWith(
      expect.objectContaining({ tipo: 'colaboradora', nombre: 'Daiana' }),
    );
  });

  it('solo lo puede usar la Contadora', async () => {
    const { service, registro } = armar({ user: usuario('contador') });
    await expect(
      service.entrar({ ...admin, roles: ['contador'] }, { tipo: 'colaboradora', id }),
    ).rejects.toThrow(ForbiddenException);
    expect(registro.create).not.toHaveBeenCalled();
  });

  it('no deja entrar como otra Contadora ni como alguien inactivo', async () => {
    await expect(
      armar({ user: usuario('admin') }).service.entrar(admin, { tipo: 'colaboradora', id }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      armar({ user: usuario('contador', { activo: false }) }).service.entrar(admin, {
        tipo: 'colaboradora',
        id,
      }),
    ).rejects.toThrow(NotFoundException);
  });

  it('una colaboradora sin email se puede ver, avisando que no tiene acceso', async () => {
    const { service, leer } = armar({ user: usuario('contador', { email: undefined }) });
    const { accessToken } = await service.entrar(admin, { tipo: 'colaboradora', id });
    expect(leer(accessToken)?.viendoComo?.sinAcceso).toBe(true);
  });

  it('un cliente sin usuario de portal se puede ver igual, avisando que no tiene acceso', async () => {
    const cliente = { _id: new Types.ObjectId(id), nombre: 'Alonso' };
    const { service, leer } = armar({ cliente });
    const { accessToken } = await service.entrar(admin, { tipo: 'cliente', id });
    expect(leer(accessToken)).toMatchObject({
      roles: ['cliente'],
      clienteId: id,
      permissions: ['portal.documentos.read'],
      viendoComo: { tipo: 'cliente', nombre: 'Alonso', sinAcceso: true },
    });
  });
});

describe('JwtAuthGuard mirando como otra persona', () => {
  const contexto = (method: string, viendoComo?: object) =>
    ({
      switchToHttp: () => ({ getRequest: () => ({ method, user: { viendoComo } }) }),
    }) as unknown as ExecutionContext;

  beforeEach(() => {
    jest
      .spyOn(Object.getPrototypeOf(JwtAuthGuard.prototype) as InstanceType<
        ReturnType<typeof AuthGuard>
      >, 'canActivate')
      .mockResolvedValue(true);
  });
  afterEach(() => jest.restoreAllMocks());

  it('deja consultar pero no modificar', async () => {
    const guard = new JwtAuthGuard();
    await expect(guard.canActivate(contexto('GET', {}))).resolves.toBe(true);
    for (const metodo of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      await expect(guard.canActivate(contexto(metodo, {}))).rejects.toThrow(ForbiddenException);
      await expect(guard.canActivate(contexto(metodo))).resolves.toBe(true);
    }
  });
});
