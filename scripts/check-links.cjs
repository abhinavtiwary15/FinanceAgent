const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '..');
const skipDirs = new Set(['node_modules', '.git', 'dist', 'dist-desktop', 'agents', '.agents']);

function walk(dir, ext, results = []) {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (skipDirs.has(entry.name)) continue;
      const rel = path.relative(root, path.join(dir, entry.name)).replace(/\\/g, '/');
      if (rel === 'docs/release' || rel === 'docs/redesign') continue;
      walk(path.join(dir, entry.name), ext, results);
    } else if (entry.isFile() && ext.test(entry.name)) {
      results.push(path.join(dir, entry.name));
    }
  }
  return results;
}

function checkMarkdownLinks() {
  const files = walk(root, /\.md$/i);
  const errors = [];
  let checked = 0;

  for (const file of files) {
    const relFile = path.relative(root, file).replace(/\\/g, '/');
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    let inFence = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const linkRx = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
      let match;
      while ((match = linkRx.exec(line)) !== null) {
        const raw = match[1].replace(/^<|>$/g, '');
        if (!raw || /^(?:https?:|mailto:|data:|#)/i.test(raw)) continue;
        const clean = raw.split('#')[0].split('?')[0];
        if (!clean) continue;
        checked++;
        const target = clean.startsWith('/')
          ? path.join(root, clean.slice(1))
          : path.resolve(path.dirname(file), clean);
        if (!fs.existsSync(target)) {
          errors.push(`${relFile}:${i + 1} -> ${raw}`);
        }
      }
    }
  }
  return { checked, errors };
}

async function checkDocsRoutes() {
  const guidesUrl = pathToFileURL(path.join(root, 'src/features/docs/guides.mjs')).href;
  const { guides } = await import(guidesUrl);
  const validIds = new Set([...guides.map(g => g.id), 'complete']);
  const srcFiles = walk(path.join(root, 'src'), /\.(?:js|jsx|mjs|cjs)$/i);
  const errors = [];
  let checked = 0;

  for (const file of srcFiles) {
    const relFile = path.relative(root, file).replace(/\\/g, '/');
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const m of line.matchAll(/documentationPath\(\s*['"]([^'"]+)['"]\s*\)/g)) {
        checked++;
        if (!validIds.has(m[1])) {
          errors.push(`${relFile}:${i + 1} -> documentationPath('${m[1]}')`);
        }
      }
      for (const m of line.matchAll(/href\s*=\s*["']\/docs\/([^"'#?]+)["']/g)) {
        checked++;
        if (!validIds.has(m[1])) {
          errors.push(`${relFile}:${i + 1} -> /docs/${m[1]}`);
        }
      }
    }
  }
  return { checked, errors };
}

async function main() {
  const md = checkMarkdownLinks();
  const docs = await checkDocsRoutes();
  const errors = [...md.errors, ...docs.errors];
  if (errors.length) {
    console.error('Link check failed:');
    for (const err of errors) console.error('  ' + err);
    process.exitCode = 1;
    return;
  }
  console.log(`Link check passed: ${md.checked} markdown relative links and ${docs.checked} docs routes verified.`);
}

main().catch(err => {
  console.error(err.message || err);
  process.exitCode = 1;
});
