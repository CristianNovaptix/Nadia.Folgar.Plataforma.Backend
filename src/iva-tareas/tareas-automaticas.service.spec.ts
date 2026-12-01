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
    service = new TareasAutomaticasService(plantillas, tareas);
  }, 120000);

  afterAll(async () => {
    await connection?.close();
    await mongod?.stop();
  });

  beforeEach(async () => {
    await plantillas.deleteMany({});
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
});
