import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {copyFile,cp,mkdir,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {homedir} from 'node:os';
import {pathToFileURL} from 'node:url';

const project=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const workspace=dirname(project);
const tools=resolve(process.env.SP_ANDROID_TOOLS ?? join(workspace,'.tmp-upstream','android-toolchain'));
const build=resolve(process.env.SP_ANDROID_BUILD ?? join(workspace,'.tmp-upstream','android-build'));
const sourceTree=join(project,'app','src','main');
const packageName='org.stronghold.hex.android';
const probe=process.argv.includes('--probe');
const debugUpdateBase=process.argv.includes('--debug-update-base');
const debug=probe || debugUpdateBase || process.argv.includes('--debug');
if (probe && debugUpdateBase) throw new Error('Update verification needs the full offline game');
const platform=join(tools,'platform','android-35','android.jar');
const buildTools=join(tools,'build-tools','android-15');
const jdk=join(tools,'jdk',(await readdir(join(tools,'jdk'))).find(name=>name.startsWith('jdk-17')));
const llvm=join(tools,'ndk','android-ndk-r28c','toolchains','llvm','prebuilt','windows-x86_64');
const mobile=join(tools,'node-mobile');
const python=process.env.SP_ANDROID_PYTHON ?? join(homedir(),'.dsh','dsh-runtimes','dsh-plugin-desktop-primary-runtime','dependencies','python','python.exe');
const {Progress}=await import(pathToFileURL(join(homedir(),'.dsh','script-progress','progress.mjs')));
const tmp=join(build,probe?'apk-probe':debug?'apk-debug':'apk');
const source=join(tmp,'src');
const libs=join(tmp,'lib','arm64-v8a');
const classes=join(tmp,'classes');
const generated=join(tmp,'generated');
const java=join(jdk,'bin','java.exe');
const aapt2=join(buildTools,'aapt2.exe');
const platformTools=join(buildTools,'lib');
const progress=new Progress({total:12,label:'构建安卓 APK',unit:'步'});
let steps=0;
const complete=(name)=>progress.update(++steps,name);
function exec(file,args) {
  return new Promise((ok,fail)=>{
    const child=spawn(file,args,{stdio:'inherit',windowsHide:true});
    child.once('error',fail);
    child.once('exit',code=>code===0?ok():fail(Error(`${file} exited ${code}`)));
  });
}
async function sha256(file) {
  const hash=createHash('sha256');
  for await (const block of createReadStream(file)) hash.update(block);
  return hash.digest('hex');
}
for(const path of [libs,classes,generated]) await mkdir(path,{recursive:true});
await cp(sourceTree,source,{recursive:true});
const manifestPath = join(source,'AndroidManifest.xml');
const manifestText = await readFile(manifestPath,'utf8');
const configuredVersion = manifestText.match(/android:versionName="([0-9A-Za-z.-]+)"/)?.[1];
const configuredCode = Number(manifestText.match(/android:versionCode="(\d+)"/)?.[1]);
if (!configuredVersion || !Number.isSafeInteger(configuredCode) || configuredCode < 2) {
  throw new Error('Missing or invalid Android version in manifest');
}
const versionName = debugUpdateBase ? `${configuredVersion}-test-base` : configuredVersion;
const out = process.env.SP_ANDROID_APK ?? join(build, probe ? 'stronghold-node-probe.apk'
  : `stronghold-regulation-android-v${versionName}${debug && !debugUpdateBase ? '-debug' : ''}.apk`);
await mkdir(dirname(out), {recursive:true});
if (debugUpdateBase) {
  const fixtureManifest = manifestText.replace(`android:versionCode="${configuredCode}"`, `android:versionCode="${configuredCode - 1}"`)
    .replace(`android:versionName="${configuredVersion}"`, `android:versionName="${versionName}"`);
  await writeFile(manifestPath, fixtureManifest, 'utf8');
}
const payload=join(build,probe?'game-probe.zip':'game.zip');
if (probe) {
  const fixture=join(tmp,'android-start.mjs');
  await writeFile(fixture,`import { createServer } from 'node:http';\nimport { Worker } from 'node:worker_threads';\nif (process.argv[2] === 'worker') { import('node:worker_threads').then(({parentPort}) => parentPort.postMessage(process.version)); } else {\n  const probeWorker=new Worker(new URL(import.meta.url), {argv:['worker']});\n  probeWorker.once('message', value => {\n    const server=createServer((req,res)=>res.end('node '+value+' · local worker OK'));\n    server.listen(Number(process.env.PORT),'127.0.0.1',()=>console.log('@@ANDROID_READY http://127.0.0.1:'+server.address().port));\n  });\n}\n`);
  await exec(python,['-m','zipfile','-c',payload,fixture]);
}
const payloadSha256=await sha256(payload);
const id=payloadSha256.slice(0,20);
complete('校验离线素材');
const buildInfo=join(generated,'BuildInfo.java');
await writeFile(buildInfo,`package ${packageName};\nfinal class BuildInfo {\n    static final String PAYLOAD_ID = "${id}";\n    static final String PAYLOAD_SHA256 = "${payloadSha256}";\n    static final boolean DEBUG_WEBVIEW = ${debug};\n    static final String VERSION_NAME = "${versionName}";\n}\n`);
await Promise.all([
  exec(aapt2,['compile','--dir',join(source,'res'),'-o',join(tmp,'res.zip')]),
  exec(join(llvm,'bin','clang++.exe'),['--target=aarch64-linux-android24','-std=c++20','-O2','-shared','-fPIC','-Wl,-z,defs','-Wl,-z,max-page-size=16384','-I'+join(mobile,'include','node'),'-L'+join(mobile,'bin','arm64-v8a'),join(source,'cpp','gamehost.cpp'),'-lnode','-llog','-o',join(libs,'libgamehost.so')])
]);
complete('编译原生桥和安卓资源');
await copyFile(join(mobile,'bin','arm64-v8a','libnode.so'),join(libs,'libnode.so'));
await copyFile(join(llvm,'sysroot','usr','lib','aarch64-linux-android','libc++_shared.so'),join(libs,'libc++_shared.so'));
complete('打包 ARM64 原生库');
const baseApk=join(tmp,'base.apk');
await exec(aapt2,['link','-I',platform,'--manifest',join(source,'AndroidManifest.xml'),'-A',join(source,'assets'),'--java',generated,'-o',baseApk,join(tmp,'res.zip')]);
complete('链接 Android 资源');
const javaDir=join(source,'java',...packageName.split('.'));
const javaFiles=(await readdir(javaDir)).filter(name=>name.endsWith('.java')).map(name=>join(javaDir,name));
await exec(join(jdk,'bin','javac.exe'),['-encoding','UTF-8','--release','8','-classpath',platform,'-d',classes,buildInfo, ...javaFiles,join(generated,...packageName.split('.'),'R.java')]);
complete('编译 Activity 和服务');
const cls=join(classes,...packageName.split('.'));
const inputs=(await readdir(cls)).filter(name=>name.endsWith('.class')).map(name=>join(cls,name));
await exec(java,['-cp',join(platformTools,'d8.jar'),'com.android.tools.r8.D8','--min-api','24','--lib',platform,'--output',tmp,...inputs]);
complete('生成 DEX');
const raw=join(tmp,'unpacked.apk');
await copyFile(baseApk,raw);
await exec(python,[join(project,'tools','append-apk.py'),raw,tmp,payload]);
complete('写入离线 APK 内容');
const aligned=join(tmp,'aligned.apk');
await exec(join(buildTools,'zipalign.exe'),['-f','-P','16','4',raw,aligned]);
await rm(raw);
complete('对齐原生库与 APK');
const keyDir=join(homedir(),'.android');
await mkdir(keyDir,{recursive:true});
const key=process.env.SP_ANDROID_KEYSTORE ?? join(keyDir,'stronghold-android-local.p12');
const keyAlias=process.env.SP_ANDROID_KEY_ALIAS ?? 'stronghold-local';
const password=process.env.SP_ANDROID_KEY_PASSWORD ?? 'android';
if (!(await stat(key).catch(()=>null))) {
  await exec(join(jdk,'bin','keytool.exe'),['-genkeypair','-storetype','PKCS12','-keystore',key,'-storepass',password,'-alias',keyAlias,'-keyalg','RSA','-keysize','3072','-validity','10000','-dname','CN=Stronghold Local Android Build']);
}
complete('检查本机 APK 签名密钥');
const signer=join(platformTools,'apksigner.jar');
await exec(java,['-jar',signer,'sign','--ks',key,'--ks-key-alias',keyAlias,'--ks-pass',`pass:${password}`,'--key-pass',`pass:${password}`,'--v4-signing-enabled','false','--out',out,aligned]);
await rm(aligned);
complete('签名 APK');
await exec(java,['-jar',signer,'verify','--verbose',out]);
await exec(join(buildTools,'zipalign.exe'),['-c','-P','16','4',out]);
complete('验证 APK 签名与对齐');
console.log(JSON.stringify({out,bytes:(await stat(out)).size,sha256:await sha256(out),payload:id,debug}));
complete('计算交付校验值');
progress.close();
