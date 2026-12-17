import { IsIn, IsMongoId } from 'class-validator';

export class VerComoDto {
  @IsIn(['colaboradora', 'cliente'])
  tipo: 'colaboradora' | 'cliente';

  /** Id del usuario (colaboradora) o del cliente. */
  @IsMongoId()
  id: string;
}
