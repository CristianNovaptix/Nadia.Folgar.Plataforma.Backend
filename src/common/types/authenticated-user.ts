import { PermissionCode } from '../constants/permissions';

export type UserRole = 'admin' | 'contador' | 'cliente';

export interface AuthenticatedUser {
  userId: string;
  email: string;
  roles: UserRole[];
  permissions: PermissionCode[];
  estudioId: string;
  clienteId?: string;
  /**
   * `true` cuando un admin le reseteó la contraseña a esta cuenta
   * (`UsersService.regenerarPassword`/`ClientesService.regenerarPasswordPortal`,
   * "Cambiar contraseña" del menú de Personal/Clientes) — el Frontend
   * bloquea el resto de la app hasta que cambie esa contraseña temporal por
   * una propia (`RequireAuth`). Se limpia en `UsersService.changeOwnPassword`.
   */
  debeCambiarPassword: boolean;
  /**
   * Presente cuando la Contadora está mirando como otra persona ("Cambiar de
   * rol"): el resto de los datos son los de esa persona y `JwtAuthGuard` solo
   * deja consultar, nunca modificar.
   */
  viendoComo?: {
    adminId: string;
    tipo: 'colaboradora' | 'cliente';
    nombre: string;
    /** La persona todavía no puede entrar a la plataforma. */
    sinAcceso: boolean;
  };
}
