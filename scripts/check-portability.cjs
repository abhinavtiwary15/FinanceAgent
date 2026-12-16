const fs = require('node:fs');
const path = require('node:path');
const { Linter } = require('eslint');

const root = path.resolve(__dirname, '..');
const literalRules = [
  ['Windows command', /\b(?:powershell\.exe|pwsh(?:\.exe)?|taskkill(?:\.exe)?)\b/i],
  ['Windows drive path', /(?<![a-z])[a-z]:[\\/]/i],
  ['fixed port', /(?:\/\/(?:\[[^\]]+\]|[\w.-]+):[1-9]\d{0,4}(?!\d)|--port(?:=|\s+)[1-9]\d{0,4}\b)/i],
];
const guard = /\b(?:process\.platform\b|os\.platform\s*\(|existsSync\s*\(|accessSync\s*\(|isExecutable\s*\(|chromeSkip\b|powerShellSkip\b)/;
const fixture = /\/\/\s*portability-fixture:\s*\S/;

function* filesBelow(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* filesBelow(file);
    else if (/\.(?:cjs|mjs|js|jsx)$/.test(entry.name)) yield file;
  }
}

const fixedNumber = node => node?.type === 'Literal' && /^[1-9]\d{0,4}$/.test(String(node.value));
const typeIs = (node, ...types) => types.includes(node?.type);

function hasGuard(node, source) {
  for (let current = node; current.parent; current = current.parent) {
    const parent = current.parent;
    if (typeIs(parent, 'IfStatement', 'ConditionalExpression') && current !== parent.test &&
        guard.test(source.getText(parent.test))) return true;
    if (parent.type === 'BlockStatement') {
      for (const statement of parent.body) {
        if (statement === current) break;
        if (statement.type !== 'IfStatement' || statement.alternate || !guard.test(source.getText(statement.test))) continue;
        const body = statement.consequent.type === 'BlockStatement' ? statement.consequent.body : [statement.consequent];
        if (body.some(item => typeIs(item, 'ReturnStatement', 'ThrowStatement'))) return true;
      }
    }
    if (parent.type === 'CallExpression' && parent.arguments.includes(current) &&
        parent.arguments.some(arg => arg.type === 'ObjectExpression' && arg.properties.some(prop =>
          prop.type === 'Property' && prop.key.name === 'skip' && guard.test(source.getText(prop.value))))) return true;
  }
  return false;
}

const rule = {
  meta: { schema: [], messages: { unguarded: 'Unguarded {{kind}}.' } },
  create(context) {
    const source = context.sourceCode;
    function report(node, kind) {
      if (!kind || hasGuard(node, source)) return;
      const line = node.loc.start.line - 1;
      if (fixture.test(source.lines[line]) || fixture.test(source.lines[line - 1] || '')) return;
      context.report({ node, messageId: 'unguarded', data: { kind } });
    }
    function literal(node, text) {
      if (typeof text !== 'string') return;
      const value = text.replace(/^[a-z][a-z\d+.-]*:\/\//i, '//');
      report(node, literalRules.find(([, pattern]) => pattern.test(value))?.[0]);
    }
    return {
      Literal(node) { literal(node, node.value); },
      TemplateElement(node) { literal(node, node.value.cooked); },
      CallExpression(node) {
        if (['listen', 'bind'].includes(node.callee.property?.name) && fixedNumber(node.arguments[0])) {
          report(node, 'fixed port passed to listen or bind');
        }
      },
      Property(node) {
        if (/^(?:PORT|port)$/.test(node.key.name || node.key.value) && fixedNumber(node.value)) report(node, 'fixed port property');
      },
      ArrayExpression(node) {
        if (node.elements.some((element, index) =>
          ['--port', '-p'].includes(element?.value) && fixedNumber(node.elements[index + 1]))) {
          report(node, 'fixed port argument');
        }
      },
    };
  },
};

const lint = new Linter();
let findings = 0;
for (const file of filesBelow(path.join(root, 'tests'))) {
  const name = path.relative(root, file).split(path.sep).join('/');
  const messages = lint.verify(fs.readFileSync(file, 'utf8'), {
    languageOptions: { sourceType: name.endsWith('.mjs') ? 'module' : 'commonjs', parserOptions: { ecmaFeatures: { jsx: true } } },
    plugins: { finagent: { rules: { portable: rule } } },
    rules: { 'finagent/portable': 'error' },
  }, { filename: name });
  for (const message of messages) {
    findings += 1;
    console.error(name + ':' + message.line + ': ' + message.message);
  }
}
if (findings) process.exitCode = 1;
else console.log('Test portability check passed.');
