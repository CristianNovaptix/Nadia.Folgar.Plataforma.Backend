import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Connection, Model, Types } from 'mongoose';
import { AlmacenArchivos, usarAlmacenArchivos } from './almacen-archivos';
import { archivoEnS3Plugin } from './archivo-en-s3.plugin';

class BucketEnMemoria implements AlmacenArchivos {
  objetos = new Map<string, { contenido: Buffer; contentType?: string }>();
  guardar(key: string, contenido: Buffer, contentType?: string): Promise<void> {
    this.objetos.set(key, { contenido, contentType });
    return Promise.resolve();
  }
  leer(key: string): Promise<Buffer> {
    const objeto = this.objetos.get(key);
    return objeto
      ? Promise.resolve(objeto.contenido)
      : Promise.reject(new Error(`NoSuchKey ${key}`));
  }
  borrar(key: string): Promise<void> {
    this.objetos.delete(key);
    return Promise.resolve();
  }
}

interface Archivo {
  _id: Types.ObjectId;
  nombre: string;
  contentType: string;
  contenidoBase64?: string;
  archivoKey?: string;
}

const PDF = Buffer.from('%PDF-1.4 prueba').toString('base64');
const OTRO = Buffer.from('otro archivo').toString('base64');

describe('archivoEnS3Plugin', () => {
  let mongod: MongoMemoryServer;
  let conexion: Connection;
  let Archivos: Model<Archivo>;
  let bucket: BucketEnMemoria;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    conexion = await mongoose.createConnection(mongod.getUri()).asPromise();
    const schema = new mongoose.Schema<Archivo>({
      nombre: String,
      contentType: String,
      contenidoBase64: String,
    });
    schema.plugin(archivoEnS3Plugin, { campo: 'contenidoBase64', carpeta: 'documentos' });
    Archivos = conexion.model<Archivo>('Archivo', schema);
  });

  afterAll(async () => {
    usarAlmacenArchivos(undefined);
    await conexion.close();
    await mongod.stop();
  });

  beforeEach(async () => {
    bucket = new BucketEnMemoria();
    usarAlmacenArchivos(bucket);
    await Archivos.deleteMany({});
  });

  it('al crear sube el archivo a S3, en Mongo queda solo la key y la respuesta trae el contenido', async () => {
    const creado = await Archivos.create({
      nombre: 'a.pdf',
      contentType: 'application/pdf',
      contenidoBase64: PDF,
    });

    expect(creado.contenidoBase64).toBe(PDF);
    expect(creado.archivoKey).toBe(`documentos/${String(creado._id)}`);
    expect(bucket.objetos.get(creado.archivoKey!)?.contentType).toBe('application/pdf');
    const crudo = await conexion.db!.collection('archivos').findOne({ _id: creado._id });
    expect(crudo?.contenidoBase64).toBeUndefined();
    expect(crudo?.archivoKey).toBe(creado.archivoKey);
  });

  it('al leer trae el contenido de S3, también con lean y con proyección que lo elige', async () => {
    const creado = await Archivos.create({
      nombre: 'a.pdf',
      contentType: 'application/pdf',
      contenidoBase64: PDF,
    });

    expect((await Archivos.findById(creado._id).exec())?.contenidoBase64).toBe(PDF);
    expect((await Archivos.find().lean().exec())[0].contenidoBase64).toBe(PDF);
    const soloContenido = await Archivos.find({}, 'contentType contenidoBase64').exec();
    expect(soloContenido[0].contenidoBase64).toBe(PDF);
  });

  it('no va a S3 si la consulta excluye o no elige el contenido', async () => {
    await Archivos.create({
      nombre: 'a.pdf',
      contentType: 'application/pdf',
      contenidoBase64: PDF,
    });
    const leer = jest.spyOn(bucket, 'leer');

    const sinContenido = await Archivos.find({}, { contenidoBase64: 0 }).exec();
    const soloNombre = await Archivos.find({}, 'nombre').lean().exec();

    expect(sinContenido[0].contenidoBase64).toBeUndefined();
    expect(soloNombre[0].contenidoBase64).toBeUndefined();
    expect(leer).not.toHaveBeenCalled();
  });

  it('guardar de nuevo un documento leído no vuelve a subir ni persiste el contenido', async () => {
    const creado = await Archivos.create({
      nombre: 'a.pdf',
      contentType: 'application/pdf',
      contenidoBase64: PDF,
    });
    const guardar = jest.spyOn(bucket, 'guardar');

    const leido = await Archivos.findById(creado._id).exec();
    leido!.nombre = 'renombrado.pdf';
    await leido!.save();

    expect(guardar).not.toHaveBeenCalled();
    const crudo = await conexion.db!.collection('archivos').findOne({ _id: creado._id });
    expect(crudo?.nombre).toBe('renombrado.pdf');
    expect(crudo?.contenidoBase64).toBeUndefined();
  });

  it('una copia (create con el contenido leído) queda con su propio archivo en S3', async () => {
    const original = await Archivos.create({
      nombre: 'a.pdf',
      contentType: 'application/pdf',
      contenidoBase64: PDF,
    });
    const leido = await Archivos.findById(original._id).exec();

    const copia = await Archivos.create({
      nombre: 'copia.pdf',
      contentType: 'application/pdf',
      contenidoBase64: leido!.contenidoBase64,
    });
    await original.deleteOne();

    expect(copia.archivoKey).not.toBe(original.archivoKey);
    expect((await Archivos.findById(copia._id).exec())?.contenidoBase64).toBe(PDF);
  });

  it('al borrar el documento o con deleteMany borra también el archivo del bucket', async () => {
    const a = await Archivos.create({
      nombre: 'a.pdf',
      contentType: 'application/pdf',
      contenidoBase64: PDF,
    });
    const b = await Archivos.create({
      nombre: 'b.pdf',
      contentType: 'application/pdf',
      contenidoBase64: OTRO,
    });
    const c = await Archivos.create({
      nombre: 'c.pdf',
      contentType: 'application/pdf',
      contenidoBase64: OTRO,
    });

    await a.deleteOne();
    expect(bucket.objetos.has(a.archivoKey!)).toBe(false);

    await Archivos.deleteMany({ _id: { $in: [b._id] } }).exec();
    expect(bucket.objetos.has(b.archivoKey!)).toBe(false);
    expect(bucket.objetos.has(c.archivoKey!)).toBe(true);
  });

  it('los documentos viejos con el contenido en Mongo se siguen leyendo', async () => {
    const _id = new Types.ObjectId();
    await conexion.db!.collection('archivos').insertOne({
      _id,
      nombre: 'viejo.pdf',
      contentType: 'application/pdf',
      contenidoBase64: PDF,
    });

    expect((await Archivos.findById(_id).exec())?.contenidoBase64).toBe(PDF);
  });

  it('sin bucket configurado todo queda en Mongo como antes', async () => {
    usarAlmacenArchivos(null);

    const creado = await Archivos.create({
      nombre: 'a.pdf',
      contentType: 'application/pdf',
      contenidoBase64: PDF,
    });

    const crudo = await conexion.db!.collection('archivos').findOne({ _id: creado._id });
    expect(crudo?.contenidoBase64).toBe(PDF);
    expect(crudo?.archivoKey).toBeUndefined();
  });
});
