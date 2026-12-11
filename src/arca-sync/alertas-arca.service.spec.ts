import { Types } from 'mongoose';
import { AlertasArcaService } from './alertas-arca.service';
import { AlertaSincronizacionArca, ArcaSyncService } from './arca-sync.service';

const estudioId = new Types.ObjectId();
const userId = new Types.ObjectId();

const alerta = (clienteId: string): AlertaSincronizacionArca => ({
  clienteId,
  nombre: `Cliente ${clienteId}`,
  cuit: '20-11111111-2',
  usuario: '20111111112',
  motivo: 'clave_rechazada',
  detalle: 'ARCA rechazó la clave fiscal.',
});

function crear(clientes: AlertaSincronizacionArca[], guardado: unknown) {
  const arcaSyncService = {
    alertas: jest.fn().mockResolvedValue(clientes),
  } as unknown as ArcaSyncService;
  const estadoModel = {
    findOne: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(guardado) }),
    updateOne: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue({}) }),
  };
  return { service: new AlertasArcaService(arcaSyncService, estadoModel as never), estadoModel };
}

describe('AlertasArcaService', () => {
  it('es una sola notificación con el listado de clientes, sin leer si nadie la tocó', async () => {
    const { service } = crear([alerta('a'), alerta('b')], null);

    const n = await service.obtener(estudioId, userId);

    expect(n.clientes).toHaveLength(2);
    expect(n.estado).toEqual({ leida: false, archivada: false, enPapelera: false });
  });

  it('conserva leída/archivada mientras el listado no sume clientes nuevos', async () => {
    const guardado = {
      claves: ['a:clave_rechazada', 'b:clave_rechazada'],
      leida: true,
      archivada: true,
      enPapelera: false,
      eliminada: false,
    };
    // "b" ya se arregló: sigue siendo la misma notificación.
    const { service } = crear([alerta('a')], guardado);

    const n = await service.obtener(estudioId, userId);

    expect(n.estado).toEqual({ leida: true, archivada: true, enPapelera: false });
  });

  it('si aparece un cliente nuevo vuelve a la bandeja sin leer, aunque estuviera eliminada', async () => {
    const guardado = {
      claves: ['a:clave_rechazada'],
      leida: true,
      archivada: false,
      enPapelera: false,
      eliminada: true,
    };
    const { service } = crear([alerta('a'), alerta('c')], guardado);

    const n = await service.obtener(estudioId, userId);

    expect(n.clientes).toHaveLength(2);
    expect(n.estado).toEqual({ leida: false, archivada: false, enPapelera: false });
  });

  it('eliminada definitivamente no se muestra', async () => {
    const guardado = {
      claves: ['a:clave_rechazada'],
      leida: true,
      archivada: false,
      enPapelera: false,
      eliminada: true,
    };
    const { service } = crear([alerta('a')], guardado);

    expect((await service.obtener(estudioId, userId)).clientes).toEqual([]);
  });

  it('al cambiar el estado guarda qué clientes tenía el listado', async () => {
    const { service, estadoModel } = crear([alerta('a')], null);

    await service.actualizar(estudioId, userId, { leida: true });

    expect(estadoModel.updateOne).toHaveBeenCalledWith(
      { userId },
      {
        $set: {
          leida: true,
          archivada: false,
          enPapelera: false,
          eliminada: false,
          claves: ['a:clave_rechazada'],
        },
      },
      { upsert: true },
    );
  });
});
