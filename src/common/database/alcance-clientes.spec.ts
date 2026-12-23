/* eslint-disable @typescript-eslint/no-unsafe-return */
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Connection, Schema, Types } from 'mongoose';
import {
  alcanceClientesContext,
  alcanceClientesPlugin,
  sinAlcanceClientes,
} from './alcance-clientes';

describe('alcanceClientesPlugin', () => {
  let mongod: MongoMemoryServer;
  let connection: Connection;

  let Cliente: mongoose.Model<any>;

  let Tarea: mongoose.Model<any>;

  let Gasto: mongoose.Model<any>;

  let TareaPresentacion: mongoose.Model<any>;
  const yo = new Types.ObjectId();
  let mio: Types.ObjectId;
  let ajeno: Types.ObjectId;

  const comoColaborador = <T>(fn: () => Promise<T>) =>
    alcanceClientesContext.run({ userId: yo.toString(), clienteIds: [mio] }, fn);

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    connection = mongoose.createConnection(mongod.getUri());
    connection.plugin(alcanceClientesPlugin);
    await connection.asPromise();
    Cliente = connection.model(
      'Cliente',
      new Schema({ nombre: String, responsableIds: [Schema.Types.ObjectId] }),
    );
    Tarea = connection.model(
      'Tarea',
      new Schema({ titulo: String, clienteId: { type: Schema.Types.ObjectId, ref: 'Cliente' } }),
    );
    Gasto = connection.model('Gasto', new Schema({ nombre: String }));
    mio = (await Cliente.create({ nombre: 'Mío', responsableIds: [yo] }))._id;
    ajeno = (await Cliente.create({ nombre: 'Ajeno', responsableIds: [] }))._id;
    await Tarea.create([
      { titulo: 'de mi cliente', clienteId: mio },
      { titulo: 'de otro', clienteId: ajeno },
      { titulo: 'del estudio' },
    ]);
    TareaPresentacion = connection.model(
      'TareaPresentacion',
      new Schema({
        titulo: String,
        clienteId: { type: Schema.Types.ObjectId, ref: 'Cliente' },
        asignados: [Schema.Types.ObjectId],
      }),
    );
    await TareaPresentacion.create([
      { titulo: 'de mi cliente', clienteId: mio },
      { titulo: 'de otro', clienteId: ajeno },
      { titulo: 'del estudio' },
    ]);
    await Gasto.create({ nombre: 'alquiler' });
  }, 60000);

  afterAll(async () => {
    await connection.close();
    await mongod.stop();
  });

  it('sin contexto (Contadora, crons) no filtra nada', async () => {
    expect(await Cliente.countDocuments()).toBe(2);
    expect(await Tarea.countDocuments()).toBe(3);
  });

  it('el colaborador solo ve sus clientes y lo de sus clientes', async () => {
    await comoColaborador(async () => {
      expect((await Cliente.find().lean()).map((c) => c.nombre)).toEqual(['Mío']);
      expect(await Cliente.countDocuments()).toBe(1);
      expect(await Cliente.findById(ajeno)).toBeNull();
      expect((await Tarea.find().sort({ titulo: 1 }).lean()).map((t) => t.titulo)).toEqual([
        'de mi cliente',
        'del estudio',
      ]);
      expect(await Tarea.findOne({ titulo: 'de otro' })).toBeNull();
      expect(await Tarea.aggregate([{ $count: 'n' }])).toEqual([{ n: 2 }]);
      // Los modelos sin cliente no cambian.
      expect(await Gasto.countDocuments()).toBe(1);
    });
  });

  it('las tarjetas del tablero sin cliente (del estudio) las ve solo la Contadora', async () => {
    expect(await TareaPresentacion.countDocuments()).toBe(3);
    await comoColaborador(async () => {
      expect((await TareaPresentacion.find().lean()).map((t) => t.titulo)).toEqual([
        'de mi cliente',
      ]);
      expect(await TareaPresentacion.findOne({ titulo: 'del estudio' })).toBeNull();
      expect(await TareaPresentacion.aggregate([{ $count: 'n' }])).toEqual([{ n: 1 }]);
      await TareaPresentacion.updateOne({ titulo: 'del estudio' }, { titulo: 'pisada' });
      await TareaPresentacion.deleteOne({ titulo: 'del estudio' });
      // En los demás modelos, lo del estudio lo sigue viendo.
      expect(await Tarea.findOne({ titulo: 'del estudio' })).not.toBeNull();
    });
    expect(await TareaPresentacion.countDocuments({ titulo: 'del estudio' })).toBe(1);
  });

  it('una tarjeta sin cliente asignada al colaborador sí la ve (sus pendientes), no la de otra persona', async () => {
    await TareaPresentacion.create([
      { titulo: 'mi pendiente', asignados: [yo] },
      { titulo: 'pendiente ajeno', asignados: [new Types.ObjectId()] },
    ]);
    await comoColaborador(async () => {
      const titulos = (await TareaPresentacion.find().lean()).map((t) => t.titulo);
      expect(titulos).toContain('mi pendiente');
      expect(titulos).not.toContain('pendiente ajeno');
      expect(titulos).not.toContain('del estudio');
      await TareaPresentacion.updateOne({ titulo: 'pendiente ajeno' }, { titulo: 'pisado' });
      await TareaPresentacion.updateOne(
        { titulo: 'mi pendiente' },
        { titulo: 'mi pendiente editado' },
      );
    });
    expect(await TareaPresentacion.countDocuments({ titulo: 'pendiente ajeno' })).toBe(1);
    expect(await TareaPresentacion.countDocuments({ titulo: 'mi pendiente editado' })).toBe(1);
    await TareaPresentacion.deleteMany({ titulo: /pendiente/ });
  });

  it('no puede modificar ni borrar lo de un cliente ajeno', async () => {
    await comoColaborador(async () => {
      await Tarea.updateOne({ titulo: 'de otro' }, { titulo: 'pisada' });
      await Tarea.deleteOne({ titulo: 'de otro' });
      await Cliente.updateOne({ _id: ajeno }, { nombre: 'pisado' });
    });
    expect(await Tarea.countDocuments({ titulo: 'de otro' })).toBe(1);
    expect((await Cliente.findById(ajeno))?.nombre).toBe('Ajeno');
  });

  it('al traer el cliente de una tarea ajena no lo revela', async () => {
    await comoColaborador(async () => {
      const todas = await sinAlcanceClientes(() => Tarea.find({ titulo: 'de otro' }).exec());
      expect(todas).toHaveLength(1);
      const poblada = await todas[0].populate('clienteId');
      expect(poblada.clienteId).toBeNull();
    });
  });

  it('el cliente que da de alta queda a su cargo y lo ve enseguida', async () => {
    await comoColaborador(async () => {
      const nuevo = await Cliente.create({ nombre: 'Nuevo', responsableIds: [] });
      expect(nuevo.responsableIds.map(String)).toEqual([yo.toString()]);
      expect(await Cliente.findById(nuevo._id)).not.toBeNull();
      await sinAlcanceClientes(() => Cliente.deleteOne({ _id: nuevo._id }).exec());
    });
  });
});
