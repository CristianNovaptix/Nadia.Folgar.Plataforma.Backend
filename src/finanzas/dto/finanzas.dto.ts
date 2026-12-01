import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsInt,
  IsMongoId,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { MedioPago } from '../schemas/deuda-honorario.schema';

const PERIODO = /^\d{4}-(0[1-9]|1[0-2])$/;
const PERIODO_MSG = 'periodo debe tener formato YYYY-MM';

export class GuardarHonorarioDto {
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  abono: number;

  /** `null` = sin nadie asignado. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsMongoId()
  facturadorId?: string | null;

  /** `null` = sin día definido. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(31)
  diaEmision?: number | null;

  /** Desde qué día paga. `null` = el de por defecto (día 1). */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(31)
  diaInicioPago?: number | null;

  /** Hasta qué día puede pagar. `null` = el de por defecto (día 10). */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(31)
  diaVencimiento?: number | null;

  /** Desde qué mes corre el abono nuevo ("AAAA-MM"). Sin mandar = el mes en curso. */
  @IsOptional()
  @Matches(PERIODO, { message: PERIODO_MSG })
  desdePeriodo?: string;

  /** Por qué concepto se cobra. `null` o vacío = sin clasificar. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(80)
  clasificacion?: string | null;

  /** Por dónde paga el cliente (banco, "Mercado Pago" o "Efectivo"). `null` o vacío = sin definir. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(80)
  bancoCobro?: string | null;

  /** En cuántas facturas se parte el honorario (suman 100). Sin mandar = no tocar. */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => FacturaHonorarioDto)
  facturas?: FacturaHonorarioDto[];
}

export class FacturaHonorarioDto {
  @IsMongoId()
  facturadorId: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100)
  porcentaje: number;
}

/** Cambios sobre la deuda de un mes puntual: importe, quién la factura y hasta cuándo se puede pagar. */
export class ActualizarDeudaDto {
  /** Importe de ese mes (no puede ser menor a lo que ya pagó). */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  monto?: number;

  /** Extra de ese mes, ya incluido en `monto`. 0 = sin extra. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  extra?: number;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  extraConcepto?: string;

  /** En cuántas facturas se parte ese mes (suman 100). */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => FacturaHonorarioDto)
  facturas?: FacturaHonorarioDto[];

  /** `null` = sin nadie asignado. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsMongoId()
  facturadorId?: string | null;

  /** "AAAA-MM-DD"; `null` = sin vencimiento. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'fechaVencimiento debe tener formato AAAA-MM-DD' })
  fechaVencimiento?: string | null;
}

export class GenerarDeudasDto {
  @Matches(PERIODO, { message: PERIODO_MSG })
  periodo: string;

  /** Sin cliente = todos los clientes activos con abono que todavía no la tengan. */
  @IsOptional()
  @IsMongoId()
  clienteId?: string;
}

export class RegistrarPagoDto {
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  monto: number;

  @IsOptional()
  @IsDateString()
  fecha?: string;

  @IsOptional()
  @IsEnum(MedioPago)
  medio?: MedioPago;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  nota?: string;

  /** A qué banco se transfirió (solo tiene sentido si el medio es transferencia). */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  banco?: string;

  /**
   * Mes al que corresponde el pago (solo en el pago del cliente). Si paga de más,
   * lo que sobra pasa a los meses que le siguen. Un mes futuro = pago por adelantado.
   */
  @IsOptional()
  @Matches(PERIODO, { message: PERIODO_MSG })
  periodo?: string;
}

/** Corrección de un pago ya cargado: solo cambia lo que viene. */
export class EditarPagoDto {
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  monto?: number;

  @IsOptional()
  @IsDateString()
  fecha?: string;

  @IsOptional()
  @IsEnum(MedioPago)
  medio?: MedioPago;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  nota?: string;

  /** A qué banco se transfirió (solo tiene sentido si el medio es transferencia). */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  banco?: string;
}

export class CuotaPlanDto {
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  monto: number;

  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'vencimiento debe tener formato AAAA-MM-DD' })
  vencimiento: string;
}

/** Plan de pago de un mes: sus cuotas (suman lo que falta cobrar). Sin cuotas = quitar el plan. */
export class GuardarPlanDto {
  @IsArray()
  @ArrayMaxSize(24)
  @ValidateNested({ each: true })
  @Type(() => CuotaPlanDto)
  cuotas: CuotaPlanDto[];
}

/** En cuántas facturas se parte el honorario: quién emite cada una y con qué porcentaje (suman 100). */
export class GuardarFacturasDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => FacturaHonorarioDto)
  facturas: FacturaHonorarioDto[];
}

/** Clasificación del honorario del cliente (texto libre). Vacío o `null` = sin clasificar. */
export class GuardarClasificacionDto {
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(80)
  clasificacion?: string | null;
}

/** Extra de un mes: se suma al honorario de ese mes. 0 = sin extra. */
export class GuardarExtraDto {
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  extra: number;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  extraConcepto?: string;
}

/** Extra de un mes del cliente, tenga o no la deuda de ese mes ya generada. */
export class GuardarExtraMesDto extends GuardarExtraDto {
  @Matches(PERIODO, { message: PERIODO_MSG })
  periodo: string;
}

export class AnularPagoDto {
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  motivo: string;
}
