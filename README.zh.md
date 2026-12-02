<p align="center"><img src="https://raw.githubusercontent.com/Cyberbolt/dsh-iphone-mirroring/main/icon.svg" width="96" height="96" alt="dsh-iphone-mirroring 图标：一个手机轮廓"></p>

# dsh-iphone-mirroring

[English](README.md) · **简体中文**

[![DSH 0.2.2-rc.5+](https://img.shields.io/badge/DSH-0.2.2--rc.5%2B-blue)](#安装)
[![Apple Silicon](https://img.shields.io/badge/platform-Apple%20Silicon-lightgrey)](#安装)
[![license MIT](https://img.shields.io/badge/license-MIT-2ea44f)](LICENSE)
[![engine mirroir-mcp 0.53.0](https://img.shields.io/badge/engine-mirroir--mcp%200.53.0-orange)](THIRD_PARTY_NOTICES.zh.md)

**让 DeepSeek Harness 操作你的 iPhone。**

![](https://raw.githubusercontent.com/Cyberbolt/dsh-iphone-mirroring/main/docs/preview.svg)

**快速开始：插件 → 添加插件** → `dsh-iphone-mirroring` → 在插件卡片上跑一遍健康检查（它会带你过两个
macOS 权限）→ 指挥 DSH 操作 iPhone。

## 安装

需要 Apple Silicon Mac、macOS 15+、已经连上的 iPhone 镜像，以及 DSH 0.2.2-rc.5 或更新版本。

1. 打开**插件 → 添加插件**，安装 `dsh-iphone-mirroring`。
2. 打开插件卡片，跑一遍健康检查。macOS 询问时，把**屏幕录制**和**辅助功能**授权给 DeepSeek Harness。
3. 指挥 DSH 操作 iPhone。

![插件卡片（中文界面的 DSH）：正在用的引擎与协议、随包内置的副本及其摘要，以及健康检查](https://raw.githubusercontent.com/Cyberbolt/dsh-iphone-mirroring/main/docs/plugin-card.png)

命令行安装：

```sh
dsh plugin add dsh-iphone-mirroring --profile <profile>
```

<details>
<summary>从本地仓库或 tarball 安装</summary>

```sh
pnpm install --ignore-scripts
pnpm pack
dsh plugin add "file:$PWD/dsh-iphone-mirroring-<version>.tgz" --profile <profile>
```

`pnpm pack` 会执行 `prepack`，把 `dist/` 构建出来，并把固定版本的引擎放进 `vendor/`。tarball 的 URL
同样可用。

</details>

卸载：在插件页移除即可，工具、技能和面板路由一起消失，引擎子进程随之退出。

## 可以这样用它

- "帮我按老样子点一杯咖啡，9 点取。"
- "快递显示已签收——看看快递员留在门口的照片。"
- "订明天 07:00 的火车，二等座，靠窗。"
- "把昨天的海边照片找出来发给 Sam。"
- "把免打扰开到 6 点，然后告诉我这段时间错过了什么。"

## 一次会话，从头到尾

```text
你：我 9 点那单到哪了？

iphone_launch(app: "Coffee")
  <surface>
  Screen: 14 elements; new: Menu, Orders, Cart.
  Visible: Menu · Orders · Cart · …
  </surface>

iphone_tap(text: "Orders")
  <surface>
  Screen: 9 elements; new: Preparing, Ready for pickup; gone: Menu, Cart.
  Visible: Orders · Preparing · Ready for pickup · …
  </surface>

iphone_screenshot()
  → 模型能看的 PNG 附件
```

`Visible` 这一行在这里是截断的，实际回复会给全。形态就是：动一次，读变化，再决定——不用每点一下都单独
再读一次屏。

## 工具

| 工具                          | 做什么                                                                           |
| ----------------------------- | -------------------------------------------------------------------------------- |
| `iphone_status`               | 连接状态；`deep: true` 跑完整健康检查，`orientation: true` 报窗口方向            |
| `iphone_screen`               | 屏幕文字与点击坐标（`query`、`scroll`、`at`、`settle_ms`、`text_only`、`image`） |
| `iphone_screenshot`           | 屏幕 PNG 图（`region`、`scale`）                                                 |
| `iphone_tap`                  | 点 OCR 匹配到的文字，或点坐标；`index` 处理重名，`expect_change`，报变化         |
| `iphone_type`                 | 往焦点输入框里输入（`clear`、`keyboard_layout`）                                 |
| `iphone_key`                  | 回车/退格/Tab/方向键或单个字符，可带修饰键                                       |
| `iphone_swipe`                | 两个窗口坐标之间滑动（`expect`、`expect_change`、`cursor_mode`）                 |
| `iphone_scroll_to`            | 滚到某个标签出现，`to_top: true` 回到顶部                                        |
| `iphone_home` / `iphone_back` | 主屏幕 / 返回箭头                                                                |
| `iphone_launch`               | 按名字启动 App，或在 Safari 打开网址                                             |
| `iphone_app`                  | App 切换器、Spotlight、强杀 App（`reset`）、重启镜像                             |
| `iphone_clipboard`            | 通过通用剪贴板取手机上的精确文本（需接力）                                       |
| `iphone_run`                  | 一次调用重放多步流程                                                             |
| `iphone_raw`                  | 逃生舱：按名字调任意引擎工具，参数按已装引擎校验                                 |

<details>
<summary>九个高级工具</summary>

`iphone_gesture`（长按、双击、拖拽、捏合、旋转、摇晃）、`iphone_touch`（手指跨调用按住）、`iphone_hold`
（按键与鼠标拖拽按住）、`iphone_record`、`iphone_measure`、`iphone_target`、`iphone_notes`、
`iphone_listen`、`iphone_network`。

</details>

插件还带一个 `iphone-mirroring` 技能：教模型那套工作循环——先看、只动一次、读 surface、跟着屏幕上的
语言走——以及这台手机是真的。

## 配置

这一行按默认配置插入。在你的 profile 的 `cordis.patch.yml` 里按同一个 `id` 覆盖任意键：

| 键               | 默认值      | 含义                                               |
| ---------------- | ----------- | -------------------------------------------------- |
| `bin`            | —           | 你自己的引擎（路径或命令名），优先于随包内置的那份 |
| `language`       | `en`        | 工具描述语言：`en` / `zh`（注册时选一次）          |
| `surface`        | `delta`     | 读屏回传方式：`delta` / `after` / `none`           |
| `screenChars`    | `800`       | 可见文字行的字数上限                               |
| `deltaMax`       | `8`         | 新增/消失条目的条数上限                            |
| `approvals`      | `sensitive` | `sensitive` / `all` / `none`                       |
| `advancedTools`  | `false`     | 加上那九个高级工具                                 |
| `pasteConsent`   | `auto`      | 是否自动应答 iOS 的「允许粘贴」：`auto` / `off`    |
| `inputPath`      | `auto`      | 输入怎么送到手机：`auto` / `window` / `hid`（见下） |
| `timeoutMs`      | `120000`    | 单次引擎调用                                       |
| `startTimeoutMs` | `20000`     | 握手                                               |
| `maxRestarts`    | `3`         | 每分钟重启次数上限，超过就放弃                     |

`inputPath` 是唯一有可见代价的配置。引擎有两条送输入的路：一条是按私有窗口服务器记录，把事件投给
iPhone 镜像的窗口——你的前台应用不动、鼠标也不动；另一条走 HID，每个 macOS 都保证能送到，代价是这次调用
期间 iPhone 镜像会被切到前台。在 macOS 26.6.1 + 引擎 0.53.0 上实测：窗口记录这条路点击、打字、启动应用和
主屏翻页都有效，但往 Safari 页面或列表里滚动**完全不动**；同一下手势改走 HID，立刻就能滚。所以 `auto` 默认
留在窗口记录上，只在真正要滚的调用里把引擎切到 HID（报告「没动」的 `iphone_swipe`、`iphone_scroll_to`、以及
第一次拖动没动过的 `scroll: true` 页读），用完再切回来。`hid` 从一开始就走 HID，每次调用都付前台代价；
`window` 永不离开窗口记录，也就放弃滚动。发生过切换的回包会写明。

未知键只会警告；非法值会以支持的列表失败激活。引擎查找顺序：`bin` → `MIRROIR_BIN` →
`DSH_MIRROIR_BIN` → 随包内置的副本 → `~/.local/bin/mirroir-mcp` → `PATH`。

## 工作方式

- 内置引擎是 `mirroir-mcp`（Swift，Apache-2.0）：ScreenCaptureKit 取帧、Vision 做 OCR、无障碍树与
  CGEvent 负责输入。它以未修改的形式躺在 `vendor/`，版本与摘要固定在 `engine.pin.json`，所以装一次就
  够；显式配置的 `bin` 仍然优先，而配错的路径会明确报错，不会悄悄退回内置副本。
- 一个惰性子进程 + 串行队列（手机只有一个焦点）；取消时让子进程作废，而不是重放一个只发了一半的动作；
  重启带退避。
- 零运行时依赖。读屏回传算法、审批闸门和面板的信任边界在
  [docs/zh/architecture.md](docs/zh/architecture.md)。

## 安全

- 手机是真的：消息会发出去，订单会下，文件会删。技能要求模型先看再动、不可逆前先问，`approvals` 还能
  在上面再压一道闸。
- 绝不输入密码、PIN 或一次性验证码。没有工具会拦你，拦你的是这些说明。
- 除了本机 DSH Web 服务，插件不新增网络面：面板路由只接受回环请求，且不渲染 HTML。

## 排障

先看插件卡片。它会写明当前用的是哪个引擎（内置的，还是你自己的）、跑健康检查并给出每项的修法、重启引
擎，以及在别的客户端也在操作这台手机时警告。

<details>
<summary>卡片报某个 macOS 权限缺失</summary>

两个权限都属于 **DeepSeek Harness**，不属于引擎二进制：macOS 把它们记在启动引擎的那个 App 上。去「系统
设置 → 隐私与安全性」授权，重启 DeepSeek Harness，再跑一次健康检查。授权给旧副本的权限不会跟着新副本
走。

</details>

<details>
<summary>屏幕不动，或回复说镜像已暂停</summary>

手机正在被使用、Mac 锁屏、或镜像会话已结束时，iPhone 镜像会暂停。健康检查会以暂停横幅自己的措辞报
`paused`，并给出它找到的修法。把手机放下（或锁屏）让会话恢复，再重试。`iphone_status` 带
`deep: true` 能在会话里跑引擎自检。

</details>

<details>
<summary>提示 "bundled engine: missing"</summary>

说明这是没跑过 `pnpm vendor:engine` 的源码仓库。跑一下，或者用 `bin` 指向你自己的 `mirroir-mcp`。二进制
是刻意不进仓库的。

</details>

<details>
<summary>点空了，或者点到了别的行</summary>

`iphone_tap` 匹配的是 OCR 文本，点空时它会回报屏幕上实际有什么——这通常就是答案（翻译过的标签、只有图标
的行、已经滚走的行）。目标没有可读文字时，从 `iphone_screen` 取坐标；如果是从截图上量的点，记得传
`image_size`。

</details>

<details>
<summary>有另一个客户端在操作同一台手机</summary>

`mirroir` MCP 那一行和本插件都会拉起引擎，两个客户端操作同一台手机会互相抢焦点。面板检测到时会警告。去
`cordis.patch.yml` 里把 MCP 那行关掉。

</details>

<details>
<summary>手机上弹出「允许粘贴」，字却打不进去</summary>

从 Mac 往 iPhone 应用里粘贴是跨设备行为，iOS 会盖一层系统弹窗（`「聚焦」想从「Cyberbolt」粘贴` /
`"App" would like to paste from "Mac"`），不回答就什么也贴不进去。引擎用 Cmd+V 粘贴、靠 OCR 回读确认，
所以未应答的弹窗看起来就是「粘贴失败」，而它给出的解释会怪到通用剪贴板头上。

插件自己会应答这个弹窗：读屏 → 点允许按钮（先按文字，失败再按坐标）→ 再读屏 → 才判断粘贴是否落地。
剪贴板刚写入时第一次粘贴也可能没到手机，所以打字调用发现屏上什么都没变会自己重试一次；只要屏幕上出现了
文字，就以屏幕为准，不采信引擎的失败判断。把 `pasteConsent` 设为 `'off'` 可以让它不动手，此时失败信息会
带上屏幕内容并指明该点哪个按钮。想彻底不再弹：iPhone 设置 → 应用 → 该应用 → 从其他 App 粘贴 → 允许。

</details>

## 已知限制

- 只支持 Apple Silicon macOS：iPhone 镜像没有别的主机，引擎也是 arm64 构建。
- OCR 精度、settle 启发式和键盘布局处理属于引擎，这个插件改不了。
- 上游的探索式流水线（`list_skills`、`generate_skill`、`classify_screen`、编译回放）是刻意不暴露的——
  由 DSH 技能替代。`iphone_raw` 仍然调得到。
- macOS 窗口目标只能通过 `iphone_target` 和 `iphone_raw` 触及；有别的目标在前台时，精选工具会以
  `target-mismatch` 拒绝。
- `iphone_clipboard` 需要两台设备都开接力，并且会覆盖两边的剪贴板。
- 手机在用或 Mac 锁屏时镜像会暂停；回复会说明，模型被告知等你，而不是重试。

## 文档

- [架构与阅读指引](docs/zh/architecture.md) · [English](docs/architecture.md)
- [参与开发](docs/zh/contributing.md) · [English](docs/contributing.md)
- [第三方声明](THIRD_PARTY_NOTICES.zh.md)
- [问题与反馈](https://github.com/Cyberbolt/dsh-iphone-mirroring/issues)

## 开发

```sh
pnpm install
pnpm vendor:engine   # 下载并校验固定版本的引擎到 vendor/
pnpm check           # 构建、类型检查、lint、单测、包体形态
pnpm e2e             # 对着真引擎跑的只读联调
```

装环境、引擎固定与发布流程：[docs/zh/contributing.md](docs/zh/contributing.md)。

## 许可

插件本体 MIT。引擎是 `mirroir-mcp` 0.53.0 的未修改再分发副本，Apache-2.0：其许可证文本随包放在
`vendor/LICENSE.mirroir-mcp`，细节见 [THIRD_PARTY_NOTICES.zh.md](THIRD_PARTY_NOTICES.zh.md)。
