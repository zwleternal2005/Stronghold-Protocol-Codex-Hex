import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {readFile, stat, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const argv = process.argv.slice(2);
let descriptor;
const contentIndex = argv.indexOf('--content');
if (contentIndex !== -1) {
  [, descriptor] = argv.splice(contentIndex, 2);
  if (!descriptor || descriptor.startsWith('--')) throw new Error('--content 需要签名描述文件');
}
const [apkArg, tag, outArg, notesFile] = argv;
if (!apkArg || !/^android-v[0-9A-Za-z.-]+$/.test(tag ?? '') || !outArg || argv.length > 4) {
  throw new Error('用法：node android-update-feed.mjs APK android-v版本 android-update.json [更新说明.txt] [--content CONTENT.json]');
}
const repository = 'https://github.com/zwleternal2005/Stronghold-Protocol-Codex-Hex/releases/download';
const content = descriptor ? JSON.parse((await readFile(descriptor, 'utf8')).replace(/^\uFEFF/, '')) : undefined;
if (descriptor) {
  const sha = /^[0-9a-f]{64}$/;
  const positive = n => Number.isSafeInteger(n) && n > 0;
  if (!content || content.schema !== 1 || !positive(content.sequence) || !positive(content.minApkCode)
      || typeof content.version !== 'string' || !/^[0-9A-Za-z.-]{1,64}$/.test(content.version)
      || ![content.baseSha256, content.targetSha256, content.sha256].every(v => typeof v === 'string' && sha.test(v))
      || typeof content.url !== 'string' || !content.url.startsWith(repository + '/')
      || !/^android-v[0-9A-Za-z.-]+\/[0-9A-Za-z][0-9A-Za-z._-]*\.zip$/.test(content.url.slice(repository.length + 1))
      || !positive(content.size) || content.size > 2_000_000_000
      || typeof content.signature !== 'string' || !/^[A-Za-z0-9+/]{256,2048}={0,2}$/.test(content.signature)) {
    throw new Error('安卓增量描述文件格式不正确');
  }
}
const apk = resolve(apkArg);
const asset = basename(apk);
if (!/^[0-9A-Za-z.-]+\.apk$/.test(asset)) throw new Error('APK 文件名须为 ASCII');
const {size} = await stat(apk);
if (size <= 0 || size > 2_000_000_000) throw new Error('APK 大小超出更新服务限制');
const workspace = fileURLToPath(new URL('../../', import.meta.url));
const tools = process.env.SP_ANDROID_TOOLS ?? join(workspace, '.tmp-upstream', 'android-toolchain');
const aapt = join(tools, 'build-tools', 'android-15', 'aapt2.exe');
const child = spawn(aapt, ['dump', 'badging', apk], {stdio:['ignore','pipe','inherit'], windowsHide:true});
const outcome = new Promise((done, fail) => {
  child.once('error', fail);
  child.once('close', code => code === 0 ? done() : fail(new Error(`aapt2 exited ${code}`)));
});
let badge = '';
child.stdout.setEncoding('utf8');
child.stdout.on('data', text => { badge += text; });
await outcome;
const entry = badge.match(/^package: name='org\.stronghold\.hex\.android' versionCode='([1-9]\d*)' versionName='([0-9A-Za-z.-]+)'/m);
if (!entry) throw new Error('无法从 APK 读取应用包名或版本');
const [, code, versionName] = entry;
if (tag !== `android-v${versionName}` || !Number.isSafeInteger(Number(code))) throw new Error('发布标签必须匹配 APK 版本');
const notes = notesFile ? (await readFile(notesFile, 'utf8')).trim() : '';
const helper = process.env.DSH_SCRIPT_PROGRESS_HELPER ?? join(homedir(),'.dsh','script-progress','progress.mjs');
const {Progress} = await import(pathToFileURL(resolve(helper)).href);
const progress = new Progress({total:size, label:'校验 Android 安装包', unit:'B'});
const hash = createHash('sha256');
let bytes = 0;
for await (const block of createReadStream(apk, {highWaterMark:1024*1024})) {
  hash.update(block);
  bytes += block.length;
  progress.update(bytes);
}
progress.close();
if (bytes !== size) throw new Error('校验期间 APK 大小发生变化');
const sha256 = hash.digest('hex');
const apkUrl = `${repository}/${tag}/${asset}`;
const payload = JSON.stringify({versionCode:Number(code), versionName, apkUrl, sha256, size, notes, content}, null, 2) + '\n';
if (Buffer.byteLength(payload) > 64 * 1024) throw new Error('更新清单太大');
await writeFile(resolve(outArg), payload, {flag:'wx'});
console.log(`${versionName} · ${size} B · SHA-256 ${sha256}`);
