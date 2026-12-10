import { Logger } from '@nestjs/common';
import { Document, Query, Schema } from 'mongoose';
import { almacenArchivos } from './almacen-archivos';

interface Opciones {
  /** Campo que trae el archivo en base64 (ej. `contenidoBase64`). */
  campo: string;
  /** Carpeta del bucket: la key queda `<carpeta>/<_id>`. */
  carpeta: string;
  /** Si es `false`, al leer no se vuelve a completar `campo` (el servicio lo pide aparte). */
  hidratar?: boolean;
  /** Tipo a guardar en S3 cuando el documento no tiene `contentType`. */
  contentType?: string;
}

const LECTURAS = ['find', 'findOne', 'findOneAndUpdate'];
const BORRADOS = ['deleteOne', 'deleteMany', 'findOneAndDelete'];
const logger = new Logger('ArchivoEnS3');
const keysABorrar = new WeakMap<object, string[]>();

/**
 * Guarda en S3 el archivo que antes quedaba como base64 en Mongo, sin cambiar el contrato de la
 * API: los servicios siguen recibiendo y devolviendo `campo` en base64.
 *
 * - Al crear: sube el contenido a `<carpeta>/<_id>`, guarda `archivoKey` y no persiste `campo`.
 * - Al leer: si el documento tiene `archivoKey` y la consulta pidió `campo`, lo trae de S3.
 * - Al borrar (documento o `deleteMany`): borra también el archivo del bucket.
 *
 * Los documentos viejos (con `campo` en Mongo y sin `archivoKey`) se siguen leyendo igual. Sin
 * `AWS_S3_BUCKET` no hace nada: todo queda en Mongo como antes.
 */
export function archivoEnS3Plugin(schema: Schema, opciones: Opciones): void {
  const { campo, carpeta, hidratar = true } = opciones;
  schema.add({ archivoKey: { type: String } });

  schema.pre('save', async function () {
    const almacen = almacenArchivos();
    const contenido = this.get(campo) as string | undefined;
    if (!almacen || !contenido) return;
    if (!this.get('archivoKey')) {
      const key = `${carpeta}/${String(this._id)}`;
      const tipo = (this.get('contentType') as string | undefined) ?? opciones.contentType;
      await almacen.guardar(key, Buffer.from(contenido, 'base64'), tipo);
      this.set('archivoKey', key);
    }
    this.$locals.contenidoEnS3 = contenido;
    this.set(campo, undefined);
  });

  // La respuesta del alta sigue trayendo el contenido, como antes.
  schema.post('save', function (doc: Document) {
    if (doc.$locals.contenidoEnS3 === undefined) return;
    doc.set(campo, doc.$locals.contenidoEnS3);
    doc.unmarkModified(campo);
    delete doc.$locals.contenidoEnS3;
  });

  if (hidratar) {
    schema.pre(LECTURAS as unknown as 'find', function (this: Query<unknown, unknown>) {
      const proyeccion = this.projection() as Record<string, unknown> | undefined;
      if (proyeccion && esIncluido(proyeccion[campo])) {
        this.projection({ ...proyeccion, archivoKey: 1 });
      }
    });

    schema.post(
      LECTURAS as unknown as 'find',
      async function (this: Query<unknown, unknown>, resultado: unknown) {
        const almacen = almacenArchivos();
        if (!almacen || !resultado || !pideCampo(this.projection(), campo)) return;
        const docs = (Array.isArray(resultado) ? resultado : [resultado]) as Array<
          Document | Record<string, unknown>
        >;
        await Promise.all(
          docs.map(async (doc) => {
            const key = valor(doc, 'archivoKey') as string | undefined;
            if (!key || valor(doc, campo)) return;
            const base64 = (await almacen.leer(key)).toString('base64');
            if (doc instanceof Document) {
              doc.set(campo, base64);
              doc.unmarkModified(campo);
            } else {
              doc[campo] = base64;
            }
          }),
        );
      },
    );
  }

  schema.pre('deleteOne', { document: true, query: false }, function () {
    const key = this.get('archivoKey') as string | undefined;
    if (key) keysABorrar.set(this, [key]);
  });
  schema.post('deleteOne', { document: true, query: false }, async function () {
    await borrarDelBucket(this);
  });

  schema.pre(
    BORRADOS as unknown as 'deleteMany',
    { document: false, query: true },
    async function (this: Query<unknown, unknown>) {
      if (!almacenArchivos()) return;
      const consulta = this.getQuery();
      const docs = (
        (this as unknown as { op: string }).op === 'deleteMany'
          ? await this.model.find(consulta, { archivoKey: 1 }).lean()
          : [await this.model.findOne(consulta, { archivoKey: 1 }).lean()]
      ) as Array<{ archivoKey?: string } | null>;
      const keys = docs.map((d) => d?.archivoKey).filter((k): k is string => !!k);
      if (keys.length) keysABorrar.set(this, keys);
    },
  );
  schema.post(
    BORRADOS as unknown as 'deleteMany',
    { document: false, query: true },
    async function (this: Query<unknown, unknown>) {
      await borrarDelBucket(this);
    },
  );
}

/** Si falla el borrado en S3, el registro ya se borró: queda el archivo huérfano y se avisa en el log. */
async function borrarDelBucket(origen: object): Promise<void> {
  const keys = keysABorrar.get(origen);
  const almacen = almacenArchivos();
  keysABorrar.delete(origen);
  if (!keys || !almacen) return;
  await Promise.all(
    keys.map((key) =>
      almacen.borrar(key).catch((error: unknown) => {
        logger.warn(`No se pudo borrar ${key} del bucket: ${String(error)}`);
      }),
    ),
  );
}

function esIncluido(v: unknown): boolean {
  return v === 1 || v === true;
}

/** ¿La consulta trae `campo`? Sin proyección, sí; con una que lo excluye o no lo elige, no. */
function pideCampo(proyeccion: unknown, campo: string): boolean {
  if (!proyeccion || typeof proyeccion !== 'object') return true;
  const p = proyeccion as Record<string, unknown>;
  if (campo in p) return esIncluido(p[campo]);
  const eligeCampos = Object.entries(p).some(([k, v]) => k !== '_id' && esIncluido(v));
  return !eligeCampos;
}

function valor(doc: Document | Record<string, unknown>, campo: string): unknown {
  return doc instanceof Document ? doc.get(campo) : doc[campo];
}
