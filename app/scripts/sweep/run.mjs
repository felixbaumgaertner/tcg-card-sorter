// Runs sweep.ts (TypeScript, imports the app's reader code) through Vite's module loader.
//   cd app && UV_THREADPOOL_SIZE=1 nice -n 10 node scripts/sweep/run.mjs [minutes] [maxTrials]
//   node scripts/sweep/run.mjs twins [cards] [first]   (the twin rule: twins.txt, twins.json)
//   node scripts/sweep/run.mjs listword [cards] [first]   (the list of the pass before as a second witness: listword.txt)
//   node scripts/sweep/run.mjs report      (wrong.txt again from results.json, with the guard analysis)
// Writes results.json, results.txt and wrong.txt next to this file. No network.
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../..');
const server = await createServer({ root, configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } });
try {
	if (process.argv[2] === 'twins') await (await server.ssrLoadModule('/scripts/sweep/twins.ts')).main({ cards: Number(process.argv[3] ?? 300), first: Number(process.argv[4] ?? 0), out: process.env.SWEEP_OUT ?? here });
	else if (process.argv[2] === 'listword') await (await server.ssrLoadModule('/scripts/sweep/listword.ts')).main({ cards: Number(process.argv[3] ?? 240), first: Number(process.argv[4] ?? 0), out: process.env.SWEEP_OUT ?? here });
	else if (process.argv[2] === 'report') await (await server.ssrLoadModule('/scripts/sweep/report.ts')).main({ out: process.env.SWEEP_OUT ?? here });
	else {
		const mod = await server.ssrLoadModule('/scripts/sweep/sweep.ts');
		await mod.main({ minutes: Number(process.argv[2] ?? 160), maxTrials: Number(process.argv[3] ?? 1e9), out: process.env.SWEEP_OUT ?? here });
	}
} finally {
	await server.close();
}
