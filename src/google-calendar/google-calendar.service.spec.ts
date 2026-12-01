import { Types } from 'mongoose';
import { GoogleCalendarService } from './google-calendar.service';

const execDe = <T>(valor: T) => ({ exec: jest.fn().mockResolvedValue(valor) });

function armarServicio(opciones: {
  reunion?: Record<string, unknown> | null;
  cuentas?: unknown[];
  usuarios?: unknown[];
  cuentaPorCanal?: unknown;
}) {
  const cuentaModel = {
    updateOne: jest.fn(() => execDe(undefined)),
    find: jest.fn(() => ({
      ...execDe(opciones.cuentas ?? []),
      select: () => ({ lean: () => execDe([]) }),
    })),
    findOne: jest.fn(() => execDe(opciones.cuentaPorCanal ?? null)),
    findById: jest.fn(() => execDe(opciones.cuentaPorCanal ?? null)),
  };
  const reunionModel = {
    findOne: jest.fn(() => execDe(opciones.reunion ?? null)),
    findById: jest.fn(() => ({ populate: () => execDe(opciones.reunion ?? null) })),
    updateOne: jest.fn(() => execDe(undefined)),
  };
  const userModel = {
    find: jest.fn(() => ({ select: () => ({ lean: () => execDe(opciones.usuarios ?? []) }) })),
  };
  const publicacionModel = { updateOne: jest.fn(() => execDe(undefined)) };
  const config = {
    get: jest.fn(
      (k: string) => ({ GOOGLE_OAUTH_CLIENT_ID: 'id', GOOGLE_OAUTH_CLIENT_SECRET: 'secret' })[k],
    ),
  };
  const cipher = { decrypt: jest.fn(() => 'refresh') };
  const realtime = { emitToUsuario: jest.fn(), emitToEstudio: jest.fn() };
  const service = new GoogleCalendarService(
    cuentaModel as never,
    reunionModel as never,
    userModel as never,
    publicacionModel as never,
    config as never,
    {} as never,
    cipher as never,
    realtime as never,
  );
  return { service, cuentaModel, reunionModel, publicacionModel, realtime };
}

type LlamadaFetch = { url: string; method: string; body?: Record<string, unknown> };

function mockFetch(respuestas: (url: string, method: string) => unknown) {
  const llamadas: LlamadaFetch[] = [];
  global.fetch = jest.fn((url: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? 'GET';
    llamadas.push({
      url,
      method,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    const data = url.includes('oauth2')
      ? { access_token: 'token', expires_in: 3600 }
      : respuestas(url, method);
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(data) });
  }) as never;
  return llamadas;
}

