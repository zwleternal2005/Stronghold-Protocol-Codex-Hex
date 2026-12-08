import { spawn } from 'node:child_process';
import { copyFile, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const project = fileURLToPath(new URL('../', import.meta.url));
const defaultSource = path.resolve(project, '../../卫戍协议：规程 海克斯模组-v0.2.5');
const defaultOut = path.resolve(project, '../.tmp-upstream/android-build');
const fixedTime = new Date('2020-01-01T00:00:00Z');
const nodeImports = ['acorn', 'ses', 'ws'];
const versionDir = 'data/versions/act3autochess-v3_1_1';
const legalFiles = ['LICENSE', 'NOTICE.md', 'THIRD-PARTY-NOTICES.md'];
// Core server imports these modules even with the Studio routes disabled.
const supportFiles = [
  'public/studio/js/gameplayModel.js', 'public/studio/js/presentation.js',
  ...['anim-roles', 'atlas', 'cache', 'env-proxy', 'network', 'official-tables', 'skel', 'sources']
    .map((name) => `tools/assets/${name}.mjs`),
];
const overlayFiles = new Set(['public/css/android-fit.css', 'public/js/android-fit.js', 'public/js/android-render.js']);
const requiredFiles = [
  'server/index.js', 'server/release-without-llm', `${versionDir}/config.json`,
  'public/index.html', 'public/manifest.json', 'public/sw.js', 'public/js/main.js',
  'public/vendor/preact.module.js', 'public/vendor/hooks.module.js', 'public/vendor/htm.module.js',
  'public/vendor/pixi.min.js', 'public/vendor/pixi-spine.js', 'public/vendor/three.module.js',
  'public/vendor/three.core.js', 'public/vendor/acorn.mjs', 'public/vendor/ses.umd.js',
  'public/fonts/fonts.css', 'packs/index.json', 'launcher/announcements.json', 'launcher/content.json',
];
const privateName = /^(?:\.|__pycache__$|secrets?(?:[._-]|$)|credentials?(?:[._-]|$)|private(?:[._-]|$)|profile(?:[._-]|$)|local-doctor(?:[._-]|$)|logs?$|sessions?$|records?$)|(?:~|\.(?:log|tmp|bak|old|orig|pem|key|pfx|p12|sqlite3?|db))$/i;
const nativeFile = /\.(?:a|dll|dylib|exe|lib|node|so(?:\.\d+)*|wasm)$/i;
const safePackage = /^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/;
const sortByName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const mib = (bytes) => (bytes / (1024 * 1024)).toFixed(1);

function isInside(parent, candidate) {
  const rel = path.relative(parent, candidate);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`));
}

// Major inputs and their ancestors must be real entries within the chosen source tree.
async function checked(base, relative, kind) {
  let current = base;
  const segments = relative.split('/');
  for (const [i, segment] of segments.entries()) {
    current = path.join(current, segment);
    const info = await lstat(current);
    const expected = i === segments.length - 1 ? kind : 'directory';
    if (info.isSymbolicLink() || (expected === 'directory' ? !info.isDirectory() : !info.isFile())) {
      throw new Error(`Expected a real ${expected}: ${current}`);
    }
  }
  return current;
}

async function lstatIfExists(file) {
  try { return await lstat(file); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function resolveFuturePath(file) {
  if (await lstatIfExists(file)) return realpath(file);
  return path.join(await resolveFuturePath(path.dirname(file)), path.basename(file));
}

async function readJson(file) {
  return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
}

async function enabledRun(source) {
  const stateFile = await checked(source, 'Hexmods/state.json', 'file');
  const state = await readJson(stateFile);
  const active = state.active?.on;
  if (!/^runs\/[a-z0-9-]+$/.test(active?.dir) || !/^revisions\/[a-z0-9-]+$/.test(active?.revision)
      || active.revision !== state.revision) {
    throw new Error(`Invalid Hexmods active.on or revision: ${stateFile}`);
  }
  await checked(source, `Hexmods/${active.revision}/revision.json`, 'file');
  const run = await checked(source, `Hexmods/${active.dir}`, 'directory');
  const build = await readJson(await checked(run, 'hexmods-build.json', 'file'));
  if (build.mode !== 'on' || build.revision !== active.revision || !Number.isSafeInteger(build.files) || build.files < 1) {
    throw new Error(`Build metadata does not validate the active-on runtime: ${run}`);
  }
  return { run, active };
}

function zipAbspath(root, relative) {
  return path.join(root, ...relative.split('/'));
}

// Windows tar reads relative filenames from stdin using the active code page.
// Require round-trip-safe entry names before calling it, independent of the source folder's name.
function validateZipPath(relative) {
  for (const name of relative.split('/')) {
    if (!/^[\x20-\x7e]+$/.test(name) || /[<>:"\\|?*]|[ .]$/.test(name)
        || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) || name === '-') {
      throw new Error(`Non-portable ZIP path: ${relative}`);
    }
  }
}

function addEntry(entries, relative, entry, replace = false) {
  validateZipPath(relative);
  const key = relative.toLowerCase();
  const existing = entries.get(key);
  if (existing && (!replace || existing.name !== relative)) throw new Error(`Duplicate ZIP path: ${relative}`);
  entries.set(key, { ...entry, name: relative });
}

async function addFile(entries, base, relative, dest = relative) {
  const file = await checked(base, relative, 'file');
  addEntry(entries, dest, { file, bytes: (await lstat(file)).size });
}

async function addTree(entries, base, relative, skip, skipMode = 'runtime') {
  const tree = await checked(base, relative, 'directory');
  const before = entries.size;
  async function visit(dir, prefix) {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort(sortByName)) {
      const rel = `${prefix}/${entry.name}`;
      if (privateName.test(entry.name) || rel === skip) continue;
      const file = path.join(dir, entry.name);
      const info = await lstat(file);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) await visit(file, rel);
      else if (info.isFile()) {
        if (skipMode === 'npm' && nativeFile.test(entry.name)) throw new Error(`Native file in JS runtime dependency: ${rel}`);
        addEntry(entries, rel, { file, bytes: info.size });
      }
    }
  }
  await visit(tree, relative);
  if (entries.size === before) throw new Error(`No real runtime files found in ${tree}`);
}

async function addDependencies(entries, source, run, release) {
  const lockFile = 'package-lock.json';
  const lockText = await readFile(await checked(run, lockFile, 'file'), 'utf8');
  if (lockText !== await readFile(await checked(source, lockFile, 'file'), 'utf8')) {
    throw new Error('Installed source and active-on runtime have different npm locks');
  }
  const lock = JSON.parse(lockText);
  const versions = {};
  const visited = new Set();
  const queue = [...nodeImports];
  for (const name of nodeImports) {
    if (!release.dependencies?.[name]) throw new Error(`Missing known Node runtime dependency in package.json: ${name}`);
  }
  while (queue.length) {
    const name = queue.shift();
    if (visited.has(name)) continue;
    visited.add(name);
    if (!safePackage.test(name)) throw new Error(`Unsafe npm package name: ${name}`);
    const relative = `node_modules/${name}`;
    const manifest = await readJson(await checked(source, `${relative}/package.json`, 'file'));
    const locked = lock.packages?.[relative];
    if (!locked || locked.link || manifest.name !== name || manifest.version !== locked.version || locked.hasInstallScript) {
      throw new Error(`Expected an installed pure-JS dependency matching the active lock: ${name}`);
    }
    if (nodeImports.includes(name)) versions[name] = manifest.version;
    await addTree(entries, source, relative, undefined, 'npm');
    if (!entries.has(`${relative}/license`.toLowerCase())) throw new Error(`Missing dependency license: ${name}`);
    queue.push(...Object.keys(manifest.dependencies ?? {}));
  }
  return versions;
}

async function applyOverlay(entries) {
  const game = path.join(project, 'game');
  const overlay = path.join(game, 'overlay');
  if (!await lstatIfExists(overlay)) return new Set();
  await checked(game, 'overlay', 'directory');
  const applied = new Set();
  async function visit(dir, prefix = '') {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort(sortByName)) {
      const relative = prefix + entry.name;
      const file = path.join(dir, entry.name);
      const info = await lstat(file);
      if (info.isSymbolicLink()) throw new Error(`Overlay links are forbidden: ${relative}`);
      if (info.isDirectory() && [...overlayFiles].some((allowed) => allowed.startsWith(`${relative}/`))) {
        await visit(file, `${relative}/`);
      } else if (info.isFile() && overlayFiles.has(relative)) {
        addEntry(entries, relative, { file, bytes: info.size }, true);
        applied.add(relative);
      } else {
        throw new Error(`Unexpected file or directory in Android overlay: ${relative}`);
      }
    }
  }
  await visit(overlay);
  return applied;
}

function replaceOnce(text, from, to, file) {
  const first = text.indexOf(from);
  if (first < 0 || text.indexOf(from, first + from.length) >= 0) throw new Error(`Expected one Android patch anchor in ${file}: ${from}`);
  return text.slice(0, first) + to + text.slice(first + from.length);
}

async function patchText(entries, name, patch) {
  const original = entries.get(name.toLowerCase());
  const contents = await readFile(original.file, 'utf8');
  const crlf = contents.includes('\r\n');
  const changed = patch(contents.replaceAll('\r\n', '\n'));
  const data = Buffer.from(crlf ? changed.replaceAll('\n', '\r\n') : changed, 'utf8');
  addEntry(entries, name, { data, bytes: data.length }, true);
}

async function enumeratePayload(source, run, withOverlay) {
  const entries = new Map();
  for (const directory of ['server', 'shared', 'data', versionDir, 'schemas', 'public/css', 'public/i18n', 'public/icons', 'public/js', 'public/vendor']) {
    await addTree(entries, run, directory, directory === 'data' ? 'data/versions' : undefined);
  }
  for (const file of ['packs/index.json', 'public/index.html', 'public/manifest.json', 'public/sw.js', ...supportFiles, ...legalFiles]) {
    await addFile(entries, run, file);
  }
  for (const directory of ['public/assets', 'public/fonts']) await addTree(entries, source, directory);
  for (const file of ['launcher/announcements.json', 'launcher/content.json']) await addFile(entries, source, file);
  await addFile(entries, project, 'game/android-start.mjs', 'android-start.mjs');
  for (const file of requiredFiles) {
    if (!entries.has(file.toLowerCase())) throw new Error(`Missing required payload file: ${file}`);
  }
  const release = await readJson(await checked(run, 'package.json', 'file'));
  const dependencies = await addDependencies(entries, source, run, release);
  const data = Buffer.from(`${JSON.stringify({
    name: `${release.name}-android`, version: release.version, private: true, type: 'module',
    license: release.license, engines: release.engines, scripts: { start: 'node android-start.mjs' }, dependencies,
  }, null, 2)}\n`);
  addEntry(entries, 'package.json', { data, bytes: data.length });

  const applied = withOverlay ? await applyOverlay(entries) : new Set();
  if (withOverlay) {
    const index = 'public/index.html';
    const css = 'public/css/android-fit.css';
    for (const overlay of overlayFiles) {
      if (!applied.has(overlay)) throw new Error(`Missing required Android overlay: ${overlay}`);
    }
    await patchText(entries, index, (text) => {
      const html = replaceOnce(text, '<html lang="zh-CN">', '<html lang="zh-CN" data-android-offline>', index);
      const viewport = replaceOnce(html, 'viewport-fit=cover"', 'viewport-fit=cover, interactive-widget=resizes-content"', index);
      const fonts = viewport.replace(/  <!-- Web fonts:[^\n]*\n[\s\S]*?  <script src="\/js\/webFonts\.js" defer><\/script>\n/, '');
      const after = '  <link rel="stylesheet" href="/css/ui-theme.css" />';
      return replaceOnce(fonts, after, `${after}\n  <link rel="stylesheet" href="/css/android-fit.css" />\n  <script type="module" src="/js/android-fit.js"></script>`, index);
    });
    const render = 'public/js/render/app.js';
    await patchText(entries, render, (text) => {
      const pixi = "import { ensurePixi } from './app/pixi.js';";
      const settings = "const settings = { damageNumbers: true, officialDamageNumbers: false, ammoEnergyCount: false, quality: 'high', officialFx: 'auto', ...(opts.settings || {}) };";
      text = replaceOnce(text, pixi, `${pixi}\nimport { limitAndroidResolution, effectiveAndroidQuality } from '../android-render.js';`, render);
      text = replaceOnce(text, settings, `${settings}\n  settings.quality = effectiveAndroidQuality(settings.quality);`, render);
      for (const [fn, cap] of [['dpr', 'QUALITY_RES'], ['boardDpr', 'BOARD_RES']]) {
        const original = `Math.min(globalThis.devicePixelRatio || 1, ${cap}[settings.quality] || 2)`;
        text = replaceOnce(text, `const ${fn} = () => ${original};`, `const ${fn} = () => limitAndroidResolution(${original});`, render);
      }
      return replaceOnce(text, 'settings.quality = s.quality;', 'settings.quality = effectiveAndroidQuality(s.quality);', render);
    });
    const fx = 'public/js/render/vfx/tier.js';
    await patchText(entries, fx, (text) => {
      text = replaceOnce(text, 'export const OFFICIAL_FX', "import { androidRenderProfile } from '../../android-render.js';\n\nexport const OFFICIAL_FX", fx);
      return replaceOnce(text, "return touch ? 'lite' : 'full';", "return touch || androidRenderProfile().android ? 'lite' : 'full';", fx);
    });
    const notes = 'public/js/ui/releaseNotes.js';
    await patchText(entries, notes, (text) => {
      const external = 'target="_blank" rel="noopener noreferrer"';
      if (text.split(external).length !== 3) throw new Error(`Expected both release links in ${notes}`);
      return text.replaceAll(external, 'target="_self"');
    });
  }
  const serverIndex = 'server/index.js';
  await patchText(entries, serverIndex, (text) => replaceOnce(text,
    '  const modUpdate = createModUpdateChecker({ log });\n  modUpdate.check().catch(() => {});',
    '  const modUpdate = opts.modUpdate === false ? null : createModUpdateChecker({ log });\n  modUpdate?.check().catch(() => {});', serverIndex));
  return { entries: [...entries.values()].sort(sortByName), applied };
}

async function stagePayload(Progress, stage, entries) {
  const total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  const progress = new Progress({ total, label: 'stage-android-game', unit: 'B' });
  const created = new Map();
  let cursor = 0;
  let completed = 0;
  let bytes = 0;
  let failure;
  const stageNext = async () => {
    while (!failure && cursor < entries.length) {
      const entry = entries[cursor++];
      try {
        const target = zipAbspath(stage, entry.name);
        const dir = path.dirname(target);
        if (!created.has(dir)) created.set(dir, mkdir(dir, { recursive: true }));
        await created.get(dir);
        if (entry.data) await writeFile(target, entry.data);
        else await copyFile(entry.file, target);
        await utimes(target, fixedTime, fixedTime);
        completed++;
        bytes += entry.bytes;
        progress.update(bytes, `${completed}/${entries.length} files · ${mib(bytes)}/${mib(total)} MiB`);
      } catch (error) {
        failure ??= error;
      }
    }
  };
  await Promise.all(Array.from({ length: 12 }, stageNext));
  progress.close(`${completed}/${entries.length} files · ${mib(bytes)} MiB`, failure ? 'failed' : 'done');
  if (failure) throw failure;
}

async function zipPayload(Progress, stage, entries) {
  const total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  const sizes = new Map(entries.map(({ name, bytes }) => [name, bytes]));
  const progress = new Progress({ total, label: 'zip-android-game', unit: 'B' });
  const tar = process.platform === 'win32'
    ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
    : 'bsdtar';
  const child = spawn(tar, [
    '-cavf', '../game.zip', '--uid', '0', '--gid', '0', '--uname', 'root', '--gname', 'root',
    '--mtime', '2020-01-01 00:00:00 UTC', '--options', 'zip:compression-level=1,zip:hdrcharset=UTF-8',
    '--no-acls', '--no-xattrs', '--no-fflags', '--no-recursion', '-T', '-',
  ], { cwd: stage, env: { ...process.env, TZ: 'UTC' }, stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  let bytes = 0;
  let files = 0;
  const diagnostics = [];
  const lines = createInterface({ input: child.stderr, crlfDelay: Infinity });
  lines.on('line', (line) => {
    const file = line.startsWith('a ') ? line.slice(2) : '';
    if (sizes.has(file)) {
      bytes += sizes.get(file);
      files++;
      sizes.delete(file);
      progress.update(bytes, `${files}/${entries.length} files · ${mib(bytes)}/${mib(total)} MiB`);
    } else if (diagnostics.length < 12) diagnostics.push(line);
  });
  let inputError;
  child.stdin.on('error', (error) => { inputError = error; });
  const exit = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve(code ?? signal));
  });
  child.stdin.end(`${entries.map(({ name }) => name).join('\n')}\n`);
  try {
    const code = await exit;
    if (code !== 0 || inputError || sizes.size) {
      throw new Error(`tar did not archive every file (exit ${code}, ${files}/${entries.length}): ${diagnostics.join('\n')}`, { cause: inputError });
    }
    progress.close(`${files} files · ${mib(bytes)} MiB`);
  } catch (error) {
    progress.close(`${files}/${entries.length} files`, 'failed');
    throw error;
  }
}

// libarchive writes Windows file change time into each local ZIP header even
// after --mtime and utimes. Read only headers and normalize that extra field.
async function normalizeZipTimes(Progress, archive, entries) {
  const zip = await open(archive, 'r+');
  const progress = new Progress({ total: entries.length, label: 'normalize-android-zip', unit: 'file' });
  try {
    const { size } = await zip.stat();
    const footer = Buffer.alloc(22);
    await readExactly(zip, footer, size - footer.length);
    const count = footer.readUInt16LE(10);
    const directorySize = footer.readUInt32LE(12);
    const directoryOffset = footer.readUInt32LE(16);
    if (footer.readUInt32LE(0) !== 0x06054b50 || footer.readUInt32LE(4) !== 0
        || count !== entries.length || count === 0xffff || footer.readUInt16LE(8) !== count
        || footer.readUInt16LE(20) !== 0 || directoryOffset + directorySize !== size - footer.length) {
      throw new Error('Expected a single-disk ZIP32 archive with no comment');
    }
    const directory = Buffer.alloc(directorySize);
    await readExactly(zip, directory, directoryOffset);
    const local = Buffer.alloc(30);
    const timestamp = Buffer.alloc(4);
    timestamp.writeUInt32LE(fixedTime.getTime() / 1000);
    let central = 0;
    for (const [index, { name }] of entries.entries()) {
      if (directory.readUInt32LE(central) !== 0x02014b50) throw new Error('Invalid ZIP central directory signature');
      const nameSize = directory.readUInt16LE(central + 28);
      const offset = directory.readUInt32LE(central + 42);
      if (directory.toString('ascii', central + 46, central + 46 + nameSize) !== name || offset >= directoryOffset) {
        throw new Error(`Invalid ZIP entry directory record: ${name}`);
      }
      central += 46 + nameSize + directory.readUInt16LE(central + 30) + directory.readUInt16LE(central + 32);
      await readExactly(zip, local, offset);
      if (local.readUInt32LE(0) !== 0x04034b50 || local.readUInt16LE(26) !== nameSize) {
        throw new Error(`Invalid local ZIP header: ${name}`);
      }
      const extra = Buffer.alloc(local.readUInt16LE(28));
      const extraOffset = offset + local.length + nameSize;
      await readExactly(zip, extra, extraOffset);
      const changeTime = zipChangeTimeOffset(extra, name);
      const { bytesWritten } = await zip.write(timestamp, 0, timestamp.length, extraOffset + changeTime);
      if (bytesWritten !== timestamp.length) throw new Error(`Short ZIP timestamp write: ${name}`);
      progress.update(index + 1, `${index + 1}/${entries.length} files`);
    }
    if (central !== directory.length) throw new Error('ZIP central directory length mismatch');
    progress.close(`${entries.length} files`);
  } catch (error) {
    progress.close('', 'failed');
    throw error;
  } finally {
    await zip.close();
  }
}

async function readExactly(file, buffer, position) {
  const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
  if (bytesRead !== buffer.length) throw new Error(`Truncated ZIP metadata at byte ${position}`);
}

function zipChangeTimeOffset(extra, name) {
  for (let at = 0; at + 4 <= extra.length;) {
    const size = extra.readUInt16LE(at + 2);
    if (at + 4 + size > extra.length) break;
    if (extra.readUInt16LE(at) === 0x5455) {
      if (size === 13 && extra[at + 4] === 7) return at + 13;
      break;
    }
    at += 4 + size;
  }
  throw new Error(`Unexpected local ZIP timestamp field: ${name}`);
}

async function main() {
  const { values } = parseArgs({ options: {
    source: { type: 'string' }, 'out-dir': { type: 'string' },
    'no-overlay': { type: 'boolean' }, 'keep-stage': { type: 'boolean' },
    'check-inputs': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) {
    console.log('Usage: node tools/pack-game.mjs [--source DIR] [--out-dir DIR] [--no-overlay] [--keep-stage] [--check-inputs]');
    return;
  }
  const started = performance.now();
  const source = await realpath(path.resolve(values.source ?? defaultSource));
  const out = await resolveFuturePath(path.resolve(values['out-dir'] ?? defaultOut));
  if (isInside(source, out)) throw new Error('Output directory must be outside the Windows game source');
  const destination = path.join(out, 'game.zip');
  const existing = await lstatIfExists(destination);
  if (existing && !existing.isFile()) throw new Error(`Expected a regular ZIP output path: ${destination}`);
  const { run, active } = await enabledRun(source);
  console.log(`${values['check-inputs'] ? 'Checking' : 'Staging'} ${active.dir} (${active.revision})`);
  const { entries, applied } = await enumeratePayload(source, run, !values['no-overlay']);
  if (values['check-inputs']) {
    console.log(`Checked ${entries.length} files in ${((performance.now() - started) / 1000).toFixed(1)} s; no files written`);
    if (applied.size) console.log(`Overlay ${[...applied].join(', ')}`);
    return;
  }
  const helper = process.env.DSH_SCRIPT_PROGRESS_HELPER || path.join(homedir(), '.dsh', 'script-progress', 'progress.mjs');
  const { Progress } = await import(pathToFileURL(path.resolve(helper)).href);
  await mkdir(out, { recursive: true });
  const work = await mkdtemp(path.join(out, '.pack-game-'));
  const stage = path.join(work, 'runtime');
  try {
    await stagePayload(Progress, stage, entries);
    await zipPayload(Progress, stage, entries);
    const archive = path.join(work, 'game.zip');
    await normalizeZipTimes(Progress, archive, entries);
    await rename(archive, destination);
    const zipBytes = (await stat(destination)).size;
    const seconds = (performance.now() - started) / 1000;
    console.log(`ZIP ${destination} · ${entries.length} files · ${mib(zipBytes)} MiB · ${seconds.toFixed(1)} s · ${mib(zipBytes / seconds)} MiB/s`);
    if (applied.size) console.log(`Overlay ${[...applied].join(', ')}`);
    if (values['keep-stage']) console.log(`Stage ${stage}`);
  } finally {
    // Only this invocation's private work folder can be removed here.
    if (!values['keep-stage'] && path.dirname(work) === out && path.basename(work).startsWith('.pack-game-')) {
      await rm(work, { recursive: true });
    }
  }
}

main().catch((error) => {
  console.error('[pack-game]', error);
  process.exitCode = 1;
});
