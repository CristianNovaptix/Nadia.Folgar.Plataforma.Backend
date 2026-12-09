import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * En Heroku el navegador se instala dentro de `node_modules` (`heroku-postbuild` con
 * `PLAYWRIGHT_BROWSERS_PATH=0`), pero al arrancar Playwright lo busca en `~/.cache` salvo
 * que esa misma variable esté cargada. Si el navegador está en `node_modules`, se usa ese.
 * Tiene que importarse antes que `playwright-core`.
 */
const local = join(dirname(require.resolve('playwright-core/package.json')), '.local-browsers');
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && existsSync(local)) {
  process.env.PLAYWRIGHT_BROWSERS_PATH = '0';
}
