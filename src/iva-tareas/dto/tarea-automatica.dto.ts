import { PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Jurisdiccion, Prioridad } from '../schemas/tarea-presentacion.schema';
import { ChecklistItemDto } from './checklist-item.dto';
import { EtiquetaDto } from './etiqueta.dto';

/** Los opcionales aceptan `null` para "quitar" (al editar). */
export class CreateTareaAutomaticaDto {
  @IsString()
  @MinLength(1)
  @MaxLength(300)
  titulo: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  descripcion?: string;

  @IsOptional()
  @IsMongoId()
  clienteId?: string | null;

  @IsOptional()
  @IsEnum(Jurisdiccion)
  jurisdiccion?: Jurisdiccion | null;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EtiquetaDto)
  etiquetas?: EtiquetaDto[];

  @IsOptional()
  @IsEnum(Prioridad)
  prioridad?: Prioridad | null;

  @IsOptional()
  @IsArray()
  @IsMongoId({ each: true })
  asignados?: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ChecklistItemDto)
  checklist?: ChecklistItemDto[];

  @IsOptional()
  @IsString()
  @Matches(/^#[0-9a-fA-F]{6}$/)
  portadaColor?: string | null;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(12, { each: true })
  meses?: number[];

  /** 2 = cada 60 días; 1 o `null` = según `meses`. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(12)
  cadaMeses?: number | null;

  /** Mes ("YYYY-MM") desde el que se cuenta `cadaMeses`. */
  @IsOptional()
  @Matches(/^d{4}-(0[1-9]|1[0-2])$/)
  desdePeriodo?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(31)
  diaInicio?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(31)
  diaVencimiento?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(5)
  semanaVencimiento?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(6)
  diaSemanaVencimiento?: number | null;

  @IsOptional()
  @IsBoolean()
  pausada?: boolean;
}

export class UpdateTareaAutomaticaDto extends PartialType(CreateTareaAutomaticaDto) {}
