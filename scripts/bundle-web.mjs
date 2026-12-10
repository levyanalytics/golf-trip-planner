#!/usr/bin/env node
// Produces two outputs from one source:
//   dist/artifact.html          content-only, data inlined (for publishing)
//   packages/web/src/index.html full document (for the local server)
// Core pipeline modules are inlined so the browser runs the same filter code
// as the server rather than a reimplementation of it.
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const read = (p) => readFile(new URL('../' + p, import.meta.url), 'utf8');

const CORE = ['geo.js', 'filters.js', 'cost.js', 'pipeline.js', 'booking.js'];
const parts = [];
for (const f of CORE) {
  let src = await read('packages/core/src/' + f);
  src = src
    .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace(/^export\s+(?=(async\s+)?(const|function|class|let|var))/gm, '');
  parts.push(`/* ---- core/${f} ---- */\n${src.trim()}`);
}

const body = await read('packages/web/src/app-body.html');
const app = await read('packages/web/src/app.js');
const index = JSON.parse(await read('dist/web-index.json'));
const airports = JSON.parse(await read('dist/web-airports.json'));

const script = `<script>
(function () {
"use strict";
const INDEX = ${JSON.stringify(index)};
const AIRPORTS = ${JSON.stringify(airports)};
${parts.join('\n\n')}

${app}
})();
</script>`;

const content = body.trimEnd() + '\n' + script + '\n';

await mkdir('dist', { recursive: true });
await writeFile(new URL('../dist/artifact.html', import.meta.url), content);

const full = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0b100e" media="(prefers-color-scheme: dark)">
</head>
<body>
${content}</body>
</html>
`;
await writeFile(new URL('../packages/web/src/index.html', import.meta.url), full);

// public/ is what the host serves
await mkdir(new URL('../public', import.meta.url), { recursive: true });
await writeFile(new URL('../public/index.html', import.meta.url), full);

await writeFile(new URL('../public/favicon.svg', import.meta.url), await read('packages/web/src/favicon.svg'));

// One page serves every path: the cover (/), the search (/book), How It Works and Contact Us.
await writeFile(new URL('../public/_redirects', import.meta.url), [
  '/book /index.html 200', '/book/* /index.html 200', '/how-it-works /index.html 200', '/contact /index.html 200',
].join('\n') + '\n');

// Crawlers should index the planner but never the metered flight endpoint.
await writeFile(new URL('../public/robots.txt', import.meta.url), 'User-agent: *\nAllow: /\nDisallow: /api/\n');

console.error(`artifact.html  ${(content.length / 1024).toFixed(0)} KB`);
console.error(`public/index.html written`);
console.error(`index.html     ${(full.length / 1024).toFixed(0)} KB`);
