import { AsyncLocalStorage } from 'node:async_hooks';
import { Aggregate, Document, Model, Query, Schema, Types } from 'mongoose';

/**
 * Qué clientes puede ver quien hace el request en curso. Solo existe para un
 * colaborador (usuario interno sin rol admin): ve únicamente los clientes que
 * tiene a cargo y los registros de esos clientes. Sin contexto (admin, portal
 * de clientes, crons, colas) no se filtra nada.
 *
 * Lo abre `RegistroPruebaInterceptor`; lo aplica `alcanceClientesPlugin` a
 * todas las consultas, así ningún módulo puede olvidarse de filtrar.
 */
export const alcanceClientesContext = new AsyncLocalStorage<{
  userId: string;
  clienteIds: Types.ObjectId[];
}>();

/** Modelos con `clienteId` que no se filtran: tienen su propia regla de quién los ve. */
const SIN_FILTRO = ['User', 'Reunion'];

/**
 * Modelos donde lo que no tiene cliente NO lo ve el colaborador (pedido explícito, 22-12-2026),
 * salvo que esté asignado a él: sus pendientes propios y los recordatorios que le tocan (23-12-2026).
 */
const SOLO_CON_CLIENTE = ['TareaPresentacion'];

/** Corre `fn` sin el filtro (ej. controlar que un CUIT no esté repetido en todo el estudio). */
export function sinAlcanceClientes<T>(fn: () => T): T {
  return alcanceClientesContext.exit(fn);
}

const CONSULTAS = [
  'find',
  'findOne',
  'countDocuments',
  'distinct',
  'findOneAndUpdate',
  'findOneAndDelete',
  'findOneAndReplace',
  'updateOne',
  'updateMany',
  'deleteOne',
  'deleteMany',
  'replaceOne',
] as const;

function condicion(modelName: string, tieneCliente: boolean): Record<string, unknown> | null {
  const alcance = alcanceClientesContext.getStore();
  if (!alcance) return null;
  if (modelName === 'Cliente') return { _id: { $in: alcance.clienteIds } };
  if (!tieneCliente || SIN_FILTRO.includes(modelName)) return null;
  // Las tarjetas del tablero sin cliente (tareas del estudio) las ve solo la Contadora.
  if (SOLO_CON_CLIENTE.includes(modelName)) {
    return {
      $or: [
        { clienteId: { $in: alcance.clienteIds } },
        { clienteId: null, asignados: new Types.ObjectId(alcance.userId) },
      ],
    };
  }
  // Lo demás que no es de ningún cliente (comunicados generales) lo ve todo el equipo.
  return { $or: [{ clienteId: { $in: alcance.clienteIds } }, { clienteId: null }] };
}

export function alcanceClientesPlugin(schema: Schema): void {
  const tieneCliente = Boolean(schema.path('clienteId'));

  schema.pre(CONSULTAS as unknown as 'find', function (this: Query<unknown, unknown>) {
    const filtro = condicion(this.model.modelName, tieneCliente);
    if (filtro) void this.and([filtro]);
  });

  schema.pre('aggregate', function (this: Aggregate<unknown>) {
    const modelo = (this as unknown as { _model?: Model<unknown> })._model;
    const filtro = modelo ? condicion(modelo.modelName, tieneCliente) : null;
    if (filtro) this.pipeline().unshift({ $match: filtro });
  });

  // Un cliente que da de alta un colaborador queda a su cargo (si no, no lo vería más).
  schema.pre('save', function (this: Document) {
    const alcance = alcanceClientesContext.getStore();
    if (!alcance || !this.isNew || (this as unknown as { $isSubdocument?: boolean }).$isSubdocument)
      return;
    if ((this.constructor as Model<unknown>).modelName !== 'Cliente') return;
    const aCargo = ((this.get('responsableIds') as unknown[]) ?? []).map(String);
    if (!aCargo.includes(alcance.userId)) {
      this.set(
        'responsableIds',
        [...aCargo, alcance.userId].map((id) => new Types.ObjectId(id)),
      );
    }
    alcance.clienteIds.push(this._id);
  });
}

/** Ve todos los clientes del estudio: la Contadora (rol interno `admin`). */
export const veTodosLosClientes = (user: { roles?: string[] }): boolean =>
  Boolean(user.roles?.includes('admin'));
