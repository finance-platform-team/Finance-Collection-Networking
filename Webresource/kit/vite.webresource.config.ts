/**
 * Builds the Code App as ONE self-contained, minified HTML file
 * (Webresource/index.html) that can be uploaded as a Dataverse web resource
 * (type: Webpage (HTML)).
 *
 * Run from the project root:
 *   npx vite build --config Webresource/kit/vite.webresource.config.ts
 *
 * The app's own source is not edited. The Power Apps SDK and any
 * cross-environment configuration are swapped for same-environment shims at
 * build time.
 */
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const kitDir = path.dirname(fileURLToPath(import.meta.url));
// The kit lives in <project>/Webresource/kit/: walk up to the project root (the folder with power.config.json / package.json).
const root = (() => {
  for (let d = kitDir; d !== path.dirname(d); d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, 'power.config.json')) || (fs.existsSync(path.join(d, 'package.json')) && fs.existsSync(path.join(d, 'index.html')))) return d;
  }
  return path.resolve(kitDir, '..', '..');
})();
const norm = (p: string) => path.resolve(p).replace(/\\/g, '/').toLowerCase();

/**
 * Project files whose module must be replaced by a same-environment version.
 * Key: path relative to the project root. Value: path relative to this folder.
 * Example for an app generated with cross-environment table services:
 *   'src/generated/crossEnvironmentConfig.ts': 'shims/crossEnvironmentConfig.ts',
 * Leave empty when the app has no cross-environment configuration.
 */
const FILE_REDIRECTS: Record<string, string> = {
  /*__FILE_REDIRECTS__*/
};

function redirectFiles(map: Record<string, string>): Plugin {
  const targets = new Map(Object.entries(map).map(([from, to]) => [norm(path.resolve(root, from)), path.resolve(kitDir, to)]));
  return {
    name: 'webresource:redirect-files',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer || targets.size === 0) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved) return null;
      const hit = targets.get(norm(resolved.id.split('?')[0]));
      return hit ?? null;
    },
  };
}

/** A web resource is a single file: inline icons from /public referenced by index.html, drop other public links. */
function inlinePublicLinks(): Plugin {
  const publicDir = path.resolve(root, 'public');
  const mime: Record<string, string> = { '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.webp': 'image/webp' };
  return {
    name: 'webresource:inline-public-links',
    // 'pre' = run on the source index.html only, before Vite injects the bundle tags.
    transformIndexHtml: {
      order: 'pre',
      handler(html: string) {
      return html.replace(/<link([^>]*?)href="(?:\.?\/)([^"]+)"([^>]*)>/g, (tag, a, file, b) => {
        if (/^https?:/i.test(file) || file.startsWith('src/')) return tag;
        const abs = path.join(publicDir, file);
        const type = mime[path.extname(file).toLowerCase()];
        if (fs.existsSync(abs) && type) {
          return `<link${a}href="data:${type};base64,${fs.readFileSync(abs).toString('base64')}"${b}>`;
        }
        console.warn(`[webresource] Removed <link> to "${file}" — it would be a separate file that a single web resource cannot serve.`);
        return '';
      });
      },
    },
  };
}

/**
 * The Code App loads Outfit / Inter / JetBrains Mono / Plus Jakarta Sans from
 * fonts.googleapis.com. A web resource must not depend on that host (CSP,
 * firewalls, offline), so swap the <link> for the same fonts embedded as data
 * URIs. The files live in kit/fonts/ (refresh with: node Webresource/kit/fonts/fetch-fonts.mjs).
 */
function inlineGoogleFonts(): Plugin {
  const fontsDir = path.resolve(kitDir, 'fonts');
  return {
    name: 'webresource:inline-google-fonts',
    transformIndexHtml: {
      order: 'pre',
      handler(html: string) {
        const cssFile = path.join(fontsDir, 'fonts.css');
        if (!fs.existsSync(cssFile)) {
          console.warn('[webresource] kit/fonts/fonts.css missing — Google Fonts stay as an external link. Run: node Webresource/kit/fonts/fetch-fonts.mjs');
          return html;
        }
        // Google serves one rule per weight, all pointing at the same variable font file.
        // Merge them into one rule per file with a weight range, so each file is embedded once.
        const rules = new Map<string, { family: string; style: string; range: string; weights: number[] }>();
        for (const block of fs.readFileSync(cssFile, 'utf8').match(/@font-face\s*{[^}]*}/g) ?? []) {
          const get = (prop: string) => (block.match(new RegExp(`${prop}:\\s*([^;]+);`)) || [])[1]?.trim() ?? '';
          const file = (block.match(/url\(\.\/([^)]+\.woff2)\)/) || [])[1];
          if (!file) continue;
          const r = rules.get(file) ?? { family: get('font-family'), style: get('font-style'), range: get('unicode-range'), weights: [] };
          r.weights.push(...get('font-weight').split(/\s+/).map(Number));
          rules.set(file, r);
        }
        const css = [...rules]
          .map(([file, r]) => {
            const lo = Math.min(...r.weights), hi = Math.max(...r.weights);
            const data = fs.readFileSync(path.join(fontsDir, file)).toString('base64');
            return `@font-face{font-family:${r.family};font-style:${r.style};font-weight:${lo === hi ? lo : `${lo} ${hi}`};font-display:swap;src:url(data:font/woff2;base64,${data}) format('woff2');unicode-range:${r.range}}`;
          })
          .join('');
        return html
          .replace(/<link[^>]*rel="preconnect"[^>]*fonts\.(googleapis|gstatic)\.com[^>]*>\s*/g, '')
          .replace(/<link[^>]*href="https:\/\/fonts\.googleapis\.com\/[^"]*"[^>]*>/, `<style>${css}</style>`);
      },
    },
  };
}

export default defineConfig({
  root,
  base: './',
  publicDir: false,
  plugins: [redirectFiles(FILE_REDIRECTS), react(), inlineGoogleFonts(), inlinePublicLinks(), viteSingleFile({ removeViteModuleLoader: true })],
  resolve: {
    alias: [
      { find: /^@microsoft\/power-apps\/app$/, replacement: path.resolve(kitDir, 'shims/power-apps-app.ts') },
      { find: /^@microsoft\/power-apps\/data$/, replacement: path.resolve(kitDir, 'shims/power-apps-data.ts') },
    ],
  },
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    // Everything lives in Webresource/: index.html (built), MIGRATION-REPORT.md and kit/.
    // emptyOutDir must stay false, or the build would delete the kit and the report.
    outDir: path.resolve(root, 'Webresource'),
    emptyOutDir: false,
    minify: 'esbuild',
    cssMinify: true,
    sourcemap: false,
    assetsInlineLimit: () => true,
    cssCodeSplit: false,
    chunkSizeWarningLimit: 10000,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
