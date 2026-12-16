import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';
import { LibroIvaService } from './libro-iva.service';

const CLIENTE = new Types.ObjectId().toString();
const ESTUDIO = new Types.ObjectId();
const CUIT = '20333333334';

describe('LibroIvaService', () => {
  const portal = { sincronizar: jest.fn(), descargarLibroIva: jest.fn() };
  const crear = (credencialesArca?: object) =>
    new LibroIvaService(
      { findOne: () => ({ exec: () => Promise.resolve({ credencialesArca }) }) } as never,
      portal,
      { decrypt: () => 'clave' } as never,
      { esperarEnCurso: () => esperar } as never,
    );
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
