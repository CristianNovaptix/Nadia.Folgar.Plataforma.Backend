import { Types } from 'mongoose';
import { GoogleCalendarAgendaService } from './google-calendar-agenda.service';

const consulta = <T>(valor: T) => {
  const q = { select: () => q, lean: () => q, exec: jest.fn().mockResolvedValue(valor) };
  return q;
};

describe('GoogleCalendarAgendaService', () => {
  const estudioId = new Types.ObjectId();
  const nadia = new Types.ObjectId(); // titular
  const daiana = new Types.ObjectId();
  const rocio = new Types.ObjectId();
  const clienteA = { _id: new Types.ObjectId(), nombre: 'Cliente A', responsableIds: [daiana] };
  const clienteB = {
    _id: new Types.ObjectId(),
    nombre: 'Cliente B',
    responsableIds: [],
    responsableTitularId: rocio,
  };

  function armar(datos: {
    vencimientos?: unknown[];
    tareas?: unknown[];
    feriados?: unknown[];
    publicadas?: unknown[];
    usuario?: Record<string, unknown>;
  }) {
    const publicacionModel = {
      find: jest.fn(() => consulta(datos.publicadas ?? [])),
      create: jest.fn(),
      deleteMany: jest.fn(() => consulta(undefined)),
    };
    const userModel = {
      find: jest.fn(() => consulta([{ _id: nadia }])),
      findById: jest.fn(() => consulta(datos.usuario ?? { estudioId, activo: true })),
    };
    const service = new GoogleCalendarAgendaService(
      {} as never,
      publicacionModel as never,
      userModel as never,
      { find: jest.fn(() => consulta([clienteA, clienteB])) } as never,
      { find: jest.fn(() => consulta(datos.vencimientos ?? [])) } as never,
      { find: jest.fn(() => consulta(datos.tareas ?? [])) } as never,
      { find: jest.fn(() => consulta(datos.feriados ?? [])) } as never,
      { configurado: true, obtenerAccessToken: jest.fn().mockResolvedValue('token') } as never,
      { get: jest.fn((_k: string, d: string) => d) } as never,
    );
    return { service, publicacionModel };
  }

  const vencimiento = (cliente: { _id: Types.ObjectId }) => ({
    _id: new Types.ObjectId(),
    tipo: 'IVA',
    clienteId: cliente._id,
    fecha: new Date('2026-12-18T00:00:00.000Z'),
    estado: 'pendiente',
  });

  describe('a quién le toca cada cosa', () => {
    const desde = '2026-12-01';
    const hasta = '2026-12-31';

    it('vencimientos: a quienes tienen el cliente a cargo y a la titular', async () => {
      const { service } = armar({ vencimientos: [vencimiento(clienteA)] });
      const tipos = async (u: Types.ObjectId) =>
        (await service.armarDeseadas(u, estudioId, desde, hasta)).filter(
          (d) => d.tipo === 'vencimiento',
        );
      expect(await tipos(daiana)).toHaveLength(1);
      expect(await tipos(nadia)).toHaveLength(1);
      expect(await tipos(rocio)).toHaveLength(0);
      const [v] = await tipos(daiana);
      expect(v).toMatchObject({ fecha: '2026-12-18', titulo: 'Vence IVA — Cliente A' });
    });

    it('vencimientos: si el cliente tiene otra responsable titular, va a ella y no a la del estudio', async () => {
      const { service } = armar({ vencimientos: [vencimiento(clienteB)] });
      const de = async (u: Types.ObjectId) =>
        (await service.armarDeseadas(u, estudioId, desde, hasta)).filter(
          (d) => d.tipo === 'vencimiento',
        );
      expect(await de(rocio)).toHaveLength(1);
      expect(await de(nadia)).toHaveLength(0);
    });

    it('tareas: a las asignadas; sin asignadas, a quienes tienen el cliente a cargo', async () => {
      const conAsignada = {
        _id: new Types.ObjectId(),
        titulo: 'IVA noviembre',
        clienteId: clienteA._id,
        asignados: [rocio],
        estado: 'pendiente',
        fechaHasta: new Date('2026-12-20T00:00:00.000Z'),
      };
      const sinAsignada = { ...conAsignada, _id: new Types.ObjectId(), asignados: [] };
      const { service } = armar({ tareas: [conAsignada, sinAsignada] });
      const de = async (u: Types.ObjectId) =>
        (await service.armarDeseadas(u, estudioId, desde, hasta)).filter((d) => d.tipo === 'tarea');
      expect((await de(rocio)).map((d) => d.refId)).toEqual([String(conAsignada._id)]);
      expect((await de(daiana)).map((d) => d.refId)).toEqual([String(sinAsignada._id)]);
      expect(await de(nadia)).toHaveLength(0);
    });

    it('feriados: los nacionales y los cargados a mano, a todas', async () => {
      const { service } = armar({
        feriados: [{ _id: new Types.ObjectId(), fecha: '2026-12-24', nombre: 'Asueto' }],
      });
      const feriados = (await service.armarDeseadas(daiana, estudioId, desde, hasta)).filter(
        (d) => d.tipo === 'feriado',
      );
      expect(feriados.map((f) => `${f.fecha} ${f.titulo}`)).toEqual([
        '2026-12-08 Feriado: Inmaculada Concepción de María',
        '2026-12-24 Feriado: Asueto',
        '2026-12-25 Feriado: Navidad',
      ]);
    });
  });

  describe('publicarParaCuenta', () => {
    const cuenta = { userId: daiana, refreshTokenCifrado: 'r' } as never;

    beforeEach(() => {
      jest.useFakeTimers({
        now: new Date('2026-12-01T12:00:00.000Z'),
        doNotFake: ['nextTick', 'setImmediate'],
      });
    });
    afterEach(() => jest.useRealTimers());

    function mockFetch() {
      const llamadas: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
      global.fetch = jest.fn((url: string, init?: { method?: string; body?: string }) => {
        llamadas.push({
          url,
          method: init?.method ?? 'GET',
          body: init?.body ? JSON.parse(init.body) : undefined,
        });
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ id: `ev-${llamadas.length}` }),
        });
      }) as never;
      return llamadas;
    }

    it('crea lo que falta como evento de todo el día que no marca ocupada', async () => {
      const { service, publicacionModel } = armar({ vencimientos: [vencimiento(clienteA)] });
      const llamadas = mockFetch();
      await service.publicarParaCuenta(cuenta);
      const vto = llamadas.find((l) => l.body?.summary === 'Vence IVA — Cliente A');
      expect(vto?.method).toBe('POST');
      expect(vto?.body).toMatchObject({
        start: { date: '2026-12-18' },
        end: { date: '2026-12-19' },
        transparency: 'transparent',
        extendedProperties: { private: { folgarTipo: 'vencimiento' } },
      });
      expect(publicacionModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ userId: daiana, tipo: 'vencimiento', fecha: '2026-12-18' }),
      );
    });

    it('no llama a Google si no cambió nada', async () => {
      const { service } = armar({});
      const deseadas = await service.armarDeseadas(daiana, estudioId, '2026-11-24', '2027-03-31');
      const publicadas = deseadas.map((d) => ({ ...d, eventId: 'x', descartado: false }));
      const sinCambios = armar({ publicadas });
      const llamadas = mockFetch();
      await sinCambios.service.publicarParaCuenta(cuenta);
      expect(llamadas).toHaveLength(0);
    });

    it('borra de Google lo que ya no le corresponde', async () => {
      const deleteOne = jest.fn();
      const vieja = {
        tipo: 'tarea',
        refId: 'tarea-reasignada',
        eventId: 'ev-tarea',
        fecha: '2026-12-15',
        hash: 'h',
        descartado: false,
        deleteOne,
      };
      const { service } = armar({ publicadas: [vieja] });
      const llamadas = mockFetch();
      await service.publicarParaCuenta(cuenta);
      expect(llamadas).toContainEqual(
        expect.objectContaining({ method: 'DELETE', url: expect.stringContaining('ev-tarea') }),
      );
      expect(deleteOne).toHaveBeenCalled();
    });

    it('no publica nada a usuarios del portal de clientes', async () => {
      const { service } = armar({
        usuario: { estudioId, clienteId: clienteA._id },
        vencimientos: [vencimiento(clienteA)],
      });
      const llamadas = mockFetch();
      await service.publicarParaCuenta(cuenta);
      expect(llamadas).toHaveLength(0);
    });
  });
});
