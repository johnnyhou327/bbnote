#!/usr/bin/env node
/**
 * 一条命令改版本号：`node scripts/version.mjs 1.4.0`
 *
 * 改两处，别处都由它们派生：
 *
 * 1. `package.json` 的 `version` —— 这是**单一来源**。构建时由 vite.config.ts
 *    的 `define` 注入成 `__APP_VERSION__`，设置页的「关于」和导出备份的
 *    `appVersion` 都读它。
 * 2. iOS 工程的 `MARKETING_VERSION`（Debug / Release 各一份，必须一致；只改一份
 *    的后果是 release 装机后设置页显示一个跟 ipa 不符的版本号）。
 *
 * 顺带把 `CURRENT_PROJECT_VERSION`（build number）盖成构建时刻 `YYYYMMDD.HHmmss`。
 * 为什么带秒：它必须每次上传都不同，App Store Connect 会拒收重复的 build number，
 * 而 `YYYYMMDD` 一天里连打两次包就撞上了。带秒之后同一天随便打。
 *
 * 为什么不用苹果的 `agvtool`：试过，它会**把 Info.plist 里
 * `$(MARKETING_VERSION)` / `$(CURRENT_PROJECT_VERSION)` 这两个占位符直接替换成
 * 字面量**（因为这个 Capacitor 工程没设 VERSIONING_SYSTEM，agvtool 走的是
 * 「改 Info.plist」那条老路），而 pbxproj 里的 MARKETING_VERSION 反倒没动。
 * 那等于把单一来源拆成两份写死的副本，以后改一处漏一处。所以只用定点正则：
 * 只碰 `MARKETING_VERSION = x;` 这种独立成行的赋值，不误伤说明文字。
 * 改完一律**回读确认**，改不成宁可报错退出，绝不静默交半成品。
 *
 * 下面的 `assertIndirection` 就是防它再被误用的：Info.plist 必须继续引用变量，
 * 谁手工跑了一次 agvtool，这条会当场炸出来。
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkgPath = join(root, 'package.json');
const pbxprojPath = join(root, 'ios/App/App.xcodeproj/project.pbxproj');
const infoPlistPath = join(root, 'ios/App/App/Info.plist');

const version = process.argv[2];
if (!version) {
  console.error('用法：node scripts/version.mjs <版本号>，例如 node scripts/version.mjs 1.4.0');
  process.exit(1);
}
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  // MARKETING_VERSION 允许两位或三位，但全仓库统一用三位，免得出现
  // 「package.json 写 1.4、iOS 写 1.4.0」这种读起来是两个版本的写法
  console.error(`版本号要写成三段式 x.y.z，收到的是「${version}」`);
  process.exit(1);
}

const now = new Date();
const pad = (n) => String(n).padStart(2, '0');
const buildNumber = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}.` +
  `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

// ── 1. package.json ────────────────────────────────────────────────────────
// 定点替换而不是 JSON.parse + 序列化：后者会把整个文件的键序和缩进重排一遍，
// 于是 diff 里全是没动过的行
const pkgText = readFileSync(pkgPath, 'utf8');
// 先判断「有没有找到」再替换。不能拿「替换结果和原文一样」当找不到的证据 ——
// 目标版本号和当前相同时结果本来就一样（重复跑同一个版本号是常见操作）
if (!/^(\s*"version":\s*)"[^"]*"/m.test(pkgText)) {
  console.error('package.json 里没找到 "version" 字段');
  process.exit(1);
}
writeFileSync(pkgPath, pkgText.replace(/^(\s*"version":\s*)"[^"]*"/m, `$1"${version}"`));
const pkgVersion = JSON.parse(readFileSync(pkgPath, 'utf8')).version;
if (pkgVersion !== version) {
  console.error(`package.json 回读是 ${pkgVersion}，不是 ${version}`);
  process.exit(1);
}
console.log(`package.json            version = ${pkgVersion}`);

// ── 2. iOS 工程 ────────────────────────────────────────────────────────────
// Marketing version 在 Debug 和 Release 里各一份，两处都得是同一个值：
// 只改一份的话，Debug 装机看到的版本号和 Release 包里的不是一回事
function marketingVersions(text) {
  return text.match(/^\s*MARKETING_VERSION = ([^;]+);/gm) ?? [];
}

const readPbx = () => readFileSync(pbxprojPath, 'utf8');
const pbxBefore = readPbx();
if (marketingVersions(pbxBefore).length !== 2) {
  console.error(
    `project.pbxproj 里找到 ${marketingVersions(pbxBefore).length} 处 MARKETING_VERSION，` +
      '预期是 Debug/Release 各一处。工程结构变了，请先看一遍再改这个脚本',
  );
  process.exit(1);
}
writeFileSync(
  pbxprojPath,
  pbxBefore
    .replace(/^(\s*MARKETING_VERSION = )[^;]+;/gm, `$1${version};`)
    .replace(/^(\s*CURRENT_PROJECT_VERSION = )[^;]+;/gm, `$1${buildNumber};`),
);

const pbx = readPbx();
const versions = marketingVersions(pbx);
if (versions.length !== 2 || !versions.every((line) => line.includes(`= ${version};`))) {
  console.error('MARKETING_VERSION 没改成目标值，工程文件可能被改坏了，请 git checkout 后重试');
  process.exit(1);
}
if (!pbx.includes(`CURRENT_PROJECT_VERSION = ${buildNumber};`)) {
  console.error(`CURRENT_PROJECT_VERSION 没改成 ${buildNumber}`);
  process.exit(1);
}
console.log(`project.pbxproj         MARKETING_VERSION = ${version}（Debug + Release 各一处）`);
console.log(`                        CURRENT_PROJECT_VERSION = ${buildNumber}`);

// ── 3. Info.plist 必须继续引用上面那两个变量 ───────────────────────────────
// 这里不是「顺手校验一下」：agvtool 就干过把这俩占位符改成字面量的事（见文件头），
// 一旦改了，pbxproj 里再改版本号就再也影响不到实际打出来的包，而版本号的单一来源
// 也就名存实亡了
const plist = readFileSync(infoPlistPath, 'utf8');
for (const key of ['$(MARKETING_VERSION)', '$(CURRENT_PROJECT_VERSION)']) {
  if (!plist.includes(`<string>${key}</string>`)) {
    console.error(
      `Info.plist 里的版本字段不再是 ${key}，而是被写成了字面量。` +
        '这多半是有人手工跑了 agvtool —— 请 git checkout ios/App/App/Info.plist 恢复引用',
    );
    process.exit(1);
  }
}
console.log('Info.plist              仍然引用 $(MARKETING_VERSION) / $(CURRENT_PROJECT_VERSION)');
