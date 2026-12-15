const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable, Writable } = require('node:stream');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');

const servicePath = require.resolve('../../server/services/speech/stt-service');
const realSpawn = childProcess.spawn;

async function modelFixture(t) {
  const modelDir = await fs.mkdtemp(path.join(os.tmpdir(), 'speech-utf8-'));
  t.after(() => fs.rm(modelDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 25 }));
  await Promise.all(['model.bin', 'config.json', 'tokenizer.json'].map(name =>
    fs.writeFile(path.join(modelDir, name), 'fixture')));
  return modelDir;
}

function wav() {
  const pcmBytes = 320;
  const buffer = Buffer.alloc(44 + pcmBytes);
  buffer.write('RIFF');
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(16000, 24);
  buffer.writeUInt32LE(32000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(pcmBytes, 40);
  return { buffer, originalname: 'fixture.wav', mimetype: 'audio/wav' };
}

function loadServiceWithSpawn(t, replacement) {
  t.mock.method(childProcess, 'spawn', replacement);
  delete require.cache[servicePath];
  t.after(() => { delete require.cache[servicePath]; });
  return require(servicePath).createSpeechService;
}

const probe = [
  'import os, runpy, sys, types',
  'assert os.environ.get("PYTHONUTF8") == "1"',
  'assert os.environ.get("PYTHONIOENCODING") == "utf-8"',
  'assert sys.flags.utf8_mode == 1',
  'sentence = sys.argv.pop()',
  'argv = sys.argv[1:]',
  'sys.stdout.reconfigure(encoding="cp1252")',
  'fake = types.ModuleType("faster_whisper")',
  'class Model:',
  '    def __init__(self, *args, **kwargs):',
  '        assert kwargs["local_files_only"]',
  '    def transcribe(self, *args, **kwargs):',
  '        return iter([types.SimpleNamespace(text=sentence)]), types.SimpleNamespace(duration=1, language="hi")',
  'fake.WhisperModel = Model',
  'sys.modules["faster_whisper"] = fake',
  'entry = runpy.run_path(argv[0])["main"]',
  'def fake_decode(*args):',
  '    assert sys.stdout.encoding.lower() == "utf-8"',
  '    return [0] * 16000',
  'entry.__globals__["decode_with_budget"] = fake_decode',
  'sys.argv = argv',
  'sys.exit(entry())',
].join('\n');

test('default speech worker forces UTF-8 for Devanagari, mixed text and an astral character', async t => {
  const modelDir = await modelFixture(t);
  const previousUtf8 = process.env.PYTHONUTF8;
  const previousEncoding = process.env.PYTHONIOENCODING;
  process.env.PYTHONUTF8 = '0';
  process.env.PYTHONIOENCODING = 'cp1252';
  t.after(() => {
    for (const [key, previous] of [['PYTHONUTF8', previousUtf8], ['PYTHONIOENCODING', previousEncoding]]) {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  });
  let text;
  const createSpeechService = loadServiceWithSpawn(t, (executable, args, options) =>
    realSpawn(executable, ['-c', probe, ...args, text], options));
  const speech = createSpeechService({ modelDir, timeoutMs: 10000 });
  for (const fixture of ['कृपया मसौदा जाँचें।', 'Review the मसौदा today.', 'Word outside the BMP 🧾']) {
    text = fixture;
    const result = await speech.transcribe({ file: wav(), language: 'hi' });
    assert.equal(result.text, fixture);
    assert.equal(result.draft_only, true);
  }
});

test('default speech transport decodes UTF-8 characters split across stdout chunks', async t => {
  const modelDir = await modelFixture(t);
  const expected = 'नोट 🧾';
  const data = Buffer.from(JSON.stringify({ ok: true, text: expected, language: 'hi' }), 'utf8');
  const createSpeechService = loadServiceWithSpawn(t, () => {
    const child = new EventEmitter();
    child.stdin = new Writable({ write(_buffer, _encoding, done) { done(); } });
    child.stdout = Readable.from([...data].map(byte => Buffer.from([byte])), { objectMode: false });
    child.stderr = Readable.from([]);
    child.stdout.once('end', () => child.emit('close', 0));
    return child;
  });
  const result = await createSpeechService({ modelDir }).transcribe({ file: wav(), language: 'hi' });
  assert.equal(result.text, expected);
});