describe('GoogleCalendarService — cambios desde Google', () => {
  const creador = new Types.ObjectId();
  const invitado = new Types.ObjectId();
  const estudioId = new Types.ObjectId();

  function reunionLegacy() {
    return {
      _id: new Types.ObjectId(),
      estudioId,
      titulo: 'Reunión',
      fecha: new Date('2026-10-20T13:00:00.000Z'),
      enlace: undefined as string | undefined,
      enPapelera: false,
      creadoPor: creador,
      miembros: [invitado],
      googleEventos: [
        { userId: creador, eventId: 'ev-creador' },
        { userId: invitado, eventId: 'ev-invitado' },
      ] as Array<{ userId: Types.ObjectId; eventId: string; organizador?: boolean }>,
      save: jest.fn(),
    };
  }

  function reunionConInvitaciones() {
    return {
      ...reunionLegacy(),
      googleEventos: [{ userId: creador, eventId: 'ev-1', organizador: true }] as Array<{
        userId: Types.ObjectId;
        eventId: string;
        organizador?: boolean;
      }>,
    };
  }

  const cambios = (items: unknown[]) => () => ({ items, nextSyncToken: 'nuevo-token' });

  const cuenta = (userId: Types.ObjectId, syncToken?: string) =>
    ({
      _id: new Types.ObjectId(),
      userId,
      refreshTokenCifrado: `x-${userId.toString()}`,
      syncToken,
    }) as never;

  it('la primera lectura solo guarda el syncToken, sin aplicar nada ni avisar', async () => {
    const reunion = reunionLegacy();
    const { service, cuentaModel, realtime } = armarServicio({ reunion });
    mockFetch(cambios([{ id: 'ev-creador', summary: 'Otro título' }]));
    await service.sincronizarCuentaDesdeGoogle(cuenta(creador));
    expect(reunion.save).not.toHaveBeenCalled();
    expect(cuentaModel.updateOne).toHaveBeenCalledWith(expect.anything(), {
      $set: expect.objectContaining({ syncToken: 'nuevo-token' }),
    });
    expect(realtime.emitToUsuario).not.toHaveBeenCalled();
  });

  it('copia del esquema anterior movida en Google: actualiza la reunión y la pasa a invitaciones', async () => {
    const reunion = reunionLegacy();
    const { service } = armarServicio({ reunion });
    const sincronizarReunion = jest.spyOn(service, 'sincronizarReunion').mockResolvedValue();
    mockFetch(
      cambios([
        {
          id: 'ev-invitado',
          summary: 'Reunión movida',
          start: { dateTime: '2026-10-21T15:00:00-03:00' },
        },
      ]),
    );
    await service.sincronizarCuentaDesdeGoogle(cuenta(invitado, 'token-viejo'));
    expect(reunion.titulo).toBe('Reunión movida');
    expect(reunion.fecha.toISOString()).toBe('2026-10-21T18:00:00.000Z');
    expect(reunion.save).toHaveBeenCalled();
    expect(sincronizarReunion).toHaveBeenCalledWith(reunion._id);
  });

  it('la organizadora la mueve en Google: actualiza la reunión sin reenviar nada y avisa a la Agenda', async () => {
    const reunion = reunionConInvitaciones();
    const { service, realtime } = armarServicio({ reunion });
    const sincronizarReunion = jest.spyOn(service, 'sincronizarReunion').mockResolvedValue();
    mockFetch(
      cambios([
        { id: 'ev-1', summary: 'Reunión', start: { dateTime: '2026-10-22T10:00:00-03:00' } },
      ]),
    );
    await service.sincronizarCuentaDesdeGoogle(cuenta(creador, 't'));
    expect(reunion.fecha.toISOString()).toBe('2026-10-22T13:00:00.000Z');
    expect(reunion.save).toHaveBeenCalled();
    expect(sincronizarReunion).not.toHaveBeenCalled();
    expect(realtime.emitToUsuario).toHaveBeenCalledWith(
      creador.toString(),
      'agenda:actualizada',
      expect.anything(),
    );
    expect(realtime.emitToEstudio).toHaveBeenCalledWith(
      estudioId.toString(),
      'agenda:actualizada',
      expect.anything(),
    );
  });

  it('una invitada rechaza desde Google: deja de ser miembro', async () => {
    const reunion = reunionConInvitaciones();
    const { service } = armarServicio({ reunion, usuarios: [{ _id: invitado }] });
    mockFetch(
      cambios([
        {
          id: 'ev-1',
          summary: 'Reunión',
          start: { dateTime: '2026-10-20T13:00:00.000Z' },
          attendees: [{ email: 'ana@folgar.com.ar', responseStatus: 'declined' }],
        },
      ]),
    );
    await service.sincronizarCuentaDesdeGoogle(cuenta(creador, 't'));
    expect(reunion.miembros).toHaveLength(0);
    expect(reunion.save).toHaveBeenCalled();
  });

  it('sin cambios reales no guarda nada (evita el rebote de la propia sincronización)', async () => {
    const reunion = reunionConInvitaciones();
    const { service, realtime } = armarServicio({ reunion });
    mockFetch(
      cambios([
        { id: 'ev-1', summary: 'Reunión', start: { dateTime: '2026-10-20T13:00:00.000Z' } },
      ]),
    );
    await service.sincronizarCuentaDesdeGoogle(cuenta(creador, 't'));
    expect(reunion.save).not.toHaveBeenCalled();
    expect(realtime.emitToEstudio).not.toHaveBeenCalled();
  });

  it('si quien la organiza borra el evento, la reunión va a la papelera', async () => {
    const reunion = reunionConInvitaciones();
    const { service } = armarServicio({ reunion });
    jest.spyOn(service, 'sincronizarReunion').mockResolvedValue();
    mockFetch(cambios([{ id: 'ev-1', status: 'cancelled' }]));
    await service.sincronizarCuentaDesdeGoogle(cuenta(creador, 't'));
    expect(reunion.enPapelera).toBe(true);
    expect(reunion.save).toHaveBeenCalled();
  });

  it('si una invitada borra su copia del esquema anterior, deja de ser miembro', async () => {
    const reunion = reunionLegacy();
    const { service } = armarServicio({ reunion });
    jest.spyOn(service, 'sincronizarReunion').mockResolvedValue();
    mockFetch(cambios([{ id: 'ev-invitado', status: 'cancelled' }]));
    await service.sincronizarCuentaDesdeGoogle(cuenta(invitado, 't'));
    expect(reunion.enPapelera).toBe(false);
    expect(reunion.miembros).toHaveLength(0);
    expect(reunion.googleEventos.map((e) => e.eventId)).toEqual(['ev-creador']);
  });

  it('si borra desde Google un vencimiento publicado, queda descartado y no se toca la reunión', async () => {
    const { service, publicacionModel, reunionModel } = armarServicio({});
    mockFetch(
      cambios([
        {
          id: 'ev-v',
          status: 'cancelled',
          extendedProperties: { private: { folgarTipo: 'vencimiento' } },
        },
      ]),
    );
    await service.sincronizarCuentaDesdeGoogle(cuenta(creador, 't'));
    expect(publicacionModel.updateOne).toHaveBeenCalledWith(
      { userId: creador, eventId: 'ev-v' },
      { $set: { descartado: true } },
    );
    expect(reunionModel.findOne).not.toHaveBeenCalled();
  });
});

