# bbnote

[![CI](https://github.com/johnnyhou327/bbnote/actions/workflows/ci.yml/badge.svg)](https://github.com/johnnyhou327/bbnote/actions/workflows/ci.yml)

bbnote(Body Build Note)，一个极简的、给自己写的训练记录 App。iOS 原生壳 + Web 界面（React + Capacitor），中文界面，
数据全部存在本机的 IndexedDB 里 —— 没有账号、没有后端、没有云同步。

## 截图

以下为演示数据。

| 训练 | 训练记录 | 历史 |
| --- | --- | --- |
| ![](docs/screenshots/workout.png) | ![](docs/screenshots/session.png) | ![](docs/screenshots/history.png) |

| 进步 | 身体 | 目标 |
| --- | --- | --- |
| ![](docs/screenshots/progress.png) | ![](docs/screenshots/body.png) | ![](docs/screenshots/goals.png) |

## 功能

- **动作库**：内置常见动作，按肌群 / 器械分类；自定义动作与动作说明。
- **训练记录**：组数、重量、次数、RIR、热身组；组间休息计时、长按拖动排序；
  自动复制上一组重量，方便连续记。
- **历史**：月历标出训练日，点开看当天每次训练的时间、组数、容量、时长和训练部位。
- **统计**：周容量趋势、肌群负载、PR 与 1RM 估算；容量按 Hevy 口径计算，
  引体向上、反手引体、双杠臂屈伸、倒立撑按训练当时的体重计入，其余自重动作不计。
- **目标**：周期目标、达成锁存、到期回顾；成就档案。
- **身体数据**：体重、体脂、围度、自定义指标；人体热力图；可选皮褶体脂估算。
- **AI 教练**：自带 API Key（兼容 OpenAI / Anthropic 协议的接口），能查数据、也能
  提写操作；每次写入都要先确认才落库。
- 主题、头像、备份导出 / 导入。

## 技术栈

React 19 + TypeScript（strict）· Vite 8 · Capacitor 8（iOS）· Dexie 4 / IndexedDB ·
`useLiveQuery` · 无 UI 框架、自研导航与组件。

## 本地开发

要求 Node 22+（Vite 8）和 npm。

```sh
npm install
npm run dev        # 浏览器里跑，数据在浏览器的 IndexedDB
npm test           # 数据层测试 + jsdom 渲染测试
```

测试分两套，都是把 `scripts/` 下的 TS 用 Vite 编译成 Node 脚本再跑，不需要浏览器：

```sh
npm run test:data  # scripts/smoke.ts：数据库、计算、AI 工具的写入计划
npm run test:ui    # scripts/render.tsx：jsdom 里渲染真实页面并断言 DOM
```

改完记得跑一遍 `npx tsc --noEmit` 和两套测试。

## 构建 iOS

要求 macOS、Xcode 26 与 iOS 26 SDK。

```sh
npm run sync:ios   # 构建 Web 资源并同步到 ios/ 工程
open ios/App/App.xcodeproj
```

在 Xcode 里选自己的开发团队和真机运行。仓库里的工程文件带着作者自己的
`DEVELOPMENT_TEAM`（`SSCQ2LB5KQ`），你需要改成自己的；bundle id 是
`com.jhou.bbnote`，本地跑可以改成你自己的，但一旦装机就不要再改 —— 换了 id 在
系统眼里就是另一个 App，原来的数据不会跟过去。

## 数据与隐私

- 训练、身体数据、目标都存在本机 IndexedDB，卸载 App 即清空。
- 备份导出为 JSON；设置（AI 接口配置、生日、主题等）不在备份里。
- AI 功能使用你填写的 API Key，Key 只保存在本机，只在发消息时发给你选择的服务商。
  除该服务商外没有第三方服务器，项目本身也不收集任何数据。
- 训练和身体数据仅供参考，不构成医疗建议。

## 目录

```
src/db/         Dexie 表结构、仓储层、种子数据
src/lib/        容量 / 1RM / 趋势等计算，AI 工具与上下文，日期与格式化
src/screens/    各页面
src/components/ 通用组件与图表
scripts/        两套测试（数据层 smoke.ts / jsdom 渲染 render.tsx）
ios/            Capacitor iOS 工程
```

## 许可证

[Apache License 2.0](LICENSE) © 2026 jhou
