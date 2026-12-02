import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { Observable } from 'rxjs';
import { AuthenticatedUser } from '../types/authenticated-user';
import { alcanceClientesContext, veTodosLosClientes } from '../database/alcance-clientes';
import { esUsuarioPrueba, registroPruebaContext } from '../database/registro-prueba';

/**
 * Corre el handler dentro de los contextos del request: el que usa
 * `registroPruebaPlugin` para marcar lo creado y, si quien entra es un
 * colaborador, el de `alcanceClientesPlugin` con los clientes que tiene a cargo.
 */
@Injectable()
export class RegistroPruebaInterceptor implements NestInterceptor {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  /** `null` = sin restricción (Contadora, portal de clientes, request sin usuario). */
  private async clientesACargo(user?: AuthenticatedUser): Promise<Types.ObjectId[] | null> {
    if (!user?.userId || user.clienteId || veTodosLosClientes(user)) return null;
    if (!Types.ObjectId.isValid(user.userId) || !Types.ObjectId.isValid(user.estudioId)) return [];
    // Por el driver, sin pasar por el modelo: hay ids guardados como texto y como ObjectId.
    const yo = [new Types.ObjectId(user.userId), user.userId];
    const clientes = await this.connection
      .collection('clientes')
      .find(
        {
          estudioId: new Types.ObjectId(user.estudioId),
          $or: [{ responsableIds: { $in: yo } }, { responsableTitularId: { $in: yo } }],
        },
        { projection: { _id: 1 } },
      )
      .toArray();
    return clientes.map((c) => c._id);
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const user = context.switchToHttp().getRequest<{ user?: AuthenticatedUser }>()?.user;
    const store = { esPrueba: esUsuarioPrueba(user), userId: user?.userId };
    return new Observable((subscriber) => {
      this.clientesACargo(user).then(
        (clienteIds) => {
          const correr = () =>
            registroPruebaContext.run(store, () => next.handle().subscribe(subscriber));
          if (clienteIds && user) {
            alcanceClientesContext.run({ userId: user.userId, clienteIds }, correr);
          } else {
            correr();
          }
        },
        (err) => subscriber.error(err),
      );
    });
  }
}
