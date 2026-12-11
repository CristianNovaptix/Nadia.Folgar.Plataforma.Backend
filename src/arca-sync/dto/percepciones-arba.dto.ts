import { Type } from 'class-transformer';
import {
  IsArray,
  IsNumber,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class ConfirmacionPercepcionesArbaDto {
  @Matches(/^[0-9a-f]{32}$/)
  huella: string;

  @IsInt()
  @Min(0)
  cantidad: number;

  @IsNumber()
  base: number;

  @IsNumber()
  percepcion: number;
}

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

  /** La colaboradora confirma el lote; `null` lo vuelve a borrador. Quién y cuándo, del token. */
  @IsOptional()
  @ValidateNested()
  @Type(() => ConfirmacionPercepcionesArbaDto)
  confirmacion?: ConfirmacionPercepcionesArbaDto | null;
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
  @Type(() => Object)
  facturas: Record<string, unknown>[];
}
