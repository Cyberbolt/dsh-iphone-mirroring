# 第三方声明

本包采用 MIT 许可（见 [LICENSE](LICENSE)）。它在 `vendor/` 内**再分发**一个第三方二进制，并在运行时**驱动**它。

## mirroir-mcp（随包再分发）

- 项目：<https://github.com/jfarcand/mirroir-mcp>
- 许可：Apache License 2.0，全文随包放在 [vendor/LICENSE.mirroir-mcp](vendor/LICENSE.mirroir-mcp)
- 版本：0.53.0（release tag `v0.53.0`）
- 资产：`mirroir-mcp-darwin-arm64.tar.gz`，来自
  <https://github.com/jfarcand/mirroir-mcp/releases/download/v0.53.0/mirroir-mcp-darwin-arm64.tar.gz>
- 二进制：该 release 资产的**未修改**副本（`mirroir-mcp`，Apple Silicon），8,208,888 字节，
  SHA-256 `d57de1af8733ca71d62e8b3ffc33485924e23e73cc11f33182c41fc2f2ecb226`
- 压缩包：SHA-256 `24b05b858b8ae919dd38b6ee41e676a0cbc900c925a6d42d5f204f00d846fcf3`，与 release 的
  `SHA256SUMS` 公布的一致
- 作用：本插件通过 stdio JSON-RPC 拉起的原生引擎，提供屏幕捕获、OCR、基于辅助功能的输入以及设备相关行为。
- 为什么随包分发：让安装插件只有一步，而不是两步。`engine.pin.json` 钉住 release 与两个校验和，
  `scripts/vendor-engine.mjs` 在打包前校验，插件面板显示正在使用的那份的版本、摘要与来源 URL。
- Apache-2.0 §4 的义务与本包的对应做法：许可全文与二进制一起分发（该 release 没有发布 NOTICE 文件）、
  二进制未经修改因此无需声明改动、不使用上游商标为本包背书。
- 更新方式：这份副本随插件更新而被替换。`mirroir-mcp update` 在 `vendor/` 里跑不通——引擎按自身路径
  推断安装渠道——所以面板会提示去更新插件。
- 插件里的工具描述、技能正文与面板是为本插件编写的原创文字，不是上游手册的复制。

## DeepSeek Harness

- 作用：宿主应用。本插件的工具、技能、web 路由、附件与 `tools/pre-execute` 审批都按它的插件契约实现。
  DSH 由它自己的条款分发；用到的形状在 `src/dsh/contracts.ts` 内镜像，并按安装的版本校对过。

## 仅开发时依赖

`typescript`、`vitest`、`eslint`、`@eslint/js`、`typescript-eslint`、`prettier`、`@types/node` 是构建与测试用的
devDependencies，不进入发布包，各自遵循其许可（MIT / Apache-2.0 / BSD-2-Clause）。

## 图形资源

`icon.svg` 与 `docs/preview.svg` 为本项目绘制，按本包的 MIT 许可分发。
