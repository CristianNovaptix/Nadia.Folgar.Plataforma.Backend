import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { ArcaSyncService } from './arca-sync.service';
import { ARCA_PORTAL_PORT } from './ports/arca-portal.port';
import { ArcaSincronizacion, ArcaSincronizacionEstado } from './schemas/arca-sincronizacion.schema';
import { Cliente } from '../clientes/schemas/cliente.schema';
import { SecretCipherService } from '../common/crypto/secret-cipher.service';

function exec(result: unknown): any {
  return { exec: jest.fn().mockResolvedValue(result) };
}

describe('ArcaSyncService', () => {
  let service: ArcaSyncService;
  const estudioId = new Types.ObjectId();
  const cliente: any = {
    _id: new Types.ObjectId(),
    nombre: 'Cliente ARCA',
    cuit: '20-11111111-2',
    estudioId,
    credencialesArca: { usuario: '20-11111111-2', passwordCifrada: 'cifrada' },
  };

  const clienteModel: any = { findOne: jest.fn(), find: jest.fn() };
  const sincronizacionModel: any = {
    updateOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
    findOne: jest.fn(),
    aggregate: jest.fn(),
  };
  const arcaPortal: any = { sincronizar: jest.fn() };
  const secretCipher: any = { decrypt: jest.fn().mockReturnValue('clave-real') };

  beforeEach(async () => {
    jest.clearAllMocks();
    const moduleRef = await Test.createTestingModule({
      providers: [
        ArcaSyncService,
        { provide: getModelToken(Cliente.name), useValue: clienteModel },
        { provide: getModelToken(ArcaSincronizacion.name), useValue: sincronizacionModel },
        { provide: ARCA_PORTAL_PORT, useValue: arcaPortal },
        { provide: SecretCipherService, useValue: secretCipher },
      ],
    }).compile();
    service = moduleRef.get(ArcaSyncService);
    clienteModel.findOne.mockReturnValue(exec(cliente));
    sincronizacionModel.updateOne.mockReturnValue(exec(undefined));
    sincronizacionModel.findOneAndUpdate.mockImplementation((_f: unknown, update: any) =>
      // eslint-disable-next-line @typescript-eslint/no-unsafe-return
      exec({ ...update.$set }),
    );
  });

  it('entra con el CUIT solo en dígitos y la clave descifrada, y guarda los datos de cada representado', async () => {
    const datos = {
      vencimientos: [],
      deudas: [],
      cuentaCorriente: null,
      comprobantes: null,
      veps: null,
      presentaciones: null,
      notas: {},
    };
    const contribuyentes = [
      { cuit: '20111111112', nombre: 'CLIENTE ARCA' },
      { cuit: '30222222223', nombre: 'SOCIEDAD REPRESENTADA' },
    ];
    arcaPortal.sincronizar.mockResolvedValue({
      contribuyentes,
      datosPorCuit: { '20111111112': datos, '30222222223': datos },
    });

    const resumen = await service.sincronizarCliente(cliente._id.toString(), estudioId);

    expect(arcaPortal.sincronizar).toHaveBeenCalledWith({
      cuit: '20111111112',
      password: 'clave-real',
    });
    expect(resumen.estado).toBe(ArcaSincronizacionEstado.OK);
    expect(resumen.contribuyentes).toEqual(contribuyentes);
    expect(resumen.datosPorCuit['30222222223']).toEqual(datos);
    expect(JSON.stringify(resumen)).not.toContain('clave-real');
  });

  it('si ARCA rechaza la clave, guarda el error sin romper', async () => {
    arcaPortal.sincronizar.mockRejectedValue(new Error('ARCA no aceptó la clave fiscal'));

    const resumen = await service.sincronizarCliente(cliente._id.toString(), estudioId);

    expect(resumen.estado).toBe(ArcaSincronizacionEstado.ERROR);
    expect(resumen.ultimoError).toBe('ARCA no aceptó la clave fiscal');
  });

  it.each([
    ['ARCA no aceptó la clave fiscal: Clave o usuario incorrecto', true],
    ['ARCA rechazó el CUIT: Número de CUIL/CUIT incorrecto', true],
    // Sin detalle puede ser que ARCA tardó en abrir el portal: no se da la clave por mala.
    ['ARCA no aceptó la clave fiscal: sin detalle', false],
    ['ARCA pidió un captcha; no se puede entrar automáticamente en este momento', false],
    ['page.goto: Timeout 30000ms exceeded', false],
  ])('con el error "%s" avisa claveRechazada=%s', async (mensaje, esperado) => {
    arcaPortal.sincronizar.mockRejectedValue(new Error(mensaje));

    const resumen = await service.sincronizarCliente(cliente._id.toString(), estudioId);

    expect(resumen.claveRechazada).toBe(esperado);
  });

  it('si la ficha se corrigió después del intento fallido, deja de contar como rechazada', async () => {
    const error = {
      estado: ArcaSincronizacionEstado.ERROR,
      ultimoError: 'ARCA no aceptó la clave fiscal: Clave o usuario incorrecto',
      ultimoIntento: new Date('2026-12-23T16:00:00Z'),
    };
    sincronizacionModel.findOne.mockReturnValue(exec(error));

    clienteModel.findOne.mockReturnValue(
      exec({ ...cliente, updatedAt: new Date('2026-12-23T15:00:00Z') }),
    );
    expect((await service.findOne(cliente._id.toString(), estudioId)).claveRechazada).toBe(true);

    clienteModel.findOne.mockReturnValue(
      exec({ ...cliente, updatedAt: new Date('2026-12-23T16:30:00Z') }),
    );
    expect((await service.findOne(cliente._id.toString(), estudioId)).claveRechazada).toBe(false);
  });

  it('sin sincronización previa, figura solo el propio cliente y sin datos', async () => {
    sincronizacionModel.findOne.mockReturnValue(exec(null));

    const resumen = await service.findOne(cliente._id.toString(), estudioId);

    expect(resumen.estado).toBe('nunca');
    expect(resumen.contribuyentes).toEqual([{ cuit: '20111111112', nombre: 'Cliente ARCA' }]);
    expect(resumen.datosPorCuit).toEqual({});
  });

  describe('alertas', () => {
    const con = (nombre: string, cuit: string, usuario?: string) => ({
      _id: new Types.ObjectId(),
      nombre,
      cuit,
      credencialesArca: usuario ? { usuario, passwordCifrada: 'cifrada' } : undefined,
    });
    const listar = (clientes: unknown[]) => ({
      select: () => ({ sort: () => ({ lean: (): unknown => exec(clientes) }) }),
    });

    it('avisa qué corregir en cada cliente al que no se le pudieron bajar los comprobantes', async () => {
      const ok = con('Ok', '20-11111111-2', '20111111112');
      const representado = con('Representado sin clave', '30-70895255-5');
      const sinClave = con('Sin clave', '27-22222222-3');
      const rechazada = con('Rechazada', '20-33333333-4', '20333333334');
      const sinRelacion = con('Sin relación', '30-44444444-5', '20314485468');
      const sinMcmp = con('Sin Mis Comprobantes', '20-55555555-6', '20555555556');
      clienteModel.find.mockReturnValue(
        listar([ok, representado, sinClave, rechazada, sinRelacion, sinMcmp]),
      );
      sincronizacionModel.aggregate.mockReturnValue(
        exec([
          {
            clienteId: ok._id,
            estado: ArcaSincronizacionEstado.OK,
            porCuit: [
              { k: '20111111112', comprobantes: true },
              { k: '30708952555', comprobantes: true },
            ],
          },
          {
            clienteId: rechazada._id,
            estado: ArcaSincronizacionEstado.ERROR,
            ultimoError: 'Clave incorrecta',
            porCuit: [],
          },
          {
            clienteId: sinRelacion._id,
            estado: ArcaSincronizacionEstado.OK,
            porCuit: [{ k: '20314485468', comprobantes: true }],
          },
          {
            clienteId: sinMcmp._id,
            estado: ArcaSincronizacionEstado.OK,
            porCuit: [
              { k: '20555555556', comprobantes: false, nota: 'ARCA no ofrece "Mis Comprobantes"' },
            ],
          },
        ]),
      );

      const alertas = await service.alertas(estudioId);

      expect(alertas.map((a) => [a.nombre, a.motivo])).toEqual([
        ['Sin clave', 'sin_clave'],
        ['Rechazada', 'clave_rechazada'],
        ['Sin relación', 'sin_relacion'],
        ['Sin Mis Comprobantes', 'sin_comprobantes'],
      ]);
      expect(alertas[1].detalle).toContain('Clave incorrecta');
      expect(alertas[3].detalle).toBe('ARCA no ofrece "Mis Comprobantes"');
    });
  });
});
