import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';
import { PercepcionesArbaService } from './percepciones-arba.service';
import { PercepcionesArbaMes } from './schemas/percepciones-arba.schema';
import { Cliente } from '../clientes/schemas/cliente.schema';
import { PercepcionesArbaPagina } from './schemas/percepciones-arba-pagina.schema';
import { PercepcionesArbaLectorService, normalizar } from './percepciones-arba-lector.service';

const exec = (result: unknown): any => ({ exec: jest.fn().mockResolvedValue(result) });

describe('PercepcionesArbaService', () => {
  let service: PercepcionesArbaService;
  const estudioId = new Types.ObjectId();
  const cliente: any = { _id: new Types.ObjectId(), estudioId };
  const clienteModel: any = { findOne: jest.fn() };
  const mesModel: any = {
    findOne: jest.fn(),
    find: jest.fn(),
    findOneAndUpdate: jest.fn(),
  };
  const paginaModel: any = { find: jest.fn(), findOneAndUpdate: jest.fn(), deleteMany: jest.fn() };
  const lector = { leer: jest.fn() };

  beforeEach(async () => {
    jest.clearAllMocks();
    clienteModel.findOne.mockReturnValue(exec(cliente));
    const moduleRef = await Test.createTestingModule({
      providers: [
        PercepcionesArbaService,
        { provide: getModelToken(Cliente.name), useValue: clienteModel },
        { provide: getModelToken(PercepcionesArbaMes.name), useValue: mesModel },
        { provide: getModelToken(PercepcionesArbaPagina.name), useValue: paginaModel },
        { provide: PercepcionesArbaLectorService, useValue: lector },
      ],
    }).compile();
    service = moduleRef.get(PercepcionesArbaService);
  });

  it('sugiere la última alícuota usada para cada comprador en meses anteriores', async () => {
    mesModel.findOne.mockReturnValue(exec(null));
    const lean = jest.fn().mockReturnValue(
      exec([
        { periodo: '2026-09', alicuotas: { '30663005843': 1.2, '33708908059': 3 } },
        { periodo: '2026-10', alicuotas: { '30663005843': 1.5 } },
      ]),
    );
    mesModel.find.mockReturnValue({ sort: () => ({ lean }) });
    paginaModel.find.mockReturnValue({ sort: (): unknown => exec([]) });

    const r = await service.findMes(String(cliente._id), '2026-11', '30708952555', estudioId);

    expect(r.mes).toBeNull();
    expect(r.alicuotasAnteriores).toEqual({ '30663005843': 1.5, '33708908059': 3 });
  });

  it('rechaza alícuotas fuera de rango y CUIT inválidos', async () => {
    await expect(
      service.guardarMes(
        String(cliente._id),
        '2026-11',
        { cuit: '30708952555', alicuotas: { '30663005843': 0 } },
        estudioId,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.guardarMes(String(cliente._id), '2026-11', { cuit: '123', alicuotas: {} }, estudioId),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(mesModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('lista los meses trabajados, del más nuevo al más viejo', async () => {
    mesModel.find.mockReturnValue({
      lean: (): unknown =>
        exec([
          { periodo: '2026-10', updatedAt: new Date('2026-11-05') },
          {
            periodo: '2026-11',
            updatedAt: new Date('2026-12-01'),
            confirmacion: { cantidad: 26 },
          },
        ]),
    });
    paginaModel.aggregate = jest.fn().mockReturnValue(
      exec([
        {
          _id: '2026-11',
          archivos: ['a.pdf', 'b.jpg'],
          paginas: 27,
          conError: 1,
          comprobantes: 26,
          actualizado: new Date('2026-12-09'),
        },
      ]),
    );

    const r = await service.listarMeses(String(cliente._id), '30708952555', estudioId);

    expect(r.map((m) => m.periodo)).toEqual(['2026-11', '2026-10']);
    expect(r[0]).toMatchObject({
      archivos: 2,
      paginas: 27,
      paginasConError: 1,
      confirmacion: { cantidad: 26 },
      actualizado: new Date('2026-12-09'),
    });
    expect(r[1]).toMatchObject({ archivos: 0, confirmacion: null });
  });

  it('la confirmación guarda quién y cuándo; null la vuelve a borrador', async () => {
    mesModel.findOneAndUpdate.mockReturnValue(exec({}));
    const confirmacion = { huella: 'a'.repeat(32), cantidad: 26, base: 100, percepcion: 1.5 };
    await service.guardarMes(
      String(cliente._id),
      '2026-11',
      { cuit: '30708952555', confirmacion },
      estudioId,
      { userId: 'u1', email: 'colaboradora@folgar.com.ar' },
    );
    const set = mesModel.findOneAndUpdate.mock.calls[0][1].$set;
    expect(set.confirmacion).toMatchObject({
      ...confirmacion,
      usuario: 'colaboradora@folgar.com.ar',
    });
    expect(set.confirmacion.fecha).toBeInstanceOf(Date);

    await service.guardarMes(
      String(cliente._id),
      '2026-11',
      { cuit: '30708952555', confirmacion: null },
      estudioId,
    );
    expect(mesModel.findOneAndUpdate.mock.calls[1][1].$unset).toEqual({ confirmacion: '' });
  });

  it('ventas: null descarta lo subido sin tocar las alícuotas', async () => {
    mesModel.findOneAndUpdate.mockReturnValue(exec({}));
    await service.guardarMes(
      String(cliente._id),
      '2026-11',
      { cuit: '30708952555', ventas: null },
      estudioId,
    );
    expect(mesModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ cuit: '30708952555', periodo: '2026-11' }),
      { $set: {}, $unset: { ventas: '' } },
      expect.anything(),
    );
  });

  const manual = (numero: number): any => ({
    tipo: 1,
    puntoVenta: 5,
    numero,
    fecha: '2026-11-10',
    cuit: '30663005843',
    nombre: 'Comprador SA',
    neto: 1000,
    total: 1225,
    percepcion: 15,
  });

  it('guarda los comprobantes cargados a mano marcados como manuales; lista vacía los borra', async () => {
    mesModel.findOneAndUpdate.mockReturnValue(exec({}));
    await service.guardarMes(
      String(cliente._id),
      '2026-11',
      { cuit: '30708952555', manuales: [manual(7)] },
      estudioId,
    );
    expect(mesModel.findOneAndUpdate.mock.calls[0][1].$set.manuales).toEqual([
      { ...manual(7), origen: 'manual' },
    ]);

    await service.guardarMes(
      String(cliente._id),
      '2026-11',
      { cuit: '30708952555', manuales: [] },
      estudioId,
    );
    expect(mesModel.findOneAndUpdate.mock.calls[1][1]).toEqual({
      $set: {},
      $unset: { manuales: '' },
    });
  });

  it('rechaza el mismo comprobante cargado dos veces a mano', async () => {
    await expect(
      service.guardarMes(
        String(cliente._id),
        '2026-11',
        { cuit: '30708952555', manuales: [manual(7), manual(7)] },
        estudioId,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(mesModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  const factura = (tipo: number, puntoVenta: number, numero: number): any => ({
    tipo,
    puntoVenta,
    numero,
    percepcion: 10,
  });
  const restantes = (paginas: unknown[]): void => {
    paginaModel.find.mockReturnValue({ lean: (): unknown => exec(paginas) });
  };

  it('borrar un archivo saca las correcciones de lo que ya no está en ninguna página', async () => {
    paginaModel.deleteMany.mockReturnValue(exec({ deletedCount: 2 }));
    mesModel.findOne.mockReturnValue(
      exec({ ediciones: { 'pdf-1-5-10': { excluida: true }, 'pdf-1-5-11': {}, 'arca-x': {} } }),
    );
    restantes([{ facturas: [factura(1, 5, 11)] }]);
    mesModel.findOneAndUpdate.mockReturnValue(exec({ ediciones: {} }));

    const r = await service.borrarArchivo(
      String(cliente._id),
      '2026-11',
      '30708952555',
      'a.pdf',
      estudioId,
    );

    expect(paginaModel.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({ archivo: 'a.pdf', periodo: '2026-11' }),
    );
    expect(mesModel.findOneAndUpdate.mock.calls[0][1]).toEqual({
      $unset: { 'ediciones.pdf-1-5-10': '' },
    });
    expect(r.borradas).toBe(2);
  });

  it('borrar el último archivo deja el mes sin volver solo a lo de ARCA', async () => {
    paginaModel.deleteMany.mockReturnValue(exec({ deletedCount: 1 }));
    mesModel.findOne.mockReturnValue(exec(null));
    restantes([]);
    mesModel.findOneAndUpdate.mockReturnValue(exec({ usarArca: false }));

    await service.borrarArchivo(String(cliente._id), '2026-11', '30708952555', 'a.pdf', estudioId);

    expect(mesModel.findOneAndUpdate.mock.calls[0][1]).toEqual({ $set: { usarArca: false } });
    expect(mesModel.findOneAndUpdate.mock.calls[0][2]).toMatchObject({ upsert: true });
  });

  it('borra los comprobantes elegidos de todas las páginas donde estén', async () => {
    const pagina = (facturas: unknown[]): any => ({
      facturas,
      markModified: jest.fn(),
      save: jest.fn(),
      toObject() {
        return { facturas: this.facturas };
      },
    });
    const original = pagina([factura(1, 5, 10), factura(1, 5, 11)]);
    const duplicado = pagina([factura(1, 5, 10)]);
    const otra = pagina([factura(201, 2, 7)]);
    paginaModel.find
      .mockReturnValueOnce(exec([original, duplicado, otra]))
      .mockReturnValue({ lean: (): unknown => exec([original, otra]) });
    mesModel.findOne.mockReturnValue(exec(null));

    const r = await service.borrarComprobantes(
      String(cliente._id),
      '2026-11',
      { cuit: '30708952555', claves: ['1-5-10'] },
      estudioId,
    );

    expect(r.borrados).toBe(1);
    expect(original.facturas).toEqual([factura(1, 5, 11)]);
    expect(duplicado.facturas).toEqual([]);
    expect(original.save).toHaveBeenCalled();
    expect(duplicado.save).toHaveBeenCalled();
    expect(otra.save).not.toHaveBeenCalled();
    expect(r.paginas).toHaveLength(2);
  });

  it('empezar de nuevo borra facturas, CSV, correcciones y confirmación; puede conservar las alícuotas', async () => {
    paginaModel.deleteMany.mockReturnValue(exec({ deletedCount: 4 }));
    mesModel.findOneAndUpdate.mockReturnValue(exec({ usarArca: false }));

    const r = await service.vaciarMes(
      String(cliente._id),
      '2026-11',
      '30708952555',
      false,
      estudioId,
    );
    expect(r.paginasBorradas).toBe(4);
    expect(paginaModel.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({ cuit: '30708952555', periodo: '2026-11' }),
    );
    expect(mesModel.findOneAndUpdate.mock.calls[0][1]).toEqual({
      $set: { ediciones: {}, usarArca: false, alicuotas: {} },
      $unset: { ventas: '', confirmacion: '', manuales: '' },
    });

    await service.vaciarMes(String(cliente._id), '2026-11', '30708952555', true, estudioId);
    expect(mesModel.findOneAndUpdate.mock.calls[1][1].$set).toEqual({
      ediciones: {},
      usarArca: false,
    });
  });

  it('no lista un mes vaciado sin nada guardado', async () => {
    mesModel.find.mockReturnValue({
      lean: (): unknown =>
        exec([
          {
            periodo: '2026-10',
            updatedAt: new Date(),
            usarArca: false,
            alicuotas: {},
            ediciones: {},
          },
          {
            periodo: '2026-09',
            updatedAt: new Date(),
            usarArca: false,
            alicuotas: { '30663005843': 1.5 },
          },
          {
            periodo: '2026-08',
            updatedAt: new Date(),
            usarArca: false,
            manuales: [{ numero: 1 }],
          },
        ]),
    });
    paginaModel.aggregate = jest.fn().mockReturnValue(exec([]));

    const r = await service.listarMeses(String(cliente._id), '30708952555', estudioId);

    expect(r.map((m) => m.periodo)).toEqual(['2026-09', '2026-08']);
    expect(r[1]).toMatchObject({ cargadosAMano: 1 });
  });

  it('guarda la página aunque la IA falle, con el error para volver a leerla', async () => {
    const pagina: any = {
      facturas: [],
      save: jest.fn(),
      toObject() {
        return { facturas: this.facturas, error: this.error };
      },
    };
    paginaModel.findOneAndUpdate.mockReturnValue(exec(pagina));
    lector.leer.mockRejectedValue(new Error('Sin conexión'));

    const r = await service.leerPagina(
      String(cliente._id),
      '2026-11',
      { cuit: '30708952555', archivo: 'facturas.pdf', pagina: 1, imagen: 'abc' },
      estudioId,
    );

    expect(lector.leer).toHaveBeenCalledWith('abc', estudioId);
    expect(pagina.save).toHaveBeenCalled();
    expect(r).toEqual({ facturas: [], error: 'Sin conexión' });
  });
});

describe('normalizar (lo leído por la IA)', () => {
  const base = {
    codigoTipo: null,
    clase: 'factura' as const,
    letra: 'A' as const,
    puntoVenta: 5,
    numero: 237,
    fecha: '30/11/2026',
    cuitEmisor: '30-70895255-5',
    cuitComprador: '20-21441674-4',
    nombreComprador: ' Comprador SA ',
    neto: 665000,
    total: 837900,
    percepcionesIIBB: [{ jurisdiccion: 'Buenos Aires', alicuota: 5, base: null, importe: 33250 }],
  };

  it('arma el código de ARCA, la fecha y el CUIT, y toma la alícuota impresa', () => {
    expect(normalizar({ comprobantes: [base] })).toEqual([
      {
        tipo: 1,
        puntoVenta: 5,
        numero: 237,
        fecha: '2026-11-30',
        cuit: '20214416744',
        nombre: 'Comprador SA',
        neto: 665000,
        total: 837900,
        percepcion: 33250,
        alicuota: 5,
        cuitEmisor: '30708952555',
      },
    ]);
  });

  it('separa las percepciones de CABA (no van en el lote de ARBA) y respeta el código impreso', () => {
    const [f] = normalizar({
      comprobantes: [
        {
          ...base,
          codigoTipo: 201,
          percepcionesIIBB: [
            { jurisdiccion: 'Perc. IIBB Bs. As.', alicuota: null, base: null, importe: 1000 },
            { jurisdiccion: 'CABA', alicuota: 2, base: null, importe: 500 },
          ],
        },
      ],
    });
    expect(f.tipo).toBe(201);
    expect(f.percepcion).toBe(1000);
    expect(f.otrasPercepciones).toBe(500);
    expect(f.alicuota).toBeUndefined();
  });
});
