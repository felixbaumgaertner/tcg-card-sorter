// Runs check.ts (TypeScript, imports the app's sort code) through Vite's module loader.
//   cd app && nice -n 10 node scripts/plancheck/run.mjs [randomFullOrder=20000] [randomPerSimpleMode=3000]
// Writes results.txt and failing.json next to this file. No network.
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../..');
const server = await createServer({ root, configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } });
try {
	if (process.argv[2] === 'rejects') await (await server.ssrLoadModule('/scripts/plancheck/rejects.ts')).main({ out: process.env.PLANCHECK_OUT ?? here });
	else if (process.argv[2] === 'between') await (await server.ssrLoadModule('/scripts/plancheck/between.ts')).main({ out: here });
	else await (await server.ssrLoadModule('/scripts/plancheck/check.ts')).main({ full: Number(process.argv[2] ?? 20000), simple: Number(process.argv[3] ?? 3000), out: process.env.PLANCHECK_OUT ?? here });
} finally {
	await server.close();
}
