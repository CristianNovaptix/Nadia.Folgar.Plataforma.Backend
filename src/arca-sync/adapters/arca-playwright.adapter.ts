import './playwright-env';
import { Injectable, Logger } from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import * as JSZip from 'jszip';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import {
  ARCA_DATOS_VACIOS,
  ArcaBloque,
  ArcaCuentaCorriente,
  ArcaContribuyente,
  ArcaCredenciales,
  ArcaDatos,
  ArcaLibroIva,
  ArcaPortalPort,
  ArcaSincronizacionResultado,
} from '../ports/arca-portal.port';
import {
  comoLista,
  mapearComprobante,
  mapearCuentaCorriente,
  mapearDeudas,
  mapearPresentaciones,
  mapearVencimientos,
  mapearVencimientosCtacte,
  mapearVeps,
  presentacionesAceptadas,
  type PortalVencimiento,
  type SetiPresentacion,
  type SetiVep,
  cuitEnPantalla,
  cuitRepresentado,
} from './arca-mapeos';

const LOGIN_URL = 'https://auth.afip.gob.ar/contribuyente_/login.xhtml';
const PORTAL = 'https://portalcf.cloud.afip.gob.ar/portal';
const SETI = 'https://seti.afip.gob.ar/setiweb';
const MCMP = 'https://fes.afip.gob.ar/mcmp/jsp';
const LIVA = 'https://liva.afip.gob.ar/liva/jsp';
const TIMEOUT_MS = 60_000;
/** Cuánto se espera a que ARCA termine de importar las compras o las ventas al Libro IVA. */
const IMPORTACION_MS = 180_000;
/** Armar el .zip del Libro IVA de un mes con cientos de comprobantes puede tardar varios minutos. */
const DESCARGA_MS = 300_000;
/** Desde qué período se pide el cálculo de deuda de la cuenta corriente (CCMA). */
const CCMA_DESDE = '01/2004';
const ORDEN_PRESENTACIONES = encodeURIComponent('{"valor":"FECHA_PRESENTACION","tipo":"desc"}');
const ORDEN_VEPS = encodeURIComponent('{"valor":"vepId","tipo":"desc"}');

/**
 * Entra a ARCA con la clave fiscal del cliente usando un navegador sin
 * ventana (Chromium vía Playwright), igual que lo haría una persona, y lee los
 * bloques de la pestaña ARCA de los mismos servicios web que usa el portal
 * (sus respuestas JSON, no el HTML de las pantallas), para el propio cliente y
 * para cada persona que representa en ARCA (ej. una sociedad):
 *
 * - Vencimientos: agenda del Portal de Clave Fiscal (`/portal/api/vencimientos`,
 *   solo el CUIT propio) o Cuentas Tributarias (representados).
 * - Deudas: "Estado de cuenta" (Sistema de Cuentas Tributarias), intereses al día.
 * - Presentaciones y VEP: servicio "Presentación de DDJJ y Pagos" (SETI), más las
 *   DDJJ faltantes que informa Cuentas Tributarias.
 * - Comprobantes: servicio "Mis Comprobantes", emitidos (venta) y recibidos (compra).
 *
 * Cada bloque se lee por separado: si uno falla (ej. el cliente no tiene ese
 * servicio habilitado), queda en `null` con el motivo en `notas` y el resto
 * sigue. Límites conocidos: se rompe si ARCA cambia esos servicios o pide
 * captcha. Requiere el navegador instalado una vez en el servidor:
 * `npx playwright-core install chromium`.
 */
@Injectable()
export class ArcaPlaywrightAdapter implements ArcaPortalPort {
  private readonly logger = new Logger(ArcaPlaywrightAdapter.name);

