import mongoose, { Connection, Model, Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Cliente, ClienteSchema } from '../clientes/schemas/cliente.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import {
  EstadoTarea,
  TareaPresentacion,
  TareaPresentacionDocument,
  TareaPresentacionSchema,
} from './schemas/tarea-presentacion.schema';
import {
  TareaAutomatica,
  TareaAutomaticaDocument,
  TareaAutomaticaSchema,
} from './schemas/tarea-automatica.schema';
import {
  TareaAdjunto,
  TareaAdjuntoDocument,
  TareaAdjuntoSchema,
} from './schemas/tarea-adjunto.schema';
import {
  TareasAutomaticasService,
  fechaPorDiaDeSemana,
  fechasDeLaTarjeta,
  tocaEnElMes,
} from './tareas-automaticas.service';

const dia = (fecha?: Date) => fecha?.toISOString().slice(0, 10);

describe('fechas de las tareas automáticas', () => {
  it('calcula el N.º día de la semana del mes', () => {
    // Diciembre 2026 empieza un martes: 1.º viernes = 4, 3.º viernes = 18, último viernes = 25.
    expect(dia(fechaPorDiaDeSemana('2026-12', 1, 5))).toBe('2026-12-04');
    expect(dia(fechaPorDiaDeSemana('2026-12', 3, 5))).toBe('2026-12-18');
    expect(dia(fechaPorDiaDeSemana('2026-12', 5, 5))).toBe('2026-12-25');
  });

  it('día 31 es fin de mes, y un vencimiento menor al día de creación pasa al mes siguiente', () => {
    const base = { meses: [], diaInicio: 1 };
    expect(dia(fechasDeLaTarjeta({ ...base, diaVencimiento: 31 }, '2027-02').fechaHasta)).toBe(
      '2027-02-28',
    );
    expect(
      dia(fechasDeLaTarjeta({ meses: [], diaInicio: 20, diaVencimiento: 5 }, '2026-12').fechaHasta),
    ).toBe('2027-01-05');
    expect(fechasDeLaTarjeta(base, '2026-12').fechaHasta).toBeUndefined();
  });

  it('sin meses cargados toca todos los meses', () => {
    expect(tocaEnElMes({ meses: [] }, 7)).toBe(true);
    expect(tocaEnElMes({ meses: [1, 7] }, 7)).toBe(true);
    expect(tocaEnElMes({ meses: [1, 7] }, 8)).toBe(false);
  });
});

