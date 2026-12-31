import fs from 'node:fs';
import path from 'node:path';
import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../..');
const outfile = path.resolve(process.argv[2] || path.join(repoRoot, 'desktop/stage/app-server/server.cjs'));

fs.mkdirSync(path.dirname(outfile), { recursive: true });

// Exclude dev-only Vite middleware cleanly from the standalone desktop production bundle
const excludeVitePlugin = {
  name: 'exclude-vite-in-desktop-prod',
  setup(build) {
    build.onResolve({ filter: /^vite$/ }, () => ({
      path: 'vite',
      namespace: 'desktop-prod-empty-vite',
    }));
    build.onLoad({ filter: /.*/, namespace: 'desktop-prod-empty-vite' }, () => ({
      contents: 'export function createServer() { throw new Error("Vite dev server is disabled in desktop production builds."); }',
      loader: 'js',
    }));
  },
};

const result = await esbuild.build({
  entryPoints: [path.join(repoRoot, 'server.ts')],
  outfile,
  bundle: true,
  metafile: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  logLevel: 'info',
  define: {
    'process.env.NODE_ENV': '"production"',
    'process.env.ELECTRON_DESKTOP': '"1"',
  },
  plugins: [excludeVitePlugin],
});

const builtins = new Set(builtinModules.flatMap((m) => [m, m.startsWith('node:') ? m.slice(5) : `node:${m}`]));
builtins.add('node:sqlite');

const outputEntries = Object.values(result.metafile.outputs);
const imports = [...new Set(outputEntries.flatMap((o) => (o.imports || []).filter((i) => i.external).map((i) => i.path)))];
const external = imports.filter((r) => !builtins.has(r));
if (external.length > 0) {
  console.error(`[build-server] ERROR: Unbundled external dependencies found: ${external.join(', ')}`);
  process.exit(1);
}

console.log(`[build-server] OK: ${path.basename(outfile)} built (${(fs.statSync(outfile).size / (1024 * 1024)).toFixed(2)} MB)`);
console.log(`[build-server] OK: ${imports.length} external imports, ALL Node.js built-ins (zero node_modules required).`);
