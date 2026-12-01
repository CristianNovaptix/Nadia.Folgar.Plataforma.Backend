/**
 * Feriados nacionales de Argentina de un año, calculados con el mismo criterio
 * que `features/dashboard/feriados.ts` del Frontend (que los muestra en la
 * Agenda), para publicarlos en el Google Calendar de cada usuaria. Fechas
 * como "YYYY-MM-DD"; se calcula en UTC para que no dependa del huso del server.
 */
export interface FeriadoNacional {
  fecha: string;
  nombre: string;
}

function pascuaDeResurreccion(anio: number): Date {
  const a = anio % 19;
  const b = Math.floor(anio / 100);
  const c = anio % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31);
  const dia = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(anio, mes - 1, dia));
}

function lunesDeLaSemana(anio: number, mes: number, semana: number): Date {
  const primerDia = new Date(Date.UTC(anio, mes, 1));
  const primerLunes = 1 + ((8 - primerDia.getUTCDay()) % 7);
  return new Date(Date.UTC(anio, mes, primerLunes + (semana - 1) * 7));
}

const sumarDias = (fecha: Date, dias: number) => new Date(fecha.getTime() + dias * 86_400_000);
const dia = (anio: number, mes: number, d: number) => new Date(Date.UTC(anio, mes, d));

export function feriadosArgentina(anio: number): FeriadoNacional[] {
  const pascua = pascuaDeResurreccion(anio);
  const carnaval = sumarDias(pascua, -48);
  const lista: Array<{ fecha: Date; nombre: string }> = [
    { fecha: dia(anio, 0, 1), nombre: 'Año Nuevo' },
    { fecha: carnaval, nombre: 'Carnaval' },
    { fecha: sumarDias(carnaval, 1), nombre: 'Carnaval' },
    { fecha: dia(anio, 2, 24), nombre: 'Día Nacional de la Memoria por la Verdad y la Justicia' },
    { fecha: dia(anio, 3, 2), nombre: 'Día del Veterano y de los Caídos en la Guerra de Malvinas' },
    { fecha: sumarDias(pascua, -2), nombre: 'Viernes Santo' },
    { fecha: dia(anio, 4, 1), nombre: 'Día del Trabajo' },
    { fecha: dia(anio, 4, 25), nombre: 'Día de la Revolución de Mayo' },
    { fecha: dia(anio, 5, 17), nombre: 'Paso a la Inmortalidad del General Güemes' },
    { fecha: dia(anio, 5, 20), nombre: 'Día de la Bandera' },
    { fecha: dia(anio, 6, 9), nombre: 'Día de la Independencia' },
    { fecha: lunesDeLaSemana(anio, 7, 3), nombre: 'Paso a la Inmortalidad del General San Martín' },
    { fecha: lunesDeLaSemana(anio, 9, 2), nombre: 'Día del Respeto a la Diversidad Cultural' },
    { fecha: lunesDeLaSemana(anio, 10, 3), nombre: 'Día de la Soberanía Nacional' },
    { fecha: dia(anio, 11, 8), nombre: 'Inmaculada Concepción de María' },
    { fecha: dia(anio, 11, 25), nombre: 'Navidad' },
  ];
  return lista.map((f) => ({ fecha: f.fecha.toISOString().slice(0, 10), nombre: f.nombre }));
}