describe('TareasAutomaticasService', () => {
  let mongod: MongoMemoryServer;
  let connection: Connection;
  let plantillas: Model<TareaAutomaticaDocument>;
  let tareas: Model<TareaPresentacionDocument>;
  let adjuntos: Model<TareaAdjuntoDocument>;
  let service: TareasAutomaticasService;
  const estudioId = new Types.ObjectId();

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    connection = mongoose.createConnection(mongod.getUri());
    await connection.asPromise();
    // Los usa el populate de cliente y asignados.
    connection.model(Cliente.name, ClienteSchema);
    connection.model(User.name, UserSchema);
    plantillas = connection.model(TareaAutomatica.name, TareaAutomaticaSchema) as never;
    tareas = connection.model(TareaPresentacion.name, TareaPresentacionSchema) as never;
    adjuntos = connection.model(TareaAdjunto.name, TareaAdjuntoSchema) as never;
    service = new TareasAutomaticasService(plantillas, tareas, adjuntos);
  }, 120000);

  afterAll(async () => {
    await connection?.close();
    await mongod?.stop();
  });

  beforeEach(async () => {
    await plantillas.deleteMany({});
    await adjuntos.deleteMany({});
    await tareas.deleteMany({});
  });

  it('crea una tarjeta sin cliente por mes y no la repite, aunque la tarjeta se borre', async () => {
    await plantillas.create({
      estudioId,
      titulo: 'VEPs monotributo',
      descripcion: 'S/ hoja VEPs',
      diaVencimiento: 8,
      checklist: [{ texto: 'Enviar', completado: false }],
    });

    expect(await service.generar('2026-12', 1)).toBe(1);
    const tarjeta = await tareas.findOne({}).exec();
    expect(tarjeta).toMatchObject({
      titulo: 'VEPs monotributo',
      descripcion: 'S/ hoja VEPs',
      periodo: '2026-12',
      estado: EstadoTarea.PENDIENTE,
    });
    expect(tarjeta?.clienteId).toBeUndefined();
    expect(dia(tarjeta?.fechaDesde)).toBe('2026-12-01');
    expect(dia(tarjeta?.fechaHasta)).toBe('2026-12-08');
    expect(tarjeta?.checklist[0].texto).toBe('Enviar');

    await tareas.deleteMany({});
    expect(await service.generar('2026-12', 2)).toBe(0);
    expect(await service.generar('2027-01', 1)).toBe(1);
  });

  it('cada 60 días: crea mes por medio desde el mes de arranque, sin mirar los meses', async () => {
    await plantillas.create({
      estudioId,
      titulo: 'VEP IVA diferido',
      cadaMeses: 2,
      desdePeriodo: '2026-12',
      meses: [7],
    });

    expect(await service.generar('2026-11', 1)).toBe(0);
    expect(await service.generar('2026-12', 1)).toBe(1);
    expect(await service.generar('2027-01', 1)).toBe(0);
    expect(await service.generar('2027-02', 1)).toBe(1);
    expect(await service.generar('2027-03', 1)).toBe(0);
    expect(await service.generar('2027-04', 1)).toBe(1);
    expect((await tareas.find({}).exec()).map((t) => t.periodo).sort()).toEqual([
      '2026-12',
      '2027-02',
      '2027-04',
    ]);
  });

  it('pasar de cada 60 días a mensual vuelve a crear todos los meses', async () => {
    const creada = await service.create(
      { titulo: 'VEP', cadaMeses: 2, desdePeriodo: '2031-01' },
      estudioId,
    );
    expect(await service.generar('2031-02', 1)).toBe(0);
    await service.update(String(creada!._id), { cadaMeses: null, desdePeriodo: null }, estudioId);
    expect(await service.generar('2031-02', 1)).toBe(1);
  });

  it('no crea las pausadas, las de otro mes ni las que se crean más adelante en el mes', async () => {
    await plantillas.create([
      { estudioId, titulo: 'Pausada', pausada: true },
      { estudioId, titulo: 'Solo julio', meses: [7] },
      { estudioId, titulo: 'Se crea el 15', diaInicio: 15 },
    ]);

    expect(await service.generar('2026-12', 1)).toBe(0);
    expect(await service.generar('2026-12', 15)).toBe(1);
    expect((await tareas.findOne({}).exec())?.titulo).toBe('Se crea el 15');
  });

  it('al darla de alta crea ya la tarjeta del mes, y al editarla actualiza la tarjeta abierta', async () => {
    const creada = await service.create(
      { titulo: 'Liquidación de sueldos', diaVencimiento: 27, checklist: [{ texto: 'Recibos' }] },
      estudioId,
    );
    const tarjeta = await tareas.findOne({ tareaAutomaticaId: creada!._id }).exec();
    expect(tarjeta?.titulo).toBe('Liquidación de sueldos');
    tarjeta!.checklist[0].completado = true;
    await tarjeta!.save();

    await service.update(
      creada!._id.toString(),
      {
        titulo: 'Liquidación de sueldos y jornales',
        descripcion: 'Ver planilla',
        diaVencimiento: 28,
        checklist: [{ texto: 'Recibos' }, { texto: 'Libro' }],
      },
      estudioId,
    );

    const todas = await tareas.find({}).exec();
    expect(todas).toHaveLength(1);
    expect(todas[0].titulo).toBe('Liquidación de sueldos y jornales');
    expect(todas[0].descripcion).toBe('Ver planilla');
    expect(todas[0].fechaHasta?.getUTCDate()).toBe(28);
    expect(todas[0].checklist.map((i) => [i.texto, i.completado])).toEqual([
      ['Recibos', true],
      ['Libro', false],
    ]);
  });

  it('editar no toca las tarjetas ya presentadas; pausar y eliminar dejan de crearlas', async () => {
    const creada = await service.create({ titulo: 'F 572 web' }, estudioId);
    await tareas.updateMany({}, { estado: EstadoTarea.PRESENTADO }).exec();

    await service.update(
      creada!._id.toString(),
      { titulo: 'Otro título', pausada: true },
      estudioId,
    );
    expect((await tareas.findOne({}).exec())?.titulo).toBe('F 572 web');
    expect(await service.generar('2027-01', 1)).toBe(0);

    await service.update(creada!._id.toString(), { pausada: false }, estudioId);
    await service.remove(creada!._id.toString(), estudioId);
    expect(await service.generar('2027-02', 1)).toBe(0);
    expect(await tareas.countDocuments({}).exec()).toBe(1);
  });

  it('editar solo lleva a la tarjeta lo que cambió: lo tocado a mano en el tablero queda', async () => {
    const creada = await service.create(
      {
        titulo: 'VEP monotributo',
        diaVencimiento: 8,
        etiquetas: [{ texto: 'ARCA', color: '#111111' }],
        checklist: [{ texto: 'Generar VEP' }],
      },
      estudioId,
    );
    const id = creada!._id.toString();
    const tarjeta = await tareas.findOne({ tareaAutomaticaId: creada!._id }).exec();
    // Cambios a mano en el tablero.
    tarjeta!.descripcion = 'Nota de la contadora';
    tarjeta!.fechaHasta = new Date(Date.UTC(2030, 0, 12));
    tarjeta!.etiquetas.push({ texto: 'Urgente', color: '#ff0000' });
    tarjeta!.checklist.push({ texto: 'Avisar al cliente', completado: true });
    await tarjeta!.save();

    await service.update(id, { titulo: 'VEP monotributo (nuevo)', diaVencimiento: 8 }, estudioId);
    let actual = await tareas.findById(tarjeta!._id).exec();
    expect(actual?.titulo).toBe('VEP monotributo (nuevo)');
    expect(actual?.descripcion).toBe('Nota de la contadora');
    expect(dia(actual?.fechaHasta)).toBe('2030-01-12');
    expect(actual?.etiquetas.map((e) => e.texto)).toEqual(['ARCA', 'Urgente']);

    // Se puede volver a editar las veces que haga falta: ahora cambian etiquetas y checklist.
    await service.update(
      id,
      {
        etiquetas: [{ texto: 'AGIP', color: '#222222' }],
        checklist: [{ texto: 'Generar VEP' }, { texto: 'Enviar comprobante' }],
      },
      estudioId,
    );
    actual = await tareas.findById(tarjeta!._id).exec();
    expect(actual?.etiquetas.map((e) => e.texto)).toEqual(['AGIP', 'Urgente']);
    expect(actual?.checklist.map((i) => [i.texto, i.completado])).toEqual([
      ['Generar VEP', false],
      ['Enviar comprobante', false],
      ['Avisar al cliente', true],
    ]);
    expect(actual?.descripcion).toBe('Nota de la contadora');
  });

  it('los adjuntos de la tarea programada van a la tarjeta abierta y a las que se creen después', async () => {
    const creada = await service.create({ titulo: 'Con instructivo' }, estudioId);
    const id = creada!._id.toString();
    const archivo = {
      nombre: 'paso.png',
      contentType: 'image/png',
      contenidoBase64: 'AAAA',
      tamanioBytes: 3,
    };

    const adjunto = await service.addAdjunto(id, archivo, estudioId);
    expect(await service.findAdjuntos(id, estudioId)).toHaveLength(1);
    const tarjeta = await tareas.findOne({ tareaAutomaticaId: creada!._id }).exec();
    const copias = await adjuntos.find({ tareaId: tarjeta!._id }).exec();
    expect(copias).toHaveLength(1);
    expect(tarjeta?.portadaAdjuntoId?.equals(copias[0]._id)).toBe(true);

    // Uno subido a mano a la tarjeta no se toca al quitar el de la tarea programada.
    await adjuntos.create({
      ...archivo,
      nombre: 'manual.pdf',
      contentType: 'application/pdf',
      tareaId: tarjeta!._id,
      estudioId,
    });
    expect(await service.generar('2031-05', 1)).toBe(1);
    const futura = await tareas.findOne({ periodo: '2031-05' }).exec();
    expect(await adjuntos.countDocuments({ tareaId: futura!._id })).toBe(1);

    await service.removeAdjunto(id, adjunto._id.toString(), estudioId);
    expect(await service.findAdjuntos(id, estudioId)).toHaveLength(0);
    const quedan = await adjuntos.find({ tareaId: tarjeta!._id }).exec();
    expect(quedan.map((a) => a.nombre)).toEqual(['manual.pdf']);
    expect((await tareas.findById(tarjeta!._id).exec())?.portadaAdjuntoId).toBeUndefined();
  });
});
