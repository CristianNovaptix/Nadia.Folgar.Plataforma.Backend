import { ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { AuthenticatedUser } from '../types/authenticated-user';

const SOLO_CONSULTA = ['GET', 'HEAD', 'OPTIONS'];

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const ok = (await super.canActivate(context)) as boolean;
    const { user, method } = context
      .switchToHttp()
      .getRequest<{ user?: AuthenticatedUser; method: string }>();
    // "Cambiar de rol": mirando como otra persona no se modifica nada.
    if (user?.viendoComo && !SOLO_CONSULTA.includes(method)) {
      throw new ForbiddenException('Estás viendo como otra persona: es solo para mirar');
    }
    return ok;
  }
}
