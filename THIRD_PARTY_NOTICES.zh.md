# 第三方声明

本包采用 MIT 许可（见 [LICENSE](LICENSE)）。它在运行时**依赖并驱动**以下第三方软件，但这些软件**不随本包分发**。

## mirroir-mcp

- 项目：<https://github.com/jfarcand/mirroir-mcp>
- 许可：Apache License 2.0
- 作用：本插件通过 stdio JSON-RPC 拉起的原生引擎，提供屏幕捕获、OCR、基于辅助功能的输入以及设备相关行为；
  本插件不分发、不修改、也不改变它的许可。
- 插件里的技能正文与工具描述是为本插件编写的原创文字，不是上游手册的复制。

## DeepSeek Harness

- 作用：宿主应用。本插件的工具、技能、web 路由、附件与 `tools/pre-execute` 审批都按它的插件契约实现。
  DSH 由它自己的条款分发；用到的形状在 `src/dsh/contracts.ts` 内镜像，并按安装的版本校对过。

## 仅开发时依赖

`typescript`、`vitest`、`eslint`、`@eslint/js`、`typescript-eslint`、`prettier`、`@types/node` 是构建与测试用的
devDependencies，不进入发布包，各自遵循其许可（MIT / Apache-2.0 / BSD-2-Clause）。

## 图形资源

`icon.svg` 与 `docs/preview.svg` 为本项目绘制，按本包的 MIT 许可分发。
