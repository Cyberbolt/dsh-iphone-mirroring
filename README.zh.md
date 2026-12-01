# dsh-iphone-mirroring

**让 DeepSeek Harness 直接用你的 iPhone。** 一个 DSH 插件：操作 Mac 上镜像着的真机——看屏、按文字点按、
输入、滑动、打开应用，并且每个动作都会回一份「屏幕上变了什么」，一次调用就知道有没有成。

![插件卡片与镜像中的手机：正在使用的引擎、健康检查，以及动作回报的「屏幕变化」标记](docs/preview.svg)

[English](README.md) | 中文

[![DSH 0.2.2-rc.5+](https://img.shields.io/badge/DSH-0.2.2--rc.5%2B-blue)](https://github.com/Cyberbolt/dsh-iphone-mirroring)
[![Apple Silicon](https://img.shields.io/badge/platform-Apple%20Silicon-lightgrey)](https://github.com/Cyberbolt/dsh-iphone-mirroring)
[![MIT + Apache-2.0](https://img.shields.io/badge/license-MIT%20%2B%20Apache--2.0-green)](THIRD_PARTY_NOTICES.zh.md)

## 可以这样用它

- 「在咖啡店点我常喝的那杯，九点取。」
- 「快递说已签收，看看骑手在门口拍的照片。」
- 「订明天早上七点的高铁，二等座，靠窗。」
- 「把昨天在海边拍的那张发给阿珊。」
- 「开勿扰到六点，然后告诉我漏了什么。」

## 它给模型的是什么

- **一双看真屏幕的眼睛。** `iphone_screen` 一次调用就拿回屏上文字和点击坐标；`iphone_screenshot`
  返回图片，只在需要看布局和图标时才用。
- **一只手点得准。** `iphone_tap` 走 OCR 找文字再点，点空了会告诉你屏上真正有什么，而不是让你猜坐标；
  同名元素用 `index` 挑。输入、按键、滑动、滚到某个文字、打开应用或链接，各一个工具。
- **回的是一件事的结果，不只是一个动作。** 默认 `surface: delta` 会在动作前后各读一次屏，追加「新增了什么、
  消失了什么」。读失败、画面在过渡、镜像被暂停，三种情况各有各的说法，且都不输出差异——所以「什么都没变」
  可信，不会看起来像屏幕被清空。
- **不可逆的动作先问人。** `approvals` 决定哪些调用按 DSH 会话策略征求你的同意：默认 `sensitive` 覆盖整段
  流程回放、raw 调用、强退、手势与录制；只读调用永远不问。问与答都由宿主审计。
- **一本给手机用的手册。** 插件注册了 `iphone-mirroring` 技能，教模型「先看、只动一次、读回包」，以及
  屏幕上用什么语言，就用什么语言去匹配和输入。
- **出问题时有一页可看。** 插件卡片显示正在用哪份引擎，逐条列出缺哪个 macOS 权限以及怎么补，能重启引擎，
  也会提示是否还有别的客户端在驱动同一台手机。
- **占用小。** 15 个工具，开 `advancedTools` 是 24 个；全套 schema 约 2.9k tokens（中文描述 2.4k），
  `language: en | zh` 决定模型读到哪一份。
- **只装一次。** 原生引擎随插件自带、钉住版本、校验过完整性；想用自己那份，`bin` 指过去即可。

## 环境要求

- Apple Silicon 的 Mac，macOS 15+，且 iPhone 镜像已连接（系统设置 → 桌面与程序坞 → iPhone 镜像）。
  Intel Mac 不支持。
- 屏幕录制与辅助功能授予 DeepSeek Harness——也就是拉起引擎的那个 app。插件页的健康检查会逐条说明缺什么、
  怎么补。
- DSH 0.2.2-rc.5 或兼容版本。

## 安装

1. `dsh plugin install dsh-iphone-mirroring`，或在**插件 → 添加插件**里填包名。
2. 打开插件页跑一次健康检查：第一次会带着你把 macOS 权限走一遍，并说明用的是哪份引擎。
3. 直接对会话说一件手机上的事。

插件行按默认配置插入；想改哪项，就在 profile 的 `cordis.patch.yml` 里用同一个 `id` 覆盖
（见[配置](#配置)）。

已经在跑 `mirroir` MCP 服务？先把它关掉：两个客户端会抢同一台手机，而且每次请求都要为两套工具面付 schema。

## 一次会话，从头到尾

```text
你：我九点那单到哪了？

iphone_launch(app: "咖啡")
  <surface>
  Screen: 14 elements; new: 菜单, 订单, 购物车.
  Visible: 菜单 · 订单 · 购物车 · …
  </surface>

iphone_tap(text: "订单")
  <surface>
  Screen: 9 elements; new: 制作中, 待取餐; gone: 菜单, 购物车.
  Visible: 订单 · 制作中 · 待取餐 · …
  </surface>

iphone_screenshot()
  → 返回一张 PNG 附件，模型可以直接看
```

这里的 `Visible` 行做了截断，实际回包是完整的。形状就是这样：动一次、读回变化、再决定——不需要每次点完
单独再读一次屏。

## 工具

| 工具                          | 作用                                                                              |
| ----------------------------- | --------------------------------------------------------------------------------- |
| `iphone_status`               | 连接状态；`deep: true` 跑完整自检，`orientation: true` 报窗口朝向                 |
| `iphone_screen`               | 屏幕文本 + 点击坐标（`query`、`scroll`、`at`、`settle_ms`、`text_only`、`image`） |
| `iphone_screenshot`           | 屏幕截图（`region`、`scale`）                                                     |
| `iphone_tap`                  | 按文字（OCR 匹配）或坐标点按；`index` 处理同名元素，`expect_change`，回报变化     |
| `iphone_type`                 | 往已聚焦输入框输入（`clear`、`keyboard_layout`）                                  |
| `iphone_key`                  | 回车/esc/tab/删除/方向键或单字符，可带修饰键                                      |
| `iphone_swipe`                | 两点之间滑动（`expect`、`expect_change`、`cursor_mode`）                          |
| `iphone_scroll_to`            | 滚到某个文字出现，或 `to_top: true` 滚回顶部                                      |
| `iphone_home` / `iphone_back` | 回主屏 / 点返回箭头                                                               |
| `iphone_launch`               | 按名字打开应用，或在 Safari 打开链接                                              |
| `iphone_app`                  | 应用切换器、Spotlight、强退某应用（`reset`）、重启镜像                            |
| `iphone_clipboard`            | 经通用剪贴板拿到手机上的精确文字（需两端开启 Handoff）                            |
| `iphone_run`                  | 一次跑完多步流程                                                                  |
| `iphone_raw`                  | 逃生口：按名字调用任意引擎工具，按已装引擎校验                                    |

`advancedTools: true` 再加九个：`iphone_gesture`（长按、双击、拖拽、捏合、旋转、摇一摇）、
`iphone_touch`（跨调用按住手指）、`iphone_hold`（按住按键并拖鼠标）、`iphone_record`、`iphone_measure`、
`iphone_target`、`iphone_notes`、`iphone_listen`、`iphone_network`。

## 配置

| 键               | 默认        | 含义                                         |
| ---------------- | ----------- | -------------------------------------------- |
| `bin`            | —           | 你自己的引擎（路径或命令名），会覆盖自带副本 |
| `language`       | `en`        | 工具描述语言：`en` / `zh`（注册时选一次）    |
| `surface`        | `delta`     | 回读策略：`delta` / `after` / `none`         |
| `screenChars`    | `800`       | 可见文本行的上限                             |
| `deltaMax`       | `8`         | 增删条目的上限                               |
| `approvals`      | `sensitive` | `sensitive` / `all` / `none`                 |
| `advancedTools`  | `false`     | 是否加 9 个高级工具                          |
| `timeoutMs`      | `120000`    | 单次引擎调用                                 |
| `startTimeoutMs` | `20000`     | 握手                                         |
| `maxRestarts`    | `3`         | 每分钟重启次数上限，超过就停下等面板重启     |

未知键只告警；非法值会让激活失败并列出合法值。引擎查找顺序：`bin` → `MIRROIR_BIN` → `DSH_MIRROIR_BIN` →
自带副本 → `~/.local/bin/mirroir-mcp` → `PATH`。

## 安全

- 手机是真的：消息会发出去、单会下、文件会删。技能与工具描述都要求模型先看屏、不可逆动作前先问人，
  `approvals` 还能在此基础上卡住高危调用。
- 绝不要输入密码、PIN 或验证码；工具不会拦你，是说明在拦你。
- 除了本机 DSH web 服务，插件不引入任何网络面：面板路由只接受本机回环请求，也不渲染 HTML。
- 卸载插件会停掉引擎子进程，并移除工具、技能与路由。

## 内部实现

- 引擎是 `mirroir-mcp`（Swift，Apache-2.0）：ScreenCaptureKit、Vision OCR、辅助功能与 CGEvent。它以未修改
  的副本放在 `vendor/` 里，版本与摘要都钉在 `engine.pin.json`，所以只装一次就够；显式 `bin` 或环境变量仍然
  优先，指错了会直接报错，而不是悄悄退到另一份。引擎随插件更新，不会自己升级。
- 一个懒启动的子进程、一条串行队列（手机只有一个焦点）、取消时「毒化子进程」而不是重放发了一半的动作，
  崩溃后带退避重启。
- 零运行时依赖：宿主契约是本地镜像的，linked 检出不需要 `node_modules`。
- 设计说明、回读算法与引擎生命周期：[docs/zh/architecture.md](docs/zh/architecture.md)。

## 已知限制

- 只支持 Apple Silicon 的 macOS：iPhone 镜像没有别的宿主，引擎是 arm64 构建。
- 上游的探索流水线（`list_skills`、`generate_skill`、`classify_screen`、编译回放）刻意不暴露——本插件用
  DSH 技能替代。`iphone_raw` 仍可调用。
- OCR 精度、settle 判定、键盘布局处理属于引擎；本插件改不了。
- macOS 窗口目标只能通过 `iphone_target` 与 `iphone_raw` 触达；目标不是 iPhone 时精选工具会以
  `target-mismatch` 拒绝。
- `iphone_clipboard` 需要两端开启 Handoff，并且会覆盖两边的剪贴板。
- 手机被占用或 Mac 锁屏时镜像会暂停；回包会说明，并让模型等你处理，而不是反复重试。

## 开发

```sh
pnpm install
pnpm vendor:engine                          # 下载并校验钉住的引擎到 vendor/
pnpm typecheck && pnpm lint && pnpm test    # 或：pnpm check
pnpm build                                  # 产出 dist/（插件行加载的就是它）
pnpm check:engine                           # 离线校验 vendor/ 与 engine.pin.json 一致
pnpm e2e                                    # 对真实引擎的只读联调
```

二进制不进 git：`vendor:engine` 下载钉住的发布、按 `engine.pin.json` 与 release 的 `SHA256SUMS` 校验，
并写出面板读取的清单。没跑过的检出面板上显示「自带引擎：缺失」，并回落到你已装的引擎。

`docs/upstream-tools.json` 是兼容基线，`pnpm check:upstream` 会重新探测已装引擎；上游漂移由测试或每周一次的
workflow 暴露，而不是等某次点击失灵。

## 许可

插件本身是 MIT。引擎是随包再分发的 `mirroir-mcp` 0.53.0 未修改副本，采用 Apache-2.0：许可全文在
`vendor/LICENSE.mirroir-mcp`，细节见 [THIRD_PARTY_NOTICES.zh.md](THIRD_PARTY_NOTICES.zh.md)。
