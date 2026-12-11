import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import OpenAI from 'openai';
import { zodResponseFormat } from 'openai/helpers/zod';
import { z } from 'zod/v4';
import { AiProviderResolverService } from '../configuracion/ai-provider-resolver.service';
import { ProveedorIA } from '../common/enums/proveedor-ia.enum';
import type { FacturaLeida } from './schemas/percepciones-arba-pagina.schema';

const MODELO_ANTHROPIC = 'claude-sonnet-5';
const MODELO_OPENAI = 'gpt-5.1';

/** Lo que la IA devuelve por comprobante: después se normaliza en `normalizar`. */
const FacturasSchema = z.object({
  comprobantes: z.array(
    z.object({
      codigoTipo: z
        .number()
        .nullable()
        .describe(
          'Código de comprobante impreso en el recuadro de la letra ("COD. 01", "Código 201"). null si no se ve.',
        ),
      clase: z.enum([
        'factura',
        'nota_debito',
        'nota_credito',
        'factura_credito_electronica',
        'nota_debito_electronica',
        'nota_credito_electronica',
        'otro',
      ]),
      letra: z.enum(['A', 'B', 'C', 'M', 'E', 'otra']),
      puntoVenta: z.number(),
      numero: z.number(),
      fecha: z.string().describe('Fecha de emisión, dd/mm/aaaa.'),
      cuitEmisor: z.string().nullable(),
      cuitComprador: z
        .string()
        .nullable()
        .describe('CUIT del cliente (receptor), con o sin guiones.'),
      nombreComprador: z.string(),
      neto: z.number().describe('Importe neto gravado (si hay varias alícuotas de IVA, la suma).'),
      total: z.number(),
      percepcionesIIBB: z
        .array(
          z.object({
            jurisdiccion: z
              .string()
              .describe(
                'Como figura: "Buenos Aires", "ARBA", "Pcia. Bs. As.", "CABA", "AGIP"... Vacío si no lo dice.',
              ),
            alicuota: z.number().nullable().describe('En %, ej. 1.5. null si no está impresa.'),
            base: z
              .number()
              .nullable()
              .describe('Base imponible de la percepción, si está impresa.'),
            importe: z.number(),
          }),
        )
        .describe('Solo percepciones de Ingresos Brutos (no IVA, no Ganancias).'),
    }),
  ),
});
type FacturasParseadas = z.infer<typeof FacturasSchema>;

const PROMPT = `Sos un lector de facturas argentinas. Recibís la imagen de una página (escaneo o foto) y transcribís cada comprobante que aparezca en ella, tal cual está impreso.

- Si la página no tiene ningún comprobante (carátula, hoja en blanco, otro documento), devolvé una lista vacía.
- Si el mismo comprobante aparece como ORIGINAL y DUPLICADO en la página, devolvelo una sola vez.
- Los importes son números con punto decimal (1.507.992,42 → 1507992.42). Siempre positivos, también en notas de crédito.
- "percepcionesIIBB": solo las percepciones de Ingresos Brutos (pueden figurar como "Perc. IIBB", "Percepción II.BB. Bs.As.", "Perc. ARBA", etc.). Si no tiene, lista vacía. No incluyas percepciones de IVA ni de Ganancias.
- No inventes datos: si algo no se lee, poné null (o 0 en importes que no figuran).`;

/** Código de comprobante de ARCA desde lo que se lee en la factura. */
const CODIGOS: Record<string, Partial<Record<string, number>>> = {
  factura: { A: 1, B: 6, C: 11, M: 51 },
  nota_debito: { A: 2, B: 7, C: 12, M: 52 },
  nota_credito: { A: 3, B: 8, C: 13, M: 53 },
  factura_credito_electronica: { A: 201, B: 206, C: 211 },
  nota_debito_electronica: { A: 202, B: 207, C: 212 },
  nota_credito_electronica: { A: 203, B: 208, C: 213 },
};
const CONOCIDOS = new Set(Object.values(CODIGOS).flatMap((x) => Object.values(x)));

const redondear = (n: number) => Math.round(Math.abs(n || 0) * 100) / 100;
const esBuenosAires = (j: string) =>
  !/caba|c\.a\.b\.a|ciudad|agip|capital|cordoba|córdoba|santa fe|mendoza|tucum|misiones|chaco|neuqu|salta|entre r/i.test(
    j,
  );

