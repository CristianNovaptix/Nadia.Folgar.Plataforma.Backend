import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsNumber,
  IsInt,
  IsObject,
  IsOptional,
  IsIn,
  Max,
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

/** Un comprobante cargado a mano por la colaboradora (no estaba en las facturas subidas). */
export class FacturaManualDto {
  /** Código de comprobante de ARCA (1 = Factura A, 3 = Nota de crédito A, 201 = FCE A…). */
  @IsInt()
  @Min(1)
  @Max(999)
  tipo: number;

  @IsInt()
  @Min(1)
  @Max(99999)
  puntoVenta: number;

  @IsInt()
  @Min(1)
  @Max(99999999)
  numero: number;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  fecha: string;

  @Matches(/^\d{11}$/)
  cuit: string;

  @IsString()
  @MaxLength(200)
  nombre: string;

  @IsNumber()
  neto: number;

  @IsNumber()
  total: number;

  @IsNumber()
  @Min(0.01)
  percepcion: number;

  @IsOptional()
  @IsNumber()
  @Min(0.01)
  @Max(20)
  alicuota?: number;

  @IsOptional()
  @IsNumber()
  base?: number;

  /** Siempre `'manual'`: deja rastro de que no salió de una factura subida. */
  @IsOptional()
  @IsIn(['manual'])
  origen?: 'manual';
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

  /** Comprobantes cargados a mano; se manda la lista entera (vacía = no queda ninguno). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => FacturaManualDto)
  manuales?: FacturaManualDto[];

  /** Armar el mes con lo sincronizado de ARCA (sin facturas ni CSV subidos). */
  @IsOptional()
  @IsBoolean()
  usarArca?: boolean;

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

export class BorrarComprobantesDto {
  @Matches(/^\d{11}$/)
  cuit: string;

  /** Comprobantes a borrar de las facturas leídas: "tipo-puntoVenta-numero". */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(2000)
  @Matches(/^\d+-\d+-\d+$/, { each: true })
  claves: string[];
}
