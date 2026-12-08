# 卫戍协议：规程 · 海克斯模组安卓版

首次安装可从 [安卓版 0.2.5-android.1 发布页](https://github.com/zwleternal2005/Stronghold-Protocol-Codex-Hex/releases/tag/android-v0.2.5-android.1) 下载 APK，安装后打开「卫戍协议：规程」。已经安装支持应用内更新的版本，可以直接在启动器更新，无需卸载旧版。启动器同步 PC 端的四个页面，包括开始游玩、在线更新、环境与文件校验、运行日志，并保留公告、QQ 反馈和支持入口。

- **本地游玩**启动内置的第三期下半海克斯模组。首次启动会解包，之后可以离线游玩。
- **服务器联机游玩**连接 PC 版共用的云服，支持公开房列表、房间码、准备开局、分频道聊天及断线重连。需要联网，连不上云服时仍可从启动器进入本地游玩。

APK 内置规程引擎 0.4.2、海克斯模组 v0.2.5、第三期下半数据和素材。安装包约 1.23 GiB，首次安装和解包建议预留至少 4 GiB。支持 ARM64，最低安装 API 24。游戏使用系统 Android WebView。

游戏固定横屏，按可用宽高缩放棋盘、商店和触控区。小屏下房间列表和在线名单可以滚动，房间与对局聊天避开工具栏，软键盘打开时聊天发送和房间名保存仍可点到。

## 安卓应用更新

规程正式更新按同一游戏修订同步推送 Windows 与 Android。发布时核对两个公开渠道及旧版更新发现，安卓继续使用现有包名、签名和更新清单地址。

**v0.2.6 开发：旧版须覆盖安装一次支持增量的 APK。** 此后，兼容的游戏逻辑、数据和素材更新，在「在线更新」里点「下载游戏增量」，验证完成后下次进入游戏自动启用，无需打开系统安装页。增量相对已安装 APK 内的基础 `game.zip` 制作，不依赖旧增量，也不改档；下载失败或取消不会覆盖现用资源，本机服务首次启动未就绪则下次回退。首次用增量仍须解开内置资源；后续预留增量下载包、变更文件解压和暂存所需空间。涉及 Android 壳、签名、权限或原生组件时，仍走完整 APK。

启动器打开时会检查安卓更新；也可以在「在线更新」页手动重查。有新版本时，从该页点按「下载安装包」，校验完成后点按「安装更新」。该页显示版本对比、更新说明、下载进度、百分比和已下载大小。GitHub 直连失败时，检查和下载会依次尝试 `gh-proxy.com`、`gh.ddlc.top`、`gh.nxnow.top`。官方直接返回 404 时显示暂未发布安卓更新。下载可取消或重试。下载完成后应用校验安装包的大小、SHA-256、包名、版本号和签名，由用户在 Android 系统安装界面确认，不会静默安装。第一次可能需要在 Android 设置中允许该应用安装更新。使用同一签名覆盖安装会保留本机存档。`0.2.3-android.1` 需先手动覆盖安装支持应用内更新的版本。

安卓读取固定发布地址下的 [android-update.json](https://github.com/zwleternal2005/Stronghold-Protocol-Codex-Hex/releases/download/android-updates/android-update.json)。发布新版本时增加 [AndroidManifest.xml](app/src/main/AndroidManifest.xml) 内的 `versionCode` 和 `versionName`，用同一个签名密钥构建，然后以 `android-v<versionName>` 为标签上传 APK。验证公开 APK 后，将下面生成的 JSON 上传到标签 `android-updates` 的 Release 附件。两个 Release 都设为非 Latest，Windows 启动器继续读取原来的 Latest 更新源。

```powershell
node './安卓版工程/tools/android-update-feed.mjs' '<APK 路径>' 'android-v<APK版本>' '<输出目录>/android-update.json' '<更新说明.txt>'
```

首次发出支持增量的 APK 时，保留其内嵌 `assets/game.zip` 作为后续基线。纯内容更新时，从目标游戏源码用打包器构建新的 `game.zip`，**不要覆盖基线**。用 [增量制作器](tools/android-content-update.py) 生成累计增量和签名描述，使用与已发布 APK 签名相同的 RSA 密钥（私钥留在工作区之外；只上传 ZIP 和合并后的公开 JSON）。`--sequence` 用严格递增的正整数；`--min-apk-code` 用支持该格式和基线的 APK 版本号。

```powershell
python -B './安卓版工程/tools/android-content-update.py' `
  --base '<已发 APK 内嵌 game.zip>' --target '<目标 game.zip>' `
  --sequence '<递增序号>' --version '<游戏内容版本>' --min-apk-code '<APK versionCode>' `
  --url 'https://github.com/zwleternal2005/Stronghold-Protocol-Codex-Hex/releases/download/android-v<内容版本>/game-delta.zip' `
  --signing-key '<APK 签名 RSA 私钥 PEM>' --out-delta '<输出目录>/game-delta.zip' `
  --out-descriptor '<输出目录>/content.json'
node './安卓版工程/tools/android-update-feed.mjs' '<当前完整 APK>' 'android-v<APK版本>' `
  '<输出目录>/android-update.json' '<更新说明.txt>' --content '<输出目录>/content.json'
```

先上传并验证增量附件，再更新公开清单。清单仍保留完整 APK 字段供旧壳或不匹配的基线使用，本格式的一个清单只提供一个增量基线。APK 与内容需要一同升级时，仅在旧壳仍兼容时才给它投放增量，否则发完整 APK。对照真机验证：从基线覆盖安装、下载取消、增量校验并冷启动、保留已有存档、断网启动、启动失败回退。

更新公告中的「反馈群」可点按并由系统通过浏览器或 QQ 打开。外部邀请页面需要网络。

## 本机开发构建

在「卫戍协议」工作区运行以下命令。工具链路径由 `SP_ANDROID_TOOLS` 指定，构建目录由 `SP_ANDROID_BUILD` 指定。Windows 的 Android 工具链和构建目录需使用 ASCII 路径。可用 `subst` 为工作区创建盘符。`SP_ANDROID_APK` 可指定 APK 输出位置。

```powershell
node './安卓版工程/tools/pack-game.mjs'
node './安卓版工程/tools/build-apk.mjs'
```

工具链包含 JDK 17、Android API 35、Build Tools 35、NDK r28c 和 arm64-v8a 版 Node.js Mobile 24.5.0。构建脚本使用 Python 3 写入 APK 资产，签名密钥默认保存在当前用户的 `.android` 目录。`SP_ANDROID_KEYSTORE`、`SP_ANDROID_KEY_ALIAS` 和 `SP_ANDROID_KEY_PASSWORD` 可配置签名。覆盖安装时需使用同一签名。`--debug` 仅用于启用 WebView 远程调试，默认构建关闭该能力。

## 冒烟验证

v0.2.4 的 [启动器测试](test/smoke-v024-launcher.mjs)覆盖五种浏览器视口，使用真实触控检查两个启动按钮、四个页面、更新状态和弹窗。[游戏布局测试](test/v024-android-overlay-layout.mjs)覆盖 568×320、640×360 和 844×390，并模拟软键盘打开后的可视区域。[PC 与安卓联机测试](test/smoke-v024-multiplayer.mjs)使用真实 PC 服务和打包后的安卓中继，检查准入权限、各频道聊天、开局、状态同步及断线恢复。尺寸均为 CSS 像素。

`0.2.4-android.1` 已在 Y700（Android 16）无线覆盖安装。正式包实点验证本地与云服入口、登录、联合模拟、公开房间列表及关闭返回。调试构建验证真实软键盘打开后可视高度由 640 缩至 383 CSS 像素。本轮保持 Wi-Fi 连接。v0.2.3 曾在同一平板完成断网冷启动、系统覆盖安装和独立模拟触控购买。`0.2.3-android.4` 已验证镜像切换、取消下载、APK 校验及本地游戏入口。

`0.2.4-android.2` 已通过公开更新清单和完整 APK 下载的 SHA-256 核验；与 `0.2.4-android.1` 签名一致。新版启动器在 5 种浏览器视口通过 25 项测试。Y700 应用内下载、系统覆盖安装和新版本启动仍待设备重新连接后验收。

`0.2.5-android.1` 已通过公开 APK 完整下载及 SHA-256 校验，与 `0.2.4-android.2` 同签名。宿主机通过本地启动、独立对局、生产握手及隔离联机共 15 项，公开清单对旧版版本号可发现更新。真机覆盖安装和 WebView 启动待设备连接后验证。

v0.2.6 的安卓开发验收包括 [增量制作测试](test/android-content-update.test.py)、[增量启用和回退宿主机测试](test/android-content-runtime.test.py)、[渲染和视口单测](test/v026-mobile-render.test.mjs)及 [浏览器实际入局触控测试](test/v026-android-fit.mjs)。低内存设备自动使用轻量渲染，棋盘和界面仍按原比例缩放；普通安卓限制高 DPI 的画布分辨率，Windows 渲染不变。浏览器模拟和宿主机 Java 测试不能替代 Android WebView、实机帧率和安装升级验证。

调试构建启动后可用 ADB 转发 WebView CDP，再运行 [WebView 冒烟测试](tools/smoke-webview.mjs)检查点按命中、首轮备战和手机横屏尺寸。加上 `--buy` 会执行一次真实购买。发布构建可把 [断网验收脚本](tools/smoke-offline-device.sh)复制到平板的 `/data/local/tmp/`，在设备上后台运行。脚本会临时开启飞行模式并关闭 Wi-Fi，检查本机启动后恢复原设置。