function fechaIso(texto: string): string {
  const m = /(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/.exec(texto);
  if (!m) return '';
  const anio = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${anio}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

/** Pasa lo leído por la IA al formato que guarda la plataforma. */
export function normalizar(leido: FacturasParseadas): FacturaLeida[] {
  return leido.comprobantes.map((c) => {
    const tipo =
      c.codigoTipo && CONOCIDOS.has(c.codigoTipo)
        ? c.codigoTipo
        : (CODIGOS[c.clase]?.[c.letra] ?? null);
    const deBsAs = c.percepcionesIIBB.filter((p) => esBuenosAires(p.jurisdiccion));
    const otras = c.percepcionesIIBB.filter((p) => !esBuenosAires(p.jurisdiccion));
    const percepcion = redondear(deBsAs.reduce((a, p) => a + Math.abs(p.importe), 0));
    // Alícuota y base solo si hay una sola percepción de Buenos Aires (si no, se calculan).
    const unica = deBsAs.length === 1 ? deBsAs[0] : undefined;
    const factura: FacturaLeida = {
      tipo,
      puntoVenta: Math.trunc(c.puntoVenta),
      numero: Math.trunc(c.numero),
      fecha: fechaIso(c.fecha),
      cuit: (c.cuitComprador ?? '').replace(/\D/g, ''),
      nombre: c.nombreComprador.trim(),
      neto: redondear(c.neto),
      total: redondear(c.total),
      percepcion,
    };
    if (unica?.alicuota && unica.alicuota > 0) factura.alicuota = unica.alicuota;
    if (unica?.base && unica.base > 0) factura.base = redondear(unica.base);
    const otrasPercepciones = redondear(otras.reduce((a, p) => a + Math.abs(p.importe), 0));
    if (otrasPercepciones) factura.otrasPercepciones = otrasPercepciones;
    const cuitEmisor = (c.cuitEmisor ?? '').replace(/\D/g, '');
    if (cuitEmisor) factura.cuitEmisor = cuitEmisor;
    return factura;
  });
}

/**
 * Lee con IA (visión) las facturas de una página escaneada o fotografiada. A
 * diferencia de extractos, que manda el texto del PDF, acá va la imagen: las
 * facturas llegan en papel o fotos, sin capa de texto. Usa el motor de IA del
 * estudio (Configuración → Integraciones), igual que extractos.
 */
@Injectable()
export class PercepcionesArbaLectorService {
  constructor(
    private readonly resolver: AiProviderResolverService,
    private readonly config: ConfigService,
  ) {}

  async leer(imagenBase64: string, estudioId: Types.ObjectId): Promise<FacturaLeida[]> {
    const credencial = await this.resolver.resolver(estudioId);
    if (!credencial) {
      throw new ServiceUnavailableException(
        'No hay un motor de IA conectado: conectá Claude u OpenAI en Configuración → Integraciones.',
      );
    }
    const leido =
      credencial.proveedor === ProveedorIA.OPENAI
        ? await this.conOpenAi(imagenBase64, credencial.apiKey, credencial.modelo)
        : await this.conAnthropic(imagenBase64, credencial.apiKey, credencial.modelo);
    return normalizar(leido);
  }

  private async conAnthropic(imagen: string, apiKey?: string, modelo?: string) {
    const client = new Anthropic({
      apiKey: apiKey || this.config.get<string>('ANTHROPIC_API_KEY'),
    });
    const respuesta = await client.messages.parse({
      model: modelo ?? MODELO_ANTHROPIC,
      max_tokens: 8000,
      system: PROMPT,
      thinking: { type: 'disabled' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: imagen } },
            { type: 'text', text: 'Transcribí los comprobantes de esta página.' },
          ],
        },
      ],
      // `as any`: mismo TS2589 de ts-jest que en AnthropicExtractionAdapter.
      output_config: { format: zodOutputFormat(FacturasSchema as any) },
    });
    if (!respuesta.parsed_output) {
      throw new ServiceUnavailableException(
        `La IA no pudo leer la página (${respuesta.stop_reason}).`,
      );
    }
    return respuesta.parsed_output as FacturasParseadas;
  }

  private async conOpenAi(imagen: string, apiKey?: string, modelo?: string) {
    const client = new OpenAI({ apiKey: apiKey || this.config.get<string>('OPENAI_API_KEY') });
    const completion = await client.chat.completions.parse({
      model: modelo ?? this.config.get<string>('OPENAI_MODEL') ?? MODELO_OPENAI,
      messages: [
        { role: 'system', content: PROMPT },
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${imagen}` } },
            { type: 'text', text: 'Transcribí los comprobantes de esta página.' },
          ],
        },
      ],
      response_format: zodResponseFormat(FacturasSchema, 'facturas'),
    });
    const parsed = completion.choices[0]?.message?.parsed;
    if (!parsed) throw new ServiceUnavailableException('La IA no pudo leer la página.');
    return parsed as FacturasParseadas;
  }
}
