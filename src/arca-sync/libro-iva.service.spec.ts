import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';
import { LibroIvaService, mesAnterior } from './libro-iva.service';

const CLIENTE = new Types.ObjectId().toString();
const ESTUDIO = new Types.ObjectId();
const CUIT = '20333333334';

describe('LibroIvaService', () => {
  const portal = { sincronizar: jest.fn(), descargarLibroIva: jest.fn() };
  const crear = (credencialesArca?: object) =>
    new LibroIvaService(
      {
        findOne: () => ({
          exec: () =>
            Promise.resolve({
              _id: new Types.ObjectId(CLIENTE),
              estudioId: ESTUDIO,
              credencialesArca,
            }),
        }),
      } as never,
      portal,
      { decrypt: () => 'clave' } as never,
      { esperarEnCurso: () => esperar } as never,
      { updateOne: guardar } as never,
    );
  const guardar = jest.fn(() => ({ exec: () => Promise.resolve() }));
  const conClave = { usuario: '20-33333333-4', passwordCifrada: 'x' };
  let esperar: Promise<void> = Promise.resolve();
  const tick = () => new Promise((r) => setImmediate(r));

  beforeEach(() => portal.descargarLibroIva.mockReset());

  it('queda en curso, no abre ARCA dos veces y después entrega los dos CSV', async () => {
    let terminar!: (v: object) => void;
    portal.descargarLibroIva.mockReturnValue(new Promise((r) => (terminar = r)));
    const service = crear(conClave);
    expect(await service.empezar(CLIENTE, '2026-11', CUIT, ESTUDIO)).toEqual({
      estado: 'en_curso',
    });
    await service.empezar(CLIENTE, '2026-11', CUIT, ESTUDIO);
    expect(portal.descargarLibroIva).toHaveBeenCalledTimes(1);
    expect(portal.descargarLibroIva).toHaveBeenCalledWith(
      { cuit: CUIT, password: 'clave' },
      CUIT,
      '2026-11',
    );
    terminar({ compras: 'c', ventas: 'v' });
    await tick();
    expect(await service.estado(CLIENTE, '2026-11', CUIT, ESTUDIO)).toEqual({
      estado: 'listo',
      compras: 'c',
      ventas: 'v',
    });
  });

  it('si el cliente se está sincronizando, espera a que termine antes de entrar', async () => {
    let terminar!: () => void;
    esperar = new Promise((r) => (terminar = r));
    portal.descargarLibroIva.mockResolvedValue({ compras: 'c', ventas: 'v' });
    await crear(conClave).empezar(CLIENTE, '2026-11', CUIT, ESTUDIO);
    await tick();
    expect(portal.descargarLibroIva).not.toHaveBeenCalled();
    terminar();
    await tick();
    expect(portal.descargarLibroIva).toHaveBeenCalledTimes(1);
    esperar = Promise.resolve();
  });

  it('cada vez que trae el Libro IVA lo deja guardado, con la fecha de presentación', async () => {
    guardar.mockClear();
    portal.descargarLibroIva.mockResolvedValue({
      compras: 'c',
      ventas: 'v',
      presentado: '22/12/2026',
    });
    await crear(conClave).empezar(CLIENTE, '2026-11', CUIT, ESTUDIO);
    await tick();
    expect(guardar).toHaveBeenCalledTimes(1);
    expect(guardar.mock.calls[0]).toMatchObject([
      { cuit: CUIT, periodo: '2026-11' },
      { $set: { compras: 'c', ventas: 'v', presentado: '22/12/2026' } },
      { upsert: true },
    ]);
  });

  it('de noche trae el mes anterior de cada cliente con clave, salvo los ya presentados', async () => {
    const cliente = (cuit: string) => ({
      _id: new Types.ObjectId(),
      estudioId: ESTUDIO,
      cuit,
      credencialesArca: conClave,
    });
    const presentado = cliente('27-11111111-4');
    const borrador = cliente('30-22222222-5');
    const guardado = jest.fn(() => ({ exec: () => Promise.resolve() }));
    const esperarNocturna = jest.fn(() => Promise.resolve());
    portal.descargarLibroIva.mockResolvedValue({ compras: 'c', ventas: 'v', presentado: '' });
    const service = new LibroIvaService(
      { find: () => ({ exec: () => Promise.resolve([presentado, borrador]) }) } as never,
      portal,
      { decrypt: () => 'clave' } as never,
      { esperarEnCurso: () => Promise.resolve(), esperarNocturna } as never,
      {
        updateOne: guardado,
        findOne: (filtro: { cuit: string }) => ({
          select: () => ({
            lean: () => ({
              exec: () =>
                Promise.resolve(
                  filtro.cuit === '27111111114' ? { presentado: '10/12/2026' } : null,
                ),
            }),
          }),
        }),
      } as never,
    );
    await service.traerTodosDeNoche();
    expect(esperarNocturna).toHaveBeenCalled();
    expect(portal.descargarLibroIva).toHaveBeenCalledTimes(1);
    expect(portal.descargarLibroIva).toHaveBeenCalledWith(
      { cuit: CUIT, password: 'clave' },
      '30222222225',
      mesAnterior(),
    );
    expect(guardado).toHaveBeenCalledTimes(1);
  });

  it('el mes anterior se calcula con la hora de Argentina', () => {
    expect(mesAnterior(new Date('2027-01-01T02:00:00.000Z'))).toBe('2026-11');
    expect(mesAnterior(new Date('2027-01-01T04:00:00.000Z'))).toBe('2026-12');
  });

  it('si ARCA falla devuelve el motivo y deja reintentar', async () => {
    portal.descargarLibroIva.mockRejectedValue(new Error('ARCA no aceptó la clave fiscal'));
    const service = crear(conClave);
    await service.empezar(CLIENTE, '2026-11', CUIT, ESTUDIO);
    await tick();
    expect(await service.estado(CLIENTE, '2026-11', CUIT, ESTUDIO)).toEqual({
      estado: 'error',
      error: 'ARCA no aceptó la clave fiscal',
    });
    await service.empezar(CLIENTE, '2026-11', CUIT, ESTUDIO);
    expect(portal.descargarLibroIva).toHaveBeenCalledTimes(2);
  });

  it('sin clave fiscal o con un mes inválido no entra a ARCA', async () => {
    await expect(crear().empezar(CLIENTE, '2026-11', CUIT, ESTUDIO)).rejects.toThrow(
      BadRequestException,
    );
    await expect(crear(conClave).empezar(CLIENTE, '2026-13', CUIT, ESTUDIO)).rejects.toThrow(
      BadRequestException,
    );
    expect(portal.descargarLibroIva).not.toHaveBeenCalled();
  });
});
