const fs = require('fs');
const path = require('path');

const htmlPath = path.join(__dirname, '..', 'dist', 'index.html');
let html = fs.readFileSync(htmlPath, 'utf8');

const iosTags = [
  '<link rel="apple-touch-icon" href="/apple-touch-icon.png" />',
  '<link rel="manifest" href="/manifest.json" />',
  '<meta name="apple-mobile-web-app-capable" content="yes" />',
  '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />',
  '<meta name="apple-mobile-web-app-title" content="AutoTrack" />',
  '<meta name="theme-color" content="#111528" />',
].join('\n    ');

html = html.replace(
  'content="width=device-width, initial-scale=1, shrink-to-fit=no"',
  'content="width=device-width, initial-scale=1, shrink-to-fit=no, viewport-fit=cover"',
);

if (!html.includes('apple-touch-icon')) {
  html = html.replace('</head>', `    ${iosTags}\n  </head>`);
}

fs.writeFileSync(htmlPath, html, 'utf8');
console.log('Injected iOS PWA meta tags and apple-touch-icon into dist/index.html');