describe('GoogleCalendarService — reuniones como invitaciones', () => {
  const creador = new Types.ObjectId();
  const invitada = new Types.ObjectId();

  it('crea un solo evento en el calendario de quien la creó, invita al resto y borra las copias viejas', async () => {
    const reunion = {
      _id: new Types.ObjectId(),
      titulo: 'Revisión balance',
      fecha: new Date('2026-12-10T13:00:00.000Z'),
      enPapelera: false,
      creadoPor: creador,
      miembros: [invitada],
      googleEventos: [
        { userId: creador, eventId: 'copia-creador' },
        { userId: invitada, eventId: 'copia-invitada' },
      ],
    };
    const cuentas = [
      { userId: creador, email: 'nadia@gmail.com', refreshTokenCifrado: 'rc' },
      { userId: invitada, email: 'daiana@gmail.com', refreshTokenCifrado: 'ri' },
    ];
    const { service, reunionModel } = armarServicio({
      reunion,
      cuentas,
      usuarios: [{ _id: invitada, nombre: 'Daiana', email: 'daiana@folgar.com.ar' }],
    });
    const llamadas = mockFetch((_url, method) => (method === 'POST' ? { id: 'nuevo' } : {}));

    await service.sincronizarReunion(reunion._id);

    const borrados = llamadas.filter((l) => l.method === 'DELETE').map((l) => l.url);
    expect(borrados).toEqual([
      expect.stringContaining('copia-creador?sendUpdates=none'),
      expect.stringContaining('copia-invitada?sendUpdates=none'),
    ]);
    const creado = llamadas.find(
      (l) => l.method === 'POST' && l.url.includes('/events?sendUpdates=all'),
    );
    expect(creado?.body).toMatchObject({
      summary: 'Revisión balance',
      attendees: [
        { email: 'daiana@gmail.com', displayName: 'Daiana', responseStatus: 'needsAction' },
      ],
      extendedProperties: { shared: { folgarReunionId: reunion._id.toString() } },
    });
    expect(reunionModel.updateOne).toHaveBeenCalledWith(
      { _id: reunion._id },
      { $set: { googleEventos: [{ userId: creador, eventId: 'nuevo', organizador: true }] } },
    );
  });
});

describe('GoogleCalendarService — avisos de push', () => {
  const userId = new Types.ObjectId();
  const cuentaConCanal = {
    _id: new Types.ObjectId(),
    userId,
    canalId: 'canal-1',
    canalToken: 'secreto',
    canalResourceId: 'recurso-1',
    refreshTokenCifrado: 'r',
  };

  afterEach(() => jest.useRealTimers());

  it('descarta avisos con token inválido', async () => {
    jest.useFakeTimers();
    const { service } = armarServicio({ cuentaPorCanal: cuentaConCanal });
    const sincronizar = jest.spyOn(service, 'sincronizarCuentaDesdeGoogle').mockResolvedValue();
    await service.recibirAviso({
      canalId: 'canal-1',
      token: 'otro',
      resourceId: 'recurso-1',
      estado: 'exists',
    });
    await jest.advanceTimersByTimeAsync(5000);
    expect(sincronizar).not.toHaveBeenCalled();
  });

  it('ignora el aviso "sync" de un canal recién creado', async () => {
    jest.useFakeTimers();
    const { service } = armarServicio({ cuentaPorCanal: cuentaConCanal });
    const sincronizar = jest.spyOn(service, 'sincronizarCuentaDesdeGoogle').mockResolvedValue();
    await service.recibirAviso({
      canalId: 'canal-1',
      token: 'secreto',
      resourceId: 'recurso-1',
      estado: 'sync',
    });
    await jest.advanceTimersByTimeAsync(5000);
    expect(sincronizar).not.toHaveBeenCalled();
  });

  it('junta varios avisos seguidos en una sola lectura de cambios', async () => {
    jest.useFakeTimers();
    const { service } = armarServicio({ cuentaPorCanal: cuentaConCanal });
    const sincronizar = jest.spyOn(service, 'sincronizarCuentaDesdeGoogle').mockResolvedValue();
    const aviso = {
      canalId: 'canal-1',
      token: 'secreto',
      resourceId: 'recurso-1',
      estado: 'exists',
    };
    await service.recibirAviso(aviso);
    await service.recibirAviso(aviso);
    await service.recibirAviso(aviso);
    await jest.advanceTimersByTimeAsync(5000);
    expect(sincronizar).toHaveBeenCalledTimes(1);
  });
});
