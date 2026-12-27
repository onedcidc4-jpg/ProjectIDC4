const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = __dirname;
const srcHtml = path.join(root, 'public', 'index.html');
const gasFile = path.join(root, 'gas', 'Code.gs');
const serverFile = path.join(root, 'server.js');

console.log('=== IDC4 Rack Management Build ===');

// 1. Validate JS syntax in server.js & gas/Code.gs
[
  { label: 'server.js', file: serverFile },
  { label: 'gas/Code.gs', file: gasFile },
  { label: 'gas_construction/Code.gs', file: path.join(root, 'gas_construction', 'Code.gs') }
].forEach(({ label, file }) => {
  if (!fs.existsSync(file)) return;
  const code = fs.readFileSync(file, 'utf8');
  new vm.Script(code, { filename: label });
  console.log(`[OK] Syntax verified: ${label}`);
});

// 2. Read public/index.html and validate inline <script> blocks
if (!fs.existsSync(srcHtml)) {
  console.error('[ERROR] Missing public/index.html');
  process.exit(1);
}
const html = fs.readFileSync(srcHtml, 'utf8');
const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
scripts.forEach((m, i) => {
  new vm.Script(m[1], { filename: `public/index.html#script_${i}` });
  console.log(`[OK] Inline script #${i + 1} syntax verified`);
});

// 3. Check .gitignore protects .env and node_modules
const giPath = path.join(root, '.gitignore');
const gi = fs.existsSync(giPath) ? fs.readFileSync(giPath, 'utf8') : '';
if (!gi.includes('.env') || !gi.includes('node_modules')) {
  fs.writeFileSync(giPath, 'node_modules/\n.env\n.DS_Store\n', 'utf8');
  console.log('[OK] Updated .gitignore (.env & node_modules protected)');
} else {
  console.log('[OK] .gitignore verified');
}

// 4. Build clean output for GitHub Pages (root index.html + docs/index.html)
const stamp = new Date().toISOString();
const builtHtml = html.replace(
  '<!DOCTYPE html>',
  `<!DOCTYPE html>\n<!-- Built by npm run build at ${stamp} -->`
);

fs.writeFileSync(path.join(root, 'index.html'), builtHtml, 'utf8');
const docsDir = path.join(root, 'docs');
fs.mkdirSync(docsDir, { recursive: true });
fs.writeFileSync(path.join(docsDir, 'index.html'), builtHtml, 'utf8');
fs.writeFileSync(path.join(docsDir, '.nojekyll'), '', 'utf8');

console.log(`[OK] Built index.html (${(Buffer.byteLength(builtHtml) / 1024).toFixed(1)} KB)`);
console.log('[OK] Built docs/index.html + docs/.nojekyll');
// 5. Validate & build Construction Project Dashboard sub-app (public/construction/index.html)
const consSrc = path.join(root, 'public', 'construction', 'index.html');
if (fs.existsSync(consSrc)) {
  const consHtml = fs.readFileSync(consSrc, 'utf8');
  const consScripts = [...consHtml.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
  consScripts.forEach((m, i) => {
    new vm.Script(m[1], { filename: `public/construction/index.html#script_${i}` });
  });
  console.log(`[OK] Construction Dashboard verified (${consScripts.length} inline scripts)`);
  const consOut = path.join(root, 'construction');
  const docsConsOut = path.join(docsDir, 'construction');
  fs.mkdirSync(consOut, { recursive: true });
  fs.mkdirSync(docsConsOut, { recursive: true });
  fs.writeFileSync(path.join(consOut, 'index.html'), consHtml, 'utf8');
  fs.writeFileSync(path.join(docsConsOut, 'index.html'), consHtml, 'utf8');
  console.log(`[OK] Built construction/index.html & docs/construction/index.html (${(Buffer.byteLength(consHtml) / 1024).toFixed(1)} KB)`);
}

console.log('=== Build Complete! Ready to git add / commit / push ===');
