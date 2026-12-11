import { IsArray, IsBoolean, IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

/** Cada tipo de aviso de la campanita que se puede apagar por separado. */
export const TIPOS_NOTIFICACION = [
  'tareas_vencidas',
  'tareas_por_vencer',
  'arca_sin_clave',
  'arca_clave_rechazada',
  'arca_sin_relacion',
  'arca_sin_comprobantes',
  'sonido',
] as const;

export class UpdateConfigNotificacionesDto {
  /** Entre 1 hora y 30 días. */
  @IsInt()
  @Min(1)
  @Max(720)
  anticipacionAvisoTareasHoras: number;

  /** Si la campanita avisa las tareas vencidas y por vencer. Sin mandarlo no cambia. */
  @IsOptional()
  @IsBoolean()
  avisarTareas?: boolean;

  /** Si avisa los clientes que no se pudieron sincronizar con ARCA. Sin mandarlo no cambia. */
  @IsOptional()
  @IsBoolean()
  avisarSincronizacionArca?: boolean;

  /** Tipos de aviso apagados. Sin mandarlo no cambia. */
  @IsOptional()
  @IsArray()
  @IsIn(TIPOS_NOTIFICACION, { each: true })
  notificacionesApagadas?: string[];
}
