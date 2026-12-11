import { IsBoolean, IsOptional } from 'class-validator';

export class UpdateNotificacionArcaDto {
  @IsOptional()
  @IsBoolean()
  leida?: boolean;

  /** `false` = devolverla a la bandeja. */
  @IsOptional()
  @IsBoolean()
  archivada?: boolean;

  /** `false` = restaurar desde la papelera. */
  @IsOptional()
  @IsBoolean()
  enPapelera?: boolean;
}
