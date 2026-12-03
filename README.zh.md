<p align="center"><img src="https://raw.githubusercontent.com/Cyberbolt/dsh-iphone-mirroring/main/icon.svg" width="96" height="96" alt="dsh-iphone-mirroring 图标：一个手机轮廓"></p>

# dsh-iphone-mirroring

[English](https://github.com/Cyberbolt/dsh-iphone-mirroring/blob/main/README.md) · **简体中文**

[![npm](https://img.shields.io/npm/v/dsh-iphone-mirroring)](https://www.npmjs.com/package/dsh-iphone-mirroring)
[![stars](https://img.shields.io/github/stars/Cyberbolt/dsh-iphone-mirroring?logo=github&label=stars)](https://github.com/Cyberbolt/dsh-iphone-mirroring)
[![DSH 0.2.2-rc.5+](https://img.shields.io/badge/DSH-0.2.2--rc.5%2B-blue)](#安装)
[![Apple Silicon](https://img.shields.io/badge/platform-Apple%20Silicon-lightgrey)](#安装)
[![license MIT](https://img.shields.io/badge/license-MIT-2ea44f)](https://github.com/Cyberbolt/dsh-iphone-mirroring/blob/main/LICENSE)
[![engine mirroir-mcp 0.53.0](https://img.shields.io/badge/engine-mirroir--mcp%200.53.0-orange)](https://github.com/Cyberbolt/dsh-iphone-mirroring/blob/main/THIRD_PARTY_NOTICES.zh.md)

**让 DeepSeek Harness 操作你的 iPhone。**

![](https://raw.githubusercontent.com/Cyberbolt/dsh-iphone-mirroring/main/docs/preview.svg)

**快速开始：插件 → 添加插件** → `dsh-iphone-mirroring` → 在插件卡片上跑一遍健康检查（它会带你过两个
macOS 权限）→ 指挥 DSH 操作 iPhone。

## 安装

需要 Apple Silicon Mac、macOS 15+、已经连上的 iPhone 镜像，以及 DSH 0.2.2-rc.5 或更新版本。

1. 打开**插件 → 添加插件**，安装 `dsh-iphone-mirroring`。
2. 打开插件卡片，跑一遍健康检查。macOS 询问时，把**屏幕录制**和**辅助功能**授权给 DeepSeek Harness。
3. 指挥 DSH 操作 iPhone。

![](https://raw.githubusercontent.com/Cyberbolt/dsh-iphone-mirroring/main/docs/plugin-card.zh.png)

命令行安装：

```sh
dsh plugin add dsh-iphone-mirroring --profile <profile>
```

这个包发布在 npm 上：[dsh-iphone-mirroring](https://www.npmjs.com/package/dsh-iphone-mirroring)，
上面两种方式都是从 npm 仓库安装的。

<details>
<summary>从本地仓库或 tarball 安装</summary>

```sh
pnpm install --ignore-scripts
pnpm pack
dsh plugin add "file:$PWD/dsh-iphone-mirroring-<version>.tgz" --profile <profile>
```

</details>

卸载：在插件页移除即可。

## 可以这样用它

- "打开 iPhone 上的微信，给小明发送一段 50 字的心得体会。"

## 工具

| 工具                | 做什么                                                                           |
| ------------------- | -------------------------------------------------------------------------------- |
| `iphone_status`     | 连接状态；`deep: true` 跑完整健康检查，`orientation: true` 报窗口方向            |
| `iphone_screen`     | 屏幕文字与点击坐标（`query`、`scroll`、`at`、`settle_ms`、`text_only`、`image`） |
| `iphone_screenshot` | 屏幕 PNG 图（`region`、`scale`）                                                 |
| `iphone_tap`        | 点 OCR 匹配到的文字，或点坐标；`index` 处理重名，`expect_change`，报变化         |
| `iphone_type`       | 往焦点输入框里输入（`clear`、`keyboard_layout`）                                 |
| `iphone_key`        | 回车/退格/Tab/方向键或单个字符，可带修饰键                                       |
| `iphone_swipe`      | 两个窗口坐标之间滑动（`expect`、`expect_change`、`cursor_mode`）                 |
| `iphone_scroll_to`  | 滚到某个标签出现，`to_top: true` 回到顶部                                        |
| `iphone_home`       | 主屏幕                                                                           |
| `iphone_back`       | 返回箭头                                                                         |
| `iphone_launch`     | 按名字启动 App，或在 Safari 打开网址                                             |
| `iphone_app`        | App 切换器、Spotlight、强杀 App（`reset`）、重启镜像                             |
| `iphone_clipboard`  | 通过通用剪贴板取手机上的精确文本（需接力）                                       |
| `iphone_run`        | 一次调用重放多步流程                                                             |
| `iphone_raw`        | 底层直通：按名字调任意引擎工具，参数按已装引擎校验                               |
| `iphone_gesture`    | 长按、双击、拖拽、捏合、旋转、摇晃                                               |
| `iphone_notes`      | 按 App 记一行备忘，下次会话还能读到                                              |
| `iphone_listen`     | 把手机正在播放的声音转成文字                                                     |
| `iphone_network`    | 飞行模式、Wi-Fi、蜂窝的开关                                                      |
| `iphone_touch`      | 一根手指跨调用按住：`begin`、`move`、`end`、`cancel`                             |
| `iphone_hold`       | 按住键盘按键（可同时带鼠标拖拽）一段时间                                         |
| `iphone_record`     | 把镜像画面录成 `.mov`：`start`，之后 `stop`                                      |
| `iphone_measure`    | 测一次跳转耗时：执行动作、等文字出现、报告用了多久                               |
| `iphone_target`     | 列出自动化目标，或切换这些工具驱动哪一个                                         |

插件自带 `iphone-mirroring` 技能。

## 配置

| 设置        | 默认值      | 含义                                                                                               |
| ----------- | ----------- | -------------------------------------------------------------------------------------------------- |
| `approvals` | `sensitive` | `sensitive`：只询问有风险的动作；`all`：询问任何会改动手机的调用，包括点击、输入；`none`：从不询问 |

## 工作方式

一次调用大致是这样：

```text
你的要求 → 调用 iphone_* 工具 → 校验参数 → 排队
         → 引擎取帧并识别 → 返回时带上屏幕变化
```

## 排障

<details>
<summary>卡片报某个 macOS 权限缺失</summary>

两个权限都属于 **DeepSeek Harness**：进入「系统设置 → 隐私与安全性」授权，重启 DeepSeek Harness，
再跑一次健康检查。

</details>

<details>
<summary>面板说有另一个客户端在操作同一台手机</summary>

该插件同时只允许一个客户端操作 iPhone 镜像，请关闭另外的客户端。

</details>

如有其他问题，可以开启 [issue](https://github.com/Cyberbolt/dsh-iphone-mirroring/issues)。

## 已知限制

- 只支持 Apple Silicon macOS，不支持 Intel Mac。
- `iphone_clipboard` 需要两台设备都开启接力，并且会覆盖两边的剪贴板。
- Mac 锁屏或用户操作手机时，iPhone 镜像会暂停，此时会影响插件正常工作。

## 文档

- [架构与阅读指引](https://github.com/Cyberbolt/dsh-iphone-mirroring/blob/main/docs/zh/architecture.md) · [English](https://github.com/Cyberbolt/dsh-iphone-mirroring/blob/main/docs/architecture.md)
- [参与开发](https://github.com/Cyberbolt/dsh-iphone-mirroring/blob/main/docs/zh/contributing.md) · [English](https://github.com/Cyberbolt/dsh-iphone-mirroring/blob/main/docs/contributing.md)
- [第三方声明](https://github.com/Cyberbolt/dsh-iphone-mirroring/blob/main/THIRD_PARTY_NOTICES.zh.md)
- [问题与反馈](https://github.com/Cyberbolt/dsh-iphone-mirroring/issues)

## 开发

```sh
pnpm install
pnpm vendor:engine   # 下载并校验固定版本的引擎到 vendor/
pnpm check           # 构建、类型检查、lint、单测、包体形态
pnpm e2e             # 对着真引擎跑的只读联调
```

## 许可

插件本体 MIT。引擎是 `mirroir-mcp` 0.53.0 的未修改再分发副本，Apache-2.0：其许可证文本随包放在
`vendor/LICENSE.mirroir-mcp`，细节见 [THIRD_PARTY_NOTICES.zh.md](https://github.com/Cyberbolt/dsh-iphone-mirroring/blob/main/THIRD_PARTY_NOTICES.zh.md)。
