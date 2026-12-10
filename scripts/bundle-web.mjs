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

// Link previews (iMessage, Slack, social): absolute URLs for this deploy, so a
// deploy preview shows its own share image and the live site shows the live one.
const SITE = (process.env.CONTEXT === 'production' ? process.env.URL : process.env.DEPLOY_PRIME_URL) || 'https://fourball.levyanalytics.com';
const SHARE_TITLE = 'FourBall — Plan the trip. Skip the group chat.';
const SHARE_DESC = 'Four guys. Four cities. FourBall plans it all.';
const shareTags = `<meta name="description" content="${SHARE_DESC}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="FourBall">
<meta property="og:title" content="${SHARE_TITLE}">
<meta property="og:description" content="${SHARE_DESC}">
<meta property="og:url" content="${SITE}/">
<meta property="og:image" content="${SITE}/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="FourBall logo. Less Hassle. More Golf.">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${SHARE_TITLE}">
<meta name="twitter:description" content="${SHARE_DESC}">
<meta name="twitter:image" content="${SITE}/og.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">`;

const full = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
${shareTags}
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
for (const f of ['og.png', 'apple-touch-icon.png']) {
  await writeFile(new URL('../public/' + f, import.meta.url), await readFile(new URL('../packages/web/src/' + f, import.meta.url)));
}

// One page serves every path: the cover (/), the search (/book), How It Works and Contact Us.
await writeFile(new URL('../public/_redirects', import.meta.url), [
  '/book /index.html 200', '/book/* /index.html 200', '/how-it-works /index.html 200', '/contact /index.html 200',
].join('\n') + '\n');

// Crawlers should index the planner but never the metered flight endpoint.
await writeFile(new URL('../public/robots.txt', import.meta.url), 'User-agent: *\nAllow: /\nDisallow: /api/\n');

console.error(`artifact.html  ${(content.length / 1024).toFixed(0)} KB`);
console.error(`public/index.html written`);
console.error(`index.html     ${(full.length / 1024).toFixed(0)} KB`);
