import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

/** Dónde se guarda el contenido de los archivos que suben las usuarias (FOLGAR-073 a 077). */
export interface AlmacenArchivos {
  guardar(key: string, contenido: Buffer, contentType?: string): Promise<void>;
  leer(key: string): Promise<Buffer>;
  borrar(key: string): Promise<void>;
}

let almacen: AlmacenArchivos | null | undefined;

/**
 * S3 cuando está `AWS_S3_BUCKET`; sin esa variable (local, tests) devuelve `null` y los archivos
 * siguen guardándose como base64 en Mongo, como antes. Las credenciales las toma el SDK de
 * `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`.
 */
export function almacenArchivos(): AlmacenArchivos | null {
  if (almacen === undefined) almacen = crearAlmacenS3();
  return almacen;
}

/** Solo para tests: reemplaza el almacén (`undefined` lo vuelve a leer del entorno). */
export function usarAlmacenArchivos(otro: AlmacenArchivos | null | undefined): void {
  almacen = otro;
}

function crearAlmacenS3(): AlmacenArchivos | null {
  const bucket = process.env.AWS_S3_BUCKET;
  if (!bucket) return null;
  const s3 = new S3Client({ region: process.env.AWS_REGION || 'us-east-1' });
  return {
    async guardar(key, contenido, contentType) {
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: contenido,
          ContentType: contentType,
        }),
      );
    },
    async leer(key) {
      const respuesta = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!respuesta.Body) throw new Error(`S3 devolvió ${key} vacío`);
      return Buffer.from(await respuesta.Body.transformToByteArray());
    },
    async borrar(key) {
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
  };
}
