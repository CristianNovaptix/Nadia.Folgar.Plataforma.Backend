import { Type } from 'class-transformer';
import { IsArray, IsIn, IsInt, IsObject, IsOptional, Matches, Max, Min } from 'class-validator';
import { COLUMNAS_EN_CERO } from '../schemas/iva-catedral.schema';

export class GuardarFormaIvaCatedralDto {
  @IsArray()
  @IsIn(COLUMNAS_EN_CERO, { each: true })
  columnasEnCero: string[];

  @IsInt()
  @Min(0)
  @Max(1)
  condCompra: number;

  @IsInt()
  @Min(1)
  @Max(9)
  clasificacionCF: number;

  @IsInt()
  @Min(1)
  @Max(5)
  imputacionCF: number;

  @IsOptional()
  @IsArray()
  @Matches(/^\d{1,11}$/, { each: true })
  proveedoresExcluidos?: string[];
}

export class TraerLibroIvaDto {
  @Matches(/^\d{11}$/)
  cuit: string;
}

export class GuardarMesIvaCatedralDto {
  @Matches(/^\d{11}$/)
  cuit: string;

  /**
   * Sin mandar = no se toca lo guardado. El `@Type` hace falta: con la conversión implícita
   * del `ValidationPipe`, sin él cada comprobante llega vacío (`[]`) y la validación lo rechaza.
   */
  @IsOptional()
  @IsArray()
  @IsObject({ each: true })
  @Type(() => Object)
  compras?: Record<string, unknown>[];

  @IsOptional()
  @IsArray()
  @IsObject({ each: true })
  @Type(() => Object)
  ventas?: Record<string, unknown>[];

  /** Fecha de presentación en ARCA, vacío = borrador, null = se borra (el Libro IVA se subió a mano). */
  @IsOptional()
  @Matches(/^(\d{2}\/\d{2}\/\d{4}|sin fecha)?$/)
  presentado?: string | null;
}
