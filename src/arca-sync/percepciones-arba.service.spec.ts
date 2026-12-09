import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';
import { PercepcionesArbaService } from './percepciones-arba.service';
import { PercepcionesArbaMes } from './schemas/percepciones-arba.schema';
import { Cliente } from '../clientes/schemas/cliente.schema';

const exec = (result: unknown): any => ({ exec: jest.fn().mockResolvedValue(result) });

describe('PercepcionesArbaService', () => {
  let service: PercepcionesArbaService;
  const estudioId = new Types.ObjectId();
  const cliente: any = { _id: new Types.ObjectId(), estudioId };
  const clienteModel: any = { findOne: jest.fn() };
  const mesModel: any = { findOne: jest.fn(), find: jest.fn(), findOneAndUpdate: jest.fn() };

  beforeEach(async () => {
    jest.clearAllMocks();
    clienteModel.findOne.mockReturnValue(exec(cliente));
    const moduleRef = await Test.createTestingModule({
      providers: [
        PercepcionesArbaService,
        { provide: getModelToken(Cliente.name), useValue: clienteModel },
        { provide: getModelToken(PercepcionesArbaMes.name), useValue: mesModel },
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
});
