import {
  IsArray,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';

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

export class LeerPaginaPercepcionesArbaDto {
  @Matches(/^\d{11}$/)
  cuit: string;

  @IsString()
  @MaxLength(200)
  archivo: string;

  @IsInt()
  @Min(1)
  pagina: number;

  /** JPEG en base64, ya achicado por el Frontend. */
  @IsString()
  @MaxLength(6_000_000)
  imagen: string;
}

export class GuardarFacturasPaginaDto {
  @Matches(/^\d{11}$/)
  cuit: string;

  @IsArray()
  @IsObject({ each: true })
  facturas: Record<string, unknown>[];
}
