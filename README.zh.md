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

插件向 DSH 提供 24 个 `iphone_*` 工具。日常使用时 DSH 会自己挑选、自己组合，你通常不需要点名调用。下面按用途分组，方便了解每个工具能做什么；参数的完整说明以 DSH 面板里的工具定义为准。

### 读屏幕

| 工具                | 做什么                                                                                                |
| ------------------- | ----------------------------------------------------------------------------------------------------- |
| `iphone_status`     | 报告连接状态：已连接、已暂停，还是没在运行。`deep` 跑完整健康检查，`orientation` 报屏幕方向与窗口尺寸 |
| `iphone_screen`     | 把当前屏幕读成带点击坐标的文字清单，用来找按钮、点按钮。`scroll` 会替你把整页读完                     |
| `iphone_screenshot` | 把屏幕存成 PNG 图片，适合看文字描述不出的布局、颜色和图标。`region` 只截一块，`scale` 缩小图片        |
| `iphone_listen`     | 把手机正在播放的声音（视频、语音消息）转成文字。先开始播放再调用                                      |

### 点按与输入

| 工具             | 做什么                                                                                  |
| ---------------- | --------------------------------------------------------------------------------------- |
| `iphone_tap`     | 点屏幕上匹配到的文字，或直接点坐标。回复会告诉你屏幕发生了什么变化                      |
| `iphone_type`    | 往焦点输入框打字（先点一下输入框）。`clear` 先清空；中文和 emoji 会经通用剪贴板粘贴     |
| `iphone_key`     | 按一个键：回车、退格、Tab、方向键或单个字符，可带 command/shift 等修饰键                |
| `iphone_hold`    | 按住键盘按键一段时间，可同时拖动鼠标——面向切到键鼠操作的游戏                            |
| `iphone_touch`   | 一根手指跨多次调用保持按住（`begin` / `move` / `end` / `cancel`），适合虚拟摇杆和长拖拽 |
| `iphone_gesture` | 长按、双击、拖拽、捏合、旋转、摇晃；选好动作再给坐标                                    |

### 滑动与导航

| 工具               | 做什么                                                                            |
| ------------------ | --------------------------------------------------------------------------------- |
| `iphone_swipe`     | 在两个坐标之间滑动。快速滑动适合翻页、刷信息流；慢速拖动距离更短                  |
| `iphone_scroll_to` | 一直滚到指定文字出现，适合找页面深处的标签；`to_top` 直接回顶部                   |
| `iphone_home`      | 回到主屏幕                                                                        |
| `iphone_back`      | 点导航栏的返回箭头，退回上一屏                                                    |
| `iphone_launch`    | 按名字启动 App，或让 Safari 打开网址                                              |
| `iphone_app`       | 打开 App 切换器或 Spotlight；`reset` 强杀一个 App，`restart` 在输入失灵时重开镜像 |

### 复制、批量与录制

| 工具               | 做什么                                                                                                                |
| ------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `iphone_clipboard` | 经通用剪贴板取手机上的精确文本（验证码、网址、长数字），适合 OCR 易认错的内容。需两台设备都开接力，且会覆盖两边剪贴板 |
| `iphone_run`       | 把一串已经跑通的操作步骤放进一次调用里重放                                                                            |
| `iphone_raw`       | 直通底层引擎：按名字调用任意上游工具，补上面清单没覆盖的能力                                                          |
| `iphone_notes`     | 按 App 记一行备忘，之后的会话还能读到                                                                                 |
| `iphone_record`    | 把镜像画面录成 `.mov`：`start` 开始，之后 `stop` 取文件                                                               |
| `iphone_measure`   | 测一次跳转的耗时：执行一个动作、等某个文字出现，报告用了多久                                                          |

### 网络与目标

| 工具             | 做什么                                                                      |
| ---------------- | --------------------------------------------------------------------------- |
| `iphone_network` | 开关飞行模式、Wi-Fi、蜂窝数据。打开飞行模式或关掉 Wi-Fi 可能断开镜像会话    |
| `iphone_target`  | 列出引擎认识的操作目标，或切换这些工具去驱动哪一个（手机，或某个 Mac 窗口） |

插件还自带 `iphone-mirroring` 技能。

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
