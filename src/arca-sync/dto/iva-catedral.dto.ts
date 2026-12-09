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

export class GuardarMesIvaCatedralDto {
  @Matches(/^\d{11}$/)
  cuit: string;

  /** Sin mandar = no se toca lo guardado. */
  @IsOptional()
  @IsArray()
  @IsObject({ each: true })
  compras?: Record<string, unknown>[];

  @IsOptional()
  @IsArray()
  @IsObject({ each: true })
  ventas?: Record<string, unknown>[];
}
