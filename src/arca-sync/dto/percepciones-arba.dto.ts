import { IsArray, IsObject, IsOptional, Matches } from 'class-validator';

export class GuardarMesPercepcionesArbaDto {
  @Matches(/^\d{11}$/)
  cuit: string;

  /** Sin mandar = no se toca lo guardado. Las claves son CUIT de 11 dígitos. */
  @IsOptional()
  @IsObject()
  alicuotas?: Record<string, number>;

  /** `null` descarta lo subido y vuelve a lo sincronizado de ARCA. */
  @IsOptional()
  @IsArray()
  @IsObject({ each: true })
  ventas?: Record<string, unknown>[] | null;

  @IsOptional()
  @IsObject()
  ediciones?: Record<string, Record<string, unknown>>;
}