  async sincronizar(credenciales: ArcaCredenciales): Promise<ArcaSincronizacionResultado> {
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext();
      context.setDefaultTimeout(TIMEOUT_MS);
      const page = await context.newPage();
      await this.login(page, credenciales);

      const { cuit: cuitPropio } = credenciales;
      const datosPorCuit: Record<string, ArcaDatos> = {};
      const datosDe = (cuit: string) => (datosPorCuit[cuit] ??= { ...ARCA_DATOS_VACIOS, notas: {} });
      const bloque = async <T>(cuits: string[], nombres: ArcaBloque[], leer: () => Promise<T>): Promise<T | null> => {
        try {
          return await leer();
        } catch (error) {
          const mensaje = error instanceof Error ? error.message : 'error desconocido';
          this.logger.warn(`ARCA ${nombres.join('/')} (${cuits.join(', ')}): ${mensaje}`);
          for (const c of cuits) for (const n of nombres) datosDe(c).notas[n] = `No se pudo leer de ARCA: ${mensaje}`;
          return null;
        }
      };

      // La agenda del portal solo responde para el CUIT con el que se entró.
      const agenda = await bloque([cuitPropio], ['vencimientos'], () =>
        this.getJson<{ data: PortalVencimiento[] }>(page, `${PORTAL}/api/vencimientos/${cuitPropio}`).then(
          (r) => r.data ?? [],
        ),
      );

      // SETI: a quién representa, y DDJJ + VEP de cada uno.
      let contribuyentes: ArcaContribuyente[] = [{ cuit: cuitPropio, nombre: '' }];
      const seti = await bloque([cuitPropio], ['presentaciones', 'veps'], async () => {
        const p = await this.abrirServicio(context, page, 'PRESENTACIÓN DE DDJJ Y PAGOS', /seti\.afip\.gob\.ar/);
        const relaciones = setiData(
          await this.getJson<SetiRespuesta<{ cuit: string; razonsocial: string }[]>>(p, `${SETI}/api/session/usuario/relaciones`),
        );
        contribuyentes = ordenarContribuyentes(
          (relaciones ?? []).map((r) => ({ cuit: String(r.cuit), nombre: r.razonsocial })),
          cuitPropio,
        );
        const porCuit: Record<string, { presentadas: SetiPresentacion[]; falta: Record<string, unknown>[]; veps: SetiVep[] }> = {};
        for (const { cuit } of contribuyentes) {
          const base = `usuario=TODOS&contribuyente=${cuit}&mes=-&anio=-&pagina=1&totalPagina=50&cantTotal=0`;
          const [presentadas, falta, pagos] = await Promise.all([
            this.getJson<SetiRespuesta<{ resultados: SetiPresentacion[] }>>(
              p,
              `${SETI}/api/presentaciones/?${base}&formulario=&orden=${ORDEN_PRESENTACIONES}`,
            ),
            this.getJson<SetiRespuesta<Record<string, unknown>[]>>(p, `${SETI}/api/deudas/faltadepresentacion?cuit=${cuit}`),
            this.getJson<SetiRespuesta<{ vepsConsultados: SetiVep[] }>>(
              p,
              `${SETI}/api/pagos?${base}&estado=seticommon.todos.rotulo&tipoDePago=TODOS&ultimosMeses=12&orden=${ORDEN_VEPS}`,
            ),
          ]);
          porCuit[cuit] = {
            presentadas: setiData(presentadas)?.resultados ?? [],
            falta: setiData(falta) ?? [],
            veps: setiData(pagos)?.vepsConsultados ?? [],
          };
        }
        await p.close();
        return porCuit;
      });
      const cuits = contribuyentes.map((c) => c.cuit);

      // Los tres servicios que siguen no dependen entre sí: se leen a la vez, cada uno
      // desde su propia pestaña del portal.
      // - Cuentas Tributarias ("Estado de cuenta"): deudas, DDJJ faltantes y, para los
      //   representados, vencimientos.
      // - Cuenta corriente de autónomos/monotributistas (CCMA).
      // - Mis Comprobantes (escribe directo en los datos de cada CUIT).
      const [ctacte, ccma] = await Promise.all([
        bloque(cuits, ['deudas'], () => this.conPortal(context, (portal) => this.leerCuentasTributarias(context, portal, cuits))),
        bloque(cuits, ['cuentaCorriente'], () => this.conPortal(context, (portal) => this.leerCcmaPorCuit(context, portal, cuits))),
        bloque(cuits, ['comprobantes'], () =>
          this.conPortal(context, (portal) => this.leerComprobantes(context, portal, cuits, datosDe)),
        ),
      ]);

      for (const cuit of cuits) {
        const datos = datosDe(cuit);
        const deSeti = seti?.[cuit];
        const deCtacte = ctacte?.[cuit];
        const agendaCuit = cuit === cuitPropio ? (agenda ?? []) : [];
        const aceptadas = presentacionesAceptadas(deSeti?.presentadas ?? []);

        if (cuit === cuitPropio) {
          if (agenda) datos.vencimientos = mapearVencimientos(agenda, aceptadas);
        } else if (deCtacte) {
          datos.vencimientos = mapearVencimientosCtacte(deCtacte.vencimientos);
        } else if (!datos.notas.vencimientos) {
          datos.notas.vencimientos = datos.notas.deudas;
        }
        if (ccma?.[cuit]) datos.cuentaCorriente = ccma[cuit];
        else if (ccma && !datos.notas.cuentaCorriente) {
          datos.notas.cuentaCorriente = `ARCA no ofrece la cuenta corriente (CCMA) del CUIT ${cuit} con esta clave fiscal.`;
        }
        if (deCtacte) datos.deudas = mapearDeudas(deCtacte.deudas);
        else if (ctacte && !datos.notas.deudas) {
          datos.notas.deudas = `ARCA no ofrece el estado de cuenta del CUIT ${cuit} con esta clave fiscal.`;
          datos.notas.vencimientos ??= datos.notas.deudas;
        }
        if (deSeti) {
          datos.presentaciones = mapearPresentaciones(
            deSeti.presentadas,
            // Primero las de Cuentas Tributarias: traen el concepto (ej. "Participaciones societarias").
            [...(deCtacte?.faltas ?? []), ...deSeti.falta],
            agendaCuit,
            aceptadas,
          );
          datos.veps = mapearVeps(deSeti.veps);
        } else if (cuit !== cuitPropio) {
          datos.notas.presentaciones = datosDe(cuitPropio).notas.presentaciones;
          datos.notas.veps = datosDe(cuitPropio).notas.veps;
        }
      }

      return { contribuyentes, datosPorCuit };
    } finally {
      await browser.close();
    }
  }

  /**
   * Portal IVA → período → Registración y declaración → Libro Compras y Libro Ventas →
   * "Importar desde ARCA" (conservando lo ya incluido) → Vista previa → exportar. Es el recorrido que hacía
   * el estudio a mano. Solo trabaja sobre un borrador ORIGINAL ya empezado: no contesta los
   * "Datos Iniciales", no abre rectificativas y nunca toca `#btnGenerarPresentacion`
   * (finalizar) ni `#btnEliminarBorrador`.
   */
  async descargarLibroIva(credenciales: ArcaCredenciales, cuit: string, periodo: string): Promise<ArcaLibroIva> {
    const browser = await chromium.launch({ headless: true });
    let paso = 'entrar a ARCA';
    let portal: Page | undefined;
    let p: Page | undefined;
    try {
      const context = await browser.newContext({ acceptDownloads: true });
      context.setDefaultTimeout(TIMEOUT_MS);
      portal = await context.newPage();
      await this.login(portal, credenciales);
      paso = 'abrir el Portal IVA';
      p = await this.abrirPortalIva(context, portal);
      paso = 'elegir a quién representa';
      await this.elegirRepresentadoIva(p, cuit);
      paso = 'abrir el Libro IVA del mes';
      // Un mes ya presentado no se importa ni se toca: se abre con "Ver" y queda en la vista previa.
      const situacion = await this.entrarAlLibroIva(p, cuit, periodo);
      const presentado = situacion !== 'borrador';
      if (!presentado) {
        for (const libro of ['Compras', 'Ventas'] as const) {
          paso = `importar las ${libro.toLowerCase()}`;
          await this.importarDesdeArca(p, libro);
          await p.goto(`${LIVA}/menuPresentacion.do`, { waitUntil: 'domcontentloaded' });
        }
      }
      // La vista previa a veces no termina de armarse (visto en producción, 22-12-2026): se intenta dos veces.
      for (let intento = 0; ; intento += 1) {
        try {
          paso = 'abrir la vista previa del Libro IVA';
          if (!presentado) await p.click('#btnVistaPrevia');
          const exportar = p.locator('#btnDescargarVistaPrevia');
          await exportar.waitFor({ timeout: IMPORTACION_MS });
          paso = 'bajar el archivo del Libro IVA';
          return {
            ...(await leerZipLibroIva(await this.bajarZipLibroIva(context, p))),
            presentado: situacion === 'borrador' ? '' : situacion.presentado,
          };
        } catch (error) {
          if (intento >= 1 || !(error instanceof Error) || !/Timeout/.test(error.message)) throw error;
          this.logger.warn(`Libro IVA, "${paso}": ${error.message.split('\n')[0]} — se reintenta`);
          if (presentado) await p.reload({ waitUntil: 'domcontentloaded' });
          else await p.goto(`${LIVA}/menuPresentacion.do`, { waitUntil: 'domcontentloaded' });
        }
      }
    } catch (error) {
      // Los errores propios ya se entienden; los del navegador se traducen y se registran enteros.
      if (!(error instanceof Error) || !/Timeout|locator\.|page\.|net::/.test(error.message)) throw error;
      const pagina = p ?? portal;
      const pantalla = ((await pagina?.innerText('body').catch(() => '')) ?? '').replace(/\s+/g, ' ');
      // Lo que ARCA dejó a la vista (una ventana o un cartel): suele decir por qué no siguió.
      const carteles = (await pagina
        ?.locator('.modal:visible, .alert:visible, [role="alert"]:visible, [role="dialog"]:visible')
        .allInnerTexts()
        .catch(() => [] as string[])) ?? [];
      const cartel = carteles
        .map((t) => t.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .join(' · ')
        .slice(0, 300);
      this.logger.warn(
        `Libro IVA, "${paso}": ${error.message.split('\n')[0]} | ${pagina?.url().split('?')[0]} | ${cartel || pantalla.slice(0, 300)}`,
      );
      // La lista de servicios cargó (siempre está el Administrador de Relaciones) y el Portal IVA no figura.
      if (!p && /mis servicios/i.test(pantalla) && /administrador de relaciones de clave fiscal/i.test(pantalla) && !/portal iva/i.test(pantalla)) {
        throw new Error(
          'Esta clave fiscal no tiene el servicio "Portal IVA" en ARCA. Hay que agregarlo en el Administrador de Relaciones, ' +
            'o bajar el Libro IVA desde ARCA y usar "Subir Libro IVA".',
        );
      }
      if (cartel) throw new Error(`ARCA no dejó ${paso}. En la pantalla de ARCA dice: "${cartel}"`);
      if (/closed|crash/i.test(error.message)) {
        throw new Error(`Se cerró el navegador del servidor al ${paso}. Probá de nuevo en unos minutos.`);
      }
      if (/Timeout/.test(error.message)) {
        // Sin acceso a los registros del servidor, lo que ARCA tenía en pantalla es la única pista.
        const seLee = pantalla.trim()
          ? ` En ARCA se leía: "${pantalla.trim().slice(0, 260)}" (${pagina?.url().split('?')[0].split('/').slice(-1)[0]})`
          : ' ARCA tenía la pantalla en blanco.';
        throw new Error(`ARCA tardó demasiado al ${paso}. Probá de nuevo en unos minutos.${seLee}`);
      }
      throw new Error(`ARCA no respondió al ${paso}. Probá de nuevo en unos minutos.`);
    } finally {
      await browser.close();
    }
  }

  /**
   * En un borrador, el botón de exportar abre el archivo en una ventana nueva
   * (`window.open("descargarPresentacionZIPNew.do?s=false")`, visto en ARCA el 22-12-2026): con un libro
   * grande la descarga no llegaba a la página que la esperaba (Frutos, 103 compras y 634 ventas). Se pide
   * el archivo directo con la misma sesión; tocar el botón queda como segunda opción.
   */
  private async bajarZipLibroIva(context: BrowserContext, p: Page): Promise<Buffer> {
    const exportar = p.locator('#btnDescargarVistaPrevia');
    const href = (await exportar.getAttribute('href')) ?? '';
    const destino = /^(#|javascript:|$)/i.test(href) ? 'descargarPresentacionZIPNew.do?s=false' : href;
    try {
      const respuesta = await context.request.get(new URL(destino, p.url()).toString(), { timeout: DESCARGA_MS });
      const cuerpo = await respuesta.body();
      // Un .zip empieza con "PK"; si ARCA contestó otra cosa (una página), se prueba con el botón.
      if (respuesta.ok() && cuerpo.subarray(0, 2).toString('latin1') === 'PK') return cuerpo;
      this.logger.warn(`Libro IVA: el pedido directo del archivo devolvió ${respuesta.status()} y no un .zip`);
    } catch (error) {
      this.logger.warn(`Libro IVA: falló el pedido directo del archivo: ${(error as Error).message.split('\n')[0]}`);
    }
    const enVentana = context
      .waitForEvent('page', { timeout: IMPORTACION_MS })
      .then((ventana) => ventana.waitForEvent('download', { timeout: IMPORTACION_MS }));
    const [descarga] = await Promise.all([
      Promise.any([p.waitForEvent('download', { timeout: IMPORTACION_MS }), enVentana]).catch(() => {
        throw new Error('Timeout: ARCA no entregó el archivo del Libro IVA');
      }),
      exportar.click(),
    ]);
    return readFile(await descarga.path());
  }

  /** Con otra sesión abierta del mismo CUIT, el Portal IVA a veces queda en blanco: se reabre. */
  private async abrirPortalIva(context: BrowserContext, portal: Page): Promise<Page> {
    for (let intento = 0; ; intento += 1) {
      const p = await this.abrirServicio(context, portal, 'PORTAL IVA', /siapweb\.cloud\.afip\.gob\.ar\/iva/);
      try {
        await p
          .getByText(/nueva declaración jurada|elegí una persona/i)
          .first()
          .waitFor({ state: 'attached', timeout: 25_000 });
        return p;
      } catch (error) {
        if (intento >= 2) throw error;
        await p.close();
        await portal.waitForTimeout(5000);
      }
    }
  }

  /** Portal IVA trabaja sobre una persona por vez ("Representando a: … [CUIT 20-…]"). */
  private async elegirRepresentadoIva(p: Page, cuit: string): Promise<void> {
    const conGuiones = `${cuit.slice(0, 2)}-${cuit.slice(2, 10)}-${cuit.slice(10)}`;
    const ingresar = p.locator('button', { hasText: /^\s*ingresar\s*$/i }).first();
    // Según la clave, ARCA abre directo el inicio o primero pide elegir la persona.
    if (!p.url().includes('changeRelation')) {
      await ingresar.waitFor();
      if (cuitEnPantalla(await p.innerText('body')) === cuit) return;
      const cambiar = p.locator('a[title="cambio relación"]').first();
      if (!(await cambiar.count())) {
        throw new Error(`Esta clave fiscal no representa al CUIT ${conGuiones} en el Portal IVA de ARCA.`);
      }
      await cambiar.click();
      await p.waitForURL(/changeRelation/);
    }
    const persona = p.locator('a.panel', { hasText: conGuiones });
    await p.waitForTimeout(3000);
    if (!(await persona.count())) {
      throw new Error(`Esta clave fiscal no representa al CUIT ${conGuiones} en el Portal IVA de ARCA.`);
    }
    await persona.first().click();
    await ingresar.waitFor();
    if (cuitEnPantalla(await p.innerText('body')) !== cuit) {
      throw new Error(`ARCA no dejó elegir al CUIT ${conGuiones} en el Portal IVA.`);
    }
  }

  /** Desde el inicio del Portal IVA hasta el menú del Libro IVA del período. */
  private async entrarAlLibroIva(p: Page, cuit: string, periodo: string): Promise<'borrador' | { presentado: string }> {
    const [anio, mes] = periodo.split('-');
    const nombre = `${mes}/${anio}`;
    // Primera tarjeta: "Nueva declaración jurada" (la segunda es "presentadas → Consultar").
    await p.locator('button', { hasText: /^\s*ingresar\s*$/i }).first().click();
    const selector = p.locator('select#periodo');
    await selector.waitFor();
    const opciones = await selector.locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
    if (!opciones.includes(`${anio}${mes}`)) {
      // ARCA deja de ofrecer el mes cuando ya se presentó: se busca entre las presentadas.
      return { presentado: await this.verLibroIvaPresentado(p, cuit, nombre) };
    }
    await selector.selectOption(`${anio}${mes}`);
    await p.locator('button', { hasText: /^\s*continuar\s*$/i }).click();
    // "Registración y declaración" es la tarjeta de arriba; la otra es de retenciones.
    await p.getByText('Registración y declaración').waitFor();
    await Promise.all([
      p.waitForURL(/liva\.afip\.gob\.ar.*(menuPresentacion|DatosIniciales)/i, { waitUntil: 'domcontentloaded' }),
      p.locator('button.btn-success', { hasText: /^\s*ingresar\s*$/i }).first().click(),
    ]);
    const texto = (await p.innerText('body')).replace(/\s+/g, ' ');
    if (/DatosIniciales/i.test(p.url())) {
      throw new Error(
        `El Libro IVA de ${nombre} todavía no está empezado en ARCA. Entrá una vez al Portal IVA, ` +
          'completá "Datos Iniciales" y tocá Continuar; después volvé a traerlo desde acá.',
      );
    }
    if (cuitEnPantalla(texto) !== cuit) throw new Error('ARCA abrió el Libro IVA de otra persona: no se toca.');
    if (!texto.includes(nombre) || !/Original - Borrador/i.test(texto)) {
      throw new Error(`El Libro IVA de ${nombre} no es un borrador original: no se toca. Usá "Subir Libro IVA".`);
    }
    return 'borrador';
  }

  /**
   * Declaraciones juradas presentadas → Libro IVA → "Ver" del mes: abre la vista previa de lo presentado
   * (visto en ARCA el 22-12-2026). Solo se mira: nunca se toca "Rectificar".
   */
  private async verLibroIvaPresentado(p: Page, cuit: string, nombre: string): Promise<string> {
    await p.locator('button', { hasText: /^\s*volver\s*$/i }).first().click();
    // Segunda tarjeta del inicio: "Declaraciones juradas presentadas → Consultar".
    await p.locator('button', { hasText: /^\s*ingresar\s*$/i }).first().waitFor();
    await p.locator('button', { hasText: /^\s*consultar\s*$/i }).first().click();
    // Adentro, la primera tarjeta es "Libro IVA" (la otra es la Declaración Jurada de IVA).
    await p.getByText('Declaración Jurada de IVA').first().waitFor();
    await p.locator('button', { hasText: /^\s*consultar\s*$/i }).first().click();
    await p.waitForURL(/livas\.anteriores/);
    await p.locator('td.dj-anteriores-acciones').first().waitFor({ timeout: 25_000 }).catch(() => undefined);
    // Un renglón por presentación; con rectificativas, la más nueva está arriba.
    const fila = p.locator('tr', { has: p.locator('td', { hasText: new RegExp(`^\\s*${nombre}\\s*$`) }) }).first();
    if (!(await fila.count())) {
      throw new Error(
        `ARCA no tiene el Libro IVA de ${nombre}: no está para declarar ni entre los presentados. ` +
          'Bajalo desde ARCA y usá "Subir Libro IVA".',
      );
    }
    // Última celda con fecha del renglón: "Fecha de presentación".
    const fecha = ((await fila.innerText()).match(/\d{2}\/\d{2}\/\d{4}/) ?? ['sin fecha'])[0];
    await Promise.all([
      p.waitForURL(/liva\.afip\.gob\.ar.*verVistaPrevia/i, { waitUntil: 'domcontentloaded' }),
      fila.locator('button[title="Ver"]').click(),
    ]);
    const texto = (await p.innerText('body')).replace(/\s+/g, ' ');
    if (cuitEnPantalla(texto) !== cuit) throw new Error('ARCA abrió el Libro IVA de otra persona: no se toca.');
    if (!texto.includes(nombre)) throw new Error(`ARCA abrió otro mes en lugar de ${nombre}: no se toca.`);
    return fecha;
  }

  /** Libro Compras y Libro Ventas son la misma pantalla, con los mismos botones. */
  private async importarDesdeArca(p: Page, libro: 'Compras' | 'Ventas'): Promise<void> {
    const nombre = libro.toLowerCase();
    await p.click(`#btnLibro${libro}`);
    await p.waitForURL(new RegExp(`ver${libro}\\.do`), { waitUntil: 'load' });
    await p.click('#btnDropdownImportar');
    await p.click('#lnkImportarAFIP');
    const modo = p.locator('#modoImportacionAFIP');
    await modo.waitFor({ state: 'attached' });
    // 1 = "Conservar el comprobante previamente incluído": nunca pisa lo que cargó el estudio.
    if ((await modo.inputValue()) !== '1') throw new Error('ARCA cambió la ventana de "Importar desde ARCA".');
    // Se espera la lista de tareas pedida DESPUÉS de importar: antes, la primera fila es la de otro día.
    const importada = p.waitForResponse((r) => r.url().includes('importarAFIP.do'));
    await p.locator('#btnImportarAFIPImportar').click();
    if (!(await importada).ok()) throw new Error(`ARCA no aceptó la importación de ${nombre}.`);
    await p.waitForResponse((r) => r.url().includes('f=listaTareas'));
    // La tarea nueva queda primera en el historial, que se refresca solo. Columnas: creación, tipo, ejecución, estado y una vacía.
    const estado = p.locator('#tablaTareas tbody tr').first().locator('td').nth(3);
    await p.locator('#modalTareas').waitFor();
    const limite = Date.now() + IMPORTACION_MS;
    for (;;) {
      await p.waitForTimeout(3000);
      const texto = (await estado.innerText()).trim();
      if (/^procesada/i.test(texto)) return;
      if (texto && !/^(procesando|pendiente|en proceso)/i.test(texto)) {
        throw new Error(`ARCA no pudo importar las ${nombre}: ${texto.split('\n')[0]}`);
      }
      if (Date.now() > limite) throw new Error(`ARCA tardó demasiado en importar las ${nombre}.`);
      await p.locator('#modalTareas button', { hasText: /actualizar/i }).click();
    }
  }

  /**
   * Cuentas Tributarias responde según el contribuyente elegido en su selector de
   * arriba a la derecha (ignora el CUIT que se le pasa), así que se elige cada uno
   * antes de pedir sus datos.
   */
  private async leerCuentasTributarias(context: BrowserContext, portal: Page, cuits: string[]) {
    // Desde "Mis servicios": el atajo "Estado de cuenta" del inicio manda a algunos
    // contribuyentes a la cuenta corriente (CCMA) en vez de acá.
    const p = await this.abrirServicio(context, portal, 'SISTEMA DE CUENTAS TRIBUTARIAS', /ctacte\.cloud\.afip\.gob\.ar/);
    await p.waitForLoadState('load');

    const resultado: Record<string, { deudas: Record<string, unknown>[]; faltas: Record<string, unknown>[]; vencimientos: Record<string, unknown>[] }> = {};
    const selector = p.locator('select[name="$PropertySelection"]');
    for (const cuit of cuits) {
      if (await selector.count()) {
        const opciones = await selector.locator('option').allTextContents();
        if (!opciones.map((o) => o.trim()).includes(cuit)) continue;
        const actual = (await selector.locator('option:checked').textContent())?.trim();
        if (actual !== cuit) {
          await Promise.all([p.waitForLoadState('load'), selector.selectOption({ label: cuit })]);
          await p.waitForTimeout(2000);
        }
      } else if (cuit !== cuits[0]) {
        continue;
      }
      const llamar = (metodo: string, args: unknown[]) =>
        this.getJson<CtacteRespuesta>(
          p,
          `https://ctacte.cloud.afip.gob.ar/contribuyente/rest-access/service?request=${encodeURIComponent(
            JSON.stringify({ serviceName: CTACTE_SERVICIO, methodName: metodo, arguments: args }),
          )}`,
        ).then(ctacteData);
      const [deudas, faltas, vencimientos] = await Promise.all([
        llamar('getDeudas', [Number(cuit), null]),
        llamar('getFaltasPresentacion', [Number(cuit)]),
        llamar('getVencimientos', [Number(cuit)]),
      ]);
      resultado[cuit] = {
        deudas: comoLista(deudas?.deuda as Record<string, unknown>[]),
        faltas: comoLista(faltas?.deuda as Record<string, unknown>[]),
        vencimientos: comoLista(vencimientos?.vencimiento as Record<string, unknown>[]),
      };
    }
    await p.close();
    return resultado;
  }

  /**
   * Si la clave fiscal representa a otras personas, CCMA arranca en una pantalla para
   * elegir el CUIT (`seleccionaCuit.asp`): se elige cada uno y se vuelve a esa pantalla
   * para el siguiente. Sin representados entra directo a la del propio CUIT.
   */
  private async leerCcmaPorCuit(context: BrowserContext, portal: Page, cuits: string[]) {
    const p = await this.abrirServicio(context, portal, 'CCMA - CUENTA CORRIENTE DE CONTRIBUYENTES MONOTRIBUTISTAS Y AUTONOMOS', /\/ccam\//);
    const resultado: Record<string, ArcaCuentaCorriente> = {};
    if (!p.url().includes('seleccionaCuit')) {
      resultado[cuits[0]] = await this.leerCcma(p);
    } else {
      const seleccion = p.url();
      const disponibles = await p.$$eval('select[name="selectCuit"] option', (os) =>
        os.map((o) => (o as HTMLOptionElement).value),
      );
      for (const cuit of cuits.filter((c) => disponibles.includes(c))) {
        if (!p.url().includes('seleccionaCuit')) await p.goto(seleccion, { waitUntil: 'domcontentloaded' });
        await p.selectOption('select[name="selectCuit"]', cuit);
        await Promise.all([p.waitForURL(/P02_ctacte/, { waitUntil: 'domcontentloaded' }), p.click('input[name="btnEnvia"]')]);
        resultado[cuit] = await this.leerCcma(p);
      }
    }
    await p.close();
    return resultado;
  }

  /**
   * CCMA (cuenta corriente de autónomos/monotributistas): "Cálculo de deuda" desde
   * 01/2004 hasta el mes en curso, y se leen las filas de la tabla de a 48 períodos
   * (lo máximo que permite ARCA; por defecto muestra 12).
   */
  private async leerCcma(p: Page): Promise<ArcaCuentaCorriente> {
    await p.waitForLoadState('domcontentloaded');
    const hoy = new Date();
    const desde = CCMA_DESDE;
    const hasta = `${String(hoy.getMonth() + 1).padStart(2, '0')}/${hoy.getFullYear()}`;
    await p.locator('input[name="perdesde2"]').fill(desde);
    await p.locator('input[name="perhasta2"]').fill(hasta);
    await Promise.all([p.waitForURL(/P04_ctacte/, { waitUntil: 'domcontentloaded' }), p.click('input[name="CalDeud"]')]);
    const resumen = (await p.innerText('body')).replace(/\s+/g, ' ');
    const ultimo = p.locator('#ultimoPeriodo');
    if ((await p.locator('#rango').count()) && (await ultimo.count())) {
      const antes = await ultimo.inputValue();
      await p.selectOption('#rango', '48');
      // Con 12 períodos o menos no cambia nada: no hay que esperar más.
      await p
        .waitForFunction((a) => (document.getElementById('ultimoPeriodo') as HTMLInputElement | null)?.value !== a, antes, {
          timeout: 15_000,
        })
        .catch(() => undefined);
    }
    const filas: string[][] = [];
    for (let pagina = 0; pagina < 20; pagina += 1) {
      await p.locator('#contenedor').waitFor({ state: 'attached' });
      filas.push(
        ...(await p.$$eval('#contenedor tr', (trs) =>
          trs.map((tr) => Array.from(tr.children).map((td) => (td.textContent ?? '').replace(/\s+/g, ' ').trim())),
        )),
      );
      if (!(await p.locator('#mas0').isVisible()) || !(await ultimo.count())) break;
      const antes = await ultimo.inputValue();
      await p.click('#mas0');
      await p.waitForFunction((a) => (document.getElementById('ultimoPeriodo') as HTMLInputElement | null)?.value !== a, antes);
    }
    return mapearCuentaCorriente(filas, resumen, desde, hasta);
  }

  private async leerComprobantes(
    context: BrowserContext,
    portal: Page,
    cuits: string[],
    datosDe: (cuit: string) => ArcaDatos,
  ): Promise<void> {
    const p = await this.abrirServicio(context, portal, 'MIS COMPROBANTES', /fes\.afip\.gob\.ar\/mcmp/);
    // Con representados, Mis Comprobantes trabaja sobre UNA persona por vez: la que se
    // elige con setearContribuyente.do (0 = el propio CUIT), y la consulta solo acepta
    // ese CUIT. Se recorren los índices para saber cuál es cada uno.
    const representados = await this.representadosMcmp(p);
    await p.goto(`${MCMP}/comprobantesEmitidos.do`, { waitUntil: 'domcontentloaded' });
    const disponibles = [
      ...representados.keys(),
      ...(await p.$$eval('#cuitConsultada option', (os) => os.map((o) => (o as HTMLOptionElement).value))),
    ];

    // Desde el 1 de enero del año pasado hasta ayer (ARCA informa hasta ayer), para que
    // los atajos "Este año"/"Año pasado" del selector de período tengan datos. Una
    // consulta por año calendario, para no pasar el tope de rango de Mis Comprobantes.
    const ayer = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const rangos = [
      `01/01/${ayer.getFullYear() - 1} - 31/12/${ayer.getFullYear() - 1}`,
      `01/01/${ayer.getFullYear()} - ${ddmmyyyy(ayer)}`,
    ];
    const clasesPorTipo: Record<string, Map<string, string>> = {};
    for (const t of ['E', 'R']) {
      const tipos = await this.getJson<{ datos: { clave: string; valor: string }[] }>(p, `${MCMP}/ajax.do?f=tiposComprobantes&t=${t}`);
      clasesPorTipo[t] = new Map((tipos.datos ?? []).map((x) => [x.clave, x.valor]));
    }

    for (const cuit of cuits) {
      const datos = datosDe(cuit);
      if (!disponibles.includes(cuit)) {
        datos.notas.comprobantes =
          `ARCA no ofrece "Mis Comprobantes" del CUIT ${cuit} con esta clave fiscal. ` +
          'Hay que habilitar el servicio para este CUIT en el Administrador de Relaciones de ARCA.';
        continue;
      }
      try {
        const id = representados.get(cuit);
        if (id !== undefined) {
          await p.goto(`${MCMP}/setearContribuyente.do?idContribuyente=${id}`, { waitUntil: 'domcontentloaded' });
        }
        const resultado = [];
        for (const [t, tipo] of [['E', 'venta'], ['R', 'compra']] as const) {
          for (const rango of rangos) {
            const filas = await this.consultarMcmp(p, t, rango, cuit);
            resultado.push(...filas.map((f) => mapearComprobante(f, tipo, clasesPorTipo[t])));
          }
        }
        datos.comprobantes = resultado.sort((a, b) => b.fecha.localeCompare(a.fecha));
      } catch (error) {
        datos.notas.comprobantes = `No se pudo leer de ARCA: ${error instanceof Error ? error.message : 'error desconocido'}`;
      }
    }
    await p.close();
  }

  /**
   * CUIT → índice de `setearContribuyente.do` ("Representando a: … [30-70895255-5]").
   * Un índice que no existe deja la persona anterior: ahí se corta.
   */
  private async representadosMcmp(p: Page): Promise<Map<string, number>> {
    const mapa = new Map<string, number>();
    for (let id = 0; id < 100; id += 1) {
      await p.goto(`${MCMP}/setearContribuyente.do?idContribuyente=${id}`, { waitUntil: 'domcontentloaded' });
      const cuit = cuitRepresentado(await p.innerText('body'));
      if (!cuit || mapa.has(cuit)) break;
      mapa.set(cuit, id);
    }
    return mapa;
  }

  /** Mis Comprobantes procesa la consulta en diferido: se genera y después se pide el resultado. */
  private async consultarMcmp(p: Page, t: 'E' | 'R', rango: string, cuit: string): Promise<(string | null)[][]> {
    const url = `${MCMP}/ajax.do?f=generarConsulta&t=${t}&fechaEmision=${encodeURIComponent(rango)}&tiposComprobantes=&cuitConsultada=${cuit}`;
    let generada: { estado: string; datos?: { idConsulta: string } } | undefined;
    // Si se generan dos consultas muy seguidas, ARCA contesta un código "BL..." en vez
    // de JSON: se espera y se reintenta.
    for (let intento = 0; !generada; intento += 1) {
      await p.waitForTimeout(3000);
      try {
        generada = await this.getJson(p, url);
      } catch (error) {
        if (intento >= 3) throw error;
        await p.waitForTimeout(5000 * (intento + 1));
      }
    }
    const id = generada.datos?.idConsulta;
    if (!id) throw new Error(`Mis Comprobantes no generó la consulta (${t})`);
    for (let intento = 0; intento < 10; intento += 1) {
      const lista = await this.getJson<{ datos?: { consulta?: { estado?: string; error?: string }; data?: (string | null)[][] } }>(
        p,
        `${MCMP}/ajax.do?f=listaResultados&id=${id}`,
      );
      const consulta = lista.datos?.consulta;
      if (consulta?.error) throw new Error(`Mis Comprobantes: ${consulta.error}`);
      if (lista.datos?.data?.length || (consulta?.estado && consulta.estado !== 'PE')) {
        return lista.datos?.data ?? [];
      }
      await p.waitForTimeout(2000);
    }
    throw new Error('Mis Comprobantes tardó demasiado en responder');
  }

  /**
   * Abre un servicio desde "Mis servicios" del portal (ARCA lo abre en una
   * pestaña nueva ya autenticada) y espera a que cargue. A veces esa pestaña se
   * queda trabada en el login de ARCA: se cierra y se vuelve a abrir una vez.
   */
  private async abrirServicio(
    context: BrowserContext,
    portal: Page,
    titulo: string,
    destino: RegExp,
    reintento = false,
  ): Promise<Page> {
    await portal.goto(`${PORTAL}/app/mis-servicios`, { waitUntil: 'domcontentloaded' });
    const tarjeta = portal.getByText(titulo, { exact: true }).first();
    await tarjeta.waitFor();
    const nueva = await this.abrirPestana(portal, () => tarjeta.click());
    try {
      await nueva.waitForURL(destino, { waitUntil: 'commit' });
    } catch (error) {
      await nueva.close();
      if (reintento) throw error;
      return this.abrirServicio(context, portal, titulo, destino, true);
    }
    await nueva.waitForLoadState('domcontentloaded');
    await nueva.waitForTimeout(3000);
    return nueva;
  }

  /**
   * Clic que abre una pestaña nueva desde `portal` (se espera la pestaña que abre esa
   * página, no cualquiera: hay varios servicios abriéndose a la vez). ARCA a veces
   * tarda o ignora el primer clic, así que se reintenta una vez antes de darse por vencido.
   */
  private async abrirPestana(portal: Page, clic: () => Promise<void>): Promise<Page> {
    for (let intento = 0; ; intento += 1) {
      try {
        const [nueva] = await Promise.all([portal.waitForEvent('popup', { timeout: TIMEOUT_MS }), clic()]);
        return nueva;
      } catch (error) {
        if (intento >= 1) throw error;
      }
    }
  }

  /** Corre `leer` con una pestaña propia del portal (misma sesión), y la cierra al terminar. */
  private async conPortal<T>(context: BrowserContext, leer: (portal: Page) => Promise<T>): Promise<T> {
    const portal = await context.newPage();
    try {
      return await leer(portal);
    } finally {
      await portal.close();
    }
  }

  /** GET dentro de la sesión del navegador (cookies de ARCA incluidas). */
  private async getJson<T>(p: Page, url: string): Promise<T> {
    const { status, texto } = await p.evaluate(async (u) => {
      const r = await fetch(u, { credentials: 'include' });
      return { status: r.status, texto: await r.text() };
    }, url);
    if (status !== 200) throw new Error(`ARCA respondió ${status}`);
    try {
      return JSON.parse(texto) as T;
    } catch {
      throw new Error(`ARCA devolvió una respuesta inesperada: ${texto.slice(0, 80)}`);
    }
  }

  private async login(page: Page, { cuit, password }: ArcaCredenciales): Promise<void> {
    await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded' });

    await page.fill('[id="F1:username"]', cuit);
    await page.click('[id="F1:btnSiguiente"]');

    const paso2 = await Promise.race([
      page.waitForSelector('[id="F1:password"]').then(() => 'password' as const),
      page.waitForSelector('.alert-danger, [id="F1:msg"]').then(() => 'error' as const),
    ]);
    if (paso2 === 'error') {
      throw new Error(`ARCA rechazó el CUIT: ${await this.mensajeError(page)}`);
    }
    await this.verificarCaptcha(page);

    await page.fill('[id="F1:password"]', password);
    await page.click('[id="F1:btnIngresar"]');

    // Si no llega al portal, la clave no fue aceptada.
    await page.waitForURL(/portalcf\.cloud\.afip\.gob\.ar/, { timeout: 30_000 }).catch(() => undefined);
    if (!page.url().includes('portalcf.cloud.afip.gob.ar')) {
      await this.verificarCaptcha(page);
      throw new Error(`ARCA no aceptó la clave fiscal: ${await this.mensajeError(page)}`);
    }
  }

  private async verificarCaptcha(page: Page): Promise<void> {
    // Solo cuenta si está a la vista: el login de ARCA trae elementos de captcha ocultos siempre.
    const visible = await page.$$eval('iframe[src*="captcha"], [id*="captcha" i], .g-recaptcha', (els) =>
      els.some((e) => (e as HTMLElement).offsetWidth > 0 || (e as HTMLElement).offsetHeight > 0),
    );
    if (visible) {
      throw new Error('ARCA pidió un captcha; no se puede entrar automáticamente en este momento');
    }
  }

  private async mensajeError(page: Page): Promise<string> {
    const el = await page.$('.alert-danger, [id="F1:msg"], .ui-messages-error');
    const texto = el ? (await el.innerText()).trim() : '';
    return texto || 'sin detalle';
  }
}

/** El .zip que baja ARCA trae los dos CSV en ANSI (Windows), no en UTF-8. */
export async function leerZipLibroIva(zip: Buffer): Promise<ArcaLibroIva> {
  const archivos = await JSZip.loadAsync(zip);
  const leer = async (nombre: string) => {
    const archivo = archivos.file(nombre);
    if (!archivo) throw new Error(`El Libro IVA que bajó ARCA no trae ${nombre}.`);
    return new TextDecoder('windows-1252').decode(await archivo.async('uint8array'));
  };
  return { compras: await leer('comprobantes_compras.csv'), ventas: await leer('comprobantes_ventas.csv') };
}

interface SetiRespuesta<T> {
  success: boolean;
  data: T | null;
  error: string;
}

function setiData<T>(r: SetiRespuesta<T>): T | null {
  if (!r.success) throw new Error(r.error || 'SETI respondió con error');
  return r.data;
}

const CTACTE_SERVICIO = 'afip.dit.sct.homeContribuyenteView.services.HomeContribuyenteViewService';

interface CtacteRespuesta {
  'afip.dit.sct.restaccessCommon.model.Respuesta': {
    data: Record<string, unknown> | '' | null;
    status: { tipoEstado: string; mensaje?: string };
  };
}

function ctacteData(r: CtacteRespuesta): Record<string, unknown> | null {
  const respuesta = r['afip.dit.sct.restaccessCommon.model.Respuesta'];
  if (respuesta?.status?.tipoEstado !== 'SUCCESS') {
    throw new Error(respuesta?.status?.mensaje || 'Cuentas Tributarias respondió con error');
  }
  return respuesta.data || null;
}

/** El propio CUIT primero; si ARCA no lo lista (no debería pasar), se agrega igual. */
function ordenarContribuyentes(lista: ArcaContribuyente[], cuitPropio: string): ArcaContribuyente[] {
  const propio = lista.find((c) => c.cuit === cuitPropio) ?? { cuit: cuitPropio, nombre: '' };
  return [propio, ...lista.filter((c) => c.cuit !== cuitPropio)];
}

function ddmmyyyy(d: Date): string {
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}
