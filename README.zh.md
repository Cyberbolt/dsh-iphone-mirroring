# dsh-iphone-mirroring

一个 DeepSeek Harness 插件：通过 macOS **iPhone 镜像**操作真实 iPhone——看屏、按文字点按、输入、滑动、
打开应用，并告诉你屏幕上变了什么；高风险动作可走 DSH 审批，截图以图片返回，插件页里有健康面板。

[English](README.md) | 中文

```text
DSH  ─┬─ iphone_* 工具（15 个 + 9 个可选）← 本插件：工具面、审批、技能、面板
      └─ Engine（stdio JSON-RPC）──► mirroir-mcp（Swift，随插件自带）
                                        └─ ScreenCaptureKit · Vision OCR · 辅助功能 · CGEvent
```

插件**自带**原生引擎：`vendor/` 里是钉住版本、校验过校验和的
[`mirroir-mcp`](https://github.com/jfarcand/mirroir-mcp) 副本（Apple Silicon，Apache-2.0）。
装一次就够，用到的是本插件验证过的那个版本。显式的 `bin` / `MIRROIR_BIN` / `DSH_MIRROIR_BIN`
仍然可以用你自己的引擎覆盖它。插件只支持 Apple Silicon 的 Mac：`package.json` 声明了 `os: darwin`
和 `cpu: arm64`，npm 在 Intel 上直接拒绝安装，linked 检出也不注册任何工具。

## 为什么不直接用 MCP 行

|                  | mirroir MCP 行                        | 本插件                                                 |
| ---------------- | ------------------------------------- | ------------------------------------------------------ |
| 每次请求的工具数 | 45                                    | 15（`advancedTools` 再开 9 个）                        |
| 工具 schema 开销 | 46,063 字符 ≈ **11.5k tokens**        | 10,674 字符 ≈ **2.7k tokens**                          |
| 工具命名/描述    | `mcp__mirroir__describe_screen`，英文 | `iphone_screen`，英文或中文（`language`）              |
| 危险动作         | 只有上游 `permissions.json`           | 另有按类别区分的 DSH 审批（`ask`/`never`，有审计）     |
| 动作之后         | 还得再读一次屏                        | 回包带 `<surface>`：当前屏幕、新增、消失               |
| 面板             | 单独的 MCP 面板                       | 插件卡：引擎（自带或你的）、健康检查、重启、其它客户端 |
| 技能             | 只有上游手册                          | 通过 `ctx.skills` 注册的 `iphone-mirroring` 技能       |
| 上游变化         | 版本之间 schema 直接变                | 目录预检 + `pnpm check:upstream` 先把漂移说出来        |

数字来自 `mirroir-mcp 0.53.0`，两侧同一口径（名字 + 描述 + 参数 schema）；schema 预算是单元测试断言的，
不会悄悄漂移。

## 环境要求

- Apple Silicon 的 Mac，macOS 15+，且 iPhone 镜像已连接（系统设置 → 桌面与程序坞 → iPhone 镜像）。
  Intel Mac 不支持：自带引擎是 arm64 构建，插件在其它架构上不注册任何工具。
- 想用自己那份构建时，装 [`mirroir-mcp`](https://github.com/jfarcand/mirroir-mcp) ≥ 0.52.0
  （`brew install jfarcand/tap/mirroir-mcp`、`npm install -g mirroir-mcp`，或从源码编译），
  再用 `bin` 指过去。自带的 0.53.0 正是工具面验证过的版本（`tap.index`、`expect_change`、
  `scroll_to.to_top`、`iphone_clipboard`）；旧引擎上这些调用会直接给出升级指引，而不是一条看不懂的
  上游报错。
- 给运行引擎的程序（DeepSeek Harness，包括它拉起的自带副本）授予屏幕录制与辅助功能权限；
  插件面板的健康检查会逐行说明缺什么、怎么补
- DSH 0.2.2-rc.5 或兼容版本

## 安装

1. 安装本插件：**插件 → 添加插件**选包名/目录，或 `dsh plugin install dsh-iphone-mirroring`；
   出现名为 `iphone-mirroring` 的插件行，它直接用自带的引擎。
2. 打开插件页：卡片会说明用的是哪份引擎，并可运行健康检查——第一次会带着你把 macOS 权限走一遍。

插件行按默认配置插入；想改哪一项，就在 profile 的 `cordis.patch.yml` 里用同一个 `id` 覆盖。

## 自带引擎

`vendor/mirroir-mcp` 是上游 release 资产的逐字节副本，没有任何改动。

|            |                                                                                                             |
| ---------- | ----------------------------------------------------------------------------------------------------------- |
| 版本       | `mirroir-mcp` 0.53.0（tag `v0.53.0`），Apache-2.0                                                           |
| 资产       | `mirroir-mcp-darwin-arm64.tar.gz`，见[发布页](https://github.com/jfarcand/mirroir-mcp/releases/tag/v0.53.0) |
| 二进制     | 8,208,888 字节 · SHA-256 `d57de1af8733ca71d62e8b3ffc33485924e23e73cc11f33182c41fc2f2ecb226`                 |
| 许可       | 全文在 `vendor/LICENSE.mirroir-mcp`；见 [THIRD_PARTY_NOTICES.zh.md](THIRD_PARTY_NOTICES.zh.md)              |
| 来源可追溯 | 包里带 `engine.pin.json`；面板显示版本、摘要与来源 URL                                                      |

查找顺序：`bin` → `MIRROIR_BIN` → `DSH_MIRROIR_BIN` → **自带副本** → `~/.local/bin/mirroir-mcp` → `PATH`。

- **只支持 Apple Silicon**：`package.json` 声明 `os: darwin` + `cpu: arm64`，npm 在 Intel 上直接拒绝
  安装；绕过检查的 linked 检出不注册任何工具，面板会说明原因。
- **权限**：macOS 把屏幕录制与辅助功能授给拉起引擎的那个 app，也就是 DeepSeek Harness——不是授给
  二进制路径。所以插件内的一份副本不需要再授权一次；何况这个二进制本身是 ad-hoc/linker-signed、
  `TeamIdentifier=not set`，根本没有可迁移的签名身份。如果 macOS 记录的是引擎自身的签名，插件更新替换
  引擎后可能会再问一次，健康检查会给「退出并重开 DeepSeek Harness」的提示。
- **更新**随插件走，不会自己升级：引擎按自身路径推断安装渠道，`vendor/` 匹配不上任何一种渠道，所以
  `mirroir-mcp update` 在里面跑不通。面板会把这条建议改写成「更新插件」，而不是把你送进死胡同。
- **双写者**：引擎的「another process runs」锁是按二进制路径记的，自带副本和你 Homebrew 装的那份互相
  看不见。面板会扫进程表（`ps -axo pid=,command=`），把其它引擎进程连同路径点出来，并标出哪一个是另一份
  安装；宿主不让看时回落到引擎自己的 run 锁（`~/.mirroir-mcp/run/*`）——它只会看见更少，不会更多，看不见
  就报空，而不是误报。
- **开发**：二进制不进 git。`pnpm vendor:engine` 下载钉住的发布、按 `engine.pin.json` 与 release 的
  `SHA256SUMS` 校验、写出 `vendor/engine.json`；`pnpm check:engine` 离线校验现有目录；`prepack` 没有它会
  拒绝打包。没跑过的检出在面板上显示「自带引擎：缺失」，并回落到你已装的引擎。

## 工具

| 工具                          | 作用                                                                              |
| ----------------------------- | --------------------------------------------------------------------------------- |
| `iphone_status`               | 连接状态；`deep: true` 跑完整自检，`orientation: true` 报窗口朝向                 |
| `iphone_screen`               | 屏幕文本 + 点击坐标（`query`、`scroll`、`at`、`settle_ms`、`text_only`、`image`） |
| `iphone_screenshot`           | 屏幕截图（`region`、`scale`）                                                     |
| `iphone_tap`                  | 按文字（OCR 匹配）或坐标点按；`index` 处理同名元素、`cursor_mode`，回报屏幕变化   |
| `iphone_type`                 | 往已聚焦输入框输入（`clear`、`keyboard_layout`）                                  |
| `iphone_key`                  | 回车/esc/tab/删除/方向键或单字符，可带修饰键                                      |
| `iphone_swipe`                | 两点之间滑动（`expect`、`expect_change`、`cursor_mode`）                          |
| `iphone_scroll_to`            | 滚到某个文字出现，或 `to_top: true` 滚回顶部                                      |
| `iphone_home` / `iphone_back` | 回主屏 / 点返回箭头                                                               |
| `iphone_launch`               | 按名字打开应用，或在 Safari 打开链接                                              |
| `iphone_app`                  | 应用切换器、Spotlight、强退某应用（`reset`）、重启镜像                            |
| `iphone_clipboard`            | 经通用剪贴板拿到手机上的精确文字                                                  |
| `iphone_run`                  | 一次跑完多步流程                                                                  |
| `iphone_raw`                  | 逃生口：按名字调用任意底层工具，按已装引擎校验                                    |

`advancedTools: true` 额外注册 `iphone_gesture`（长按、双击、拖拽、捏合、旋转、摇一摇）、
`iphone_touch`（跨调用按住手指）、`iphone_hold`（按住按键并拖鼠标）、`iphone_record`、`iphone_measure`、
`iphone_target`、`iphone_notes`、`iphone_listen`、`iphone_network`。

## 动作怎么回报

`surface: delta`（默认）下，动作前后各读一次屏，并在结果后追加：

```text
<surface>
Screen: 12 elements; new: 知乎, 小红书; gone: 设置.
Visible: 社交网络 · 知乎 · 微信 · QQ · …
</surface>
```

一次调用取代「点一下、再读屏、再判断」。`after` 只读最终屏幕；`none` 只回引擎原文。给了 `expect`
时引擎会等目标出现，因此跳过动作前的那次读取。

回读不猜。读不到屏、画面在过渡、镜像被暂停，各有各的说法——「could not be read … the action's own
result stands」、「blank … the device is transitioning」、「paused …」——这几种都不输出差异，所以一次
失败的读屏绝不会看起来像屏幕被清空。比对没发现变化时，会再用更长的等待（700ms）重读一次确认，避免把
陈旧帧说成「没变化」。图标区与状态栏的抖动（圆点、徽标、计数器、时钟、只差一个字的 OCR 误读）不进差异。

## 审批

动作按类别通过 `tools/pre-execute` 瀑布回答，因此会话策略生效：`ask` 弹提示（没有答案器时 fail-closed），
`never` 直接拒绝，两种结果都由宿主审计。

| `approvals`         | 会询问                                                                                                                             |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `sensitive`（默认） | `iphone_run`、`iphone_raw`（任何会改手机的动作）、`iphone_app` 的 reset/restart、`iphone_record`、目标切换、网络切换、手势、写备注 |
| `all`               | 所有会改动手机的动作                                                                                                               |
| `none`              | 都不问，只保留引擎自己的 `permissions.json`                                                                                        |

raw 调用到引擎标注为只读的工具（`describe_screen`、`status`、`get_notes`……）不再询问；屏幕录制仍然询问，
因为它会在 Mac 上写文件。

插件永远不传 `--dangerously-skip-permissions`/`--yolo`；上游的 `deny`、`blockedApps`、`perApp`、
`driving` 规则继续生效。

## 配置

| 键               | 默认        | 含义                                                   |
| ---------------- | ----------- | ------------------------------------------------------ |
| `bin`            | —           | 你自己的 `mirroir-mcp`（路径或命令名），会覆盖自带副本 |
| `language`       | `en`        | 工具描述语言：`en` / `zh`（注册时选一次）              |
| `surface`        | `delta`     | 回读策略：`delta` / `after` / `none`                   |
| `screenChars`    | `800`       | 可见文本行的上限                                       |
| `deltaMax`       | `8`         | 增删条目的上限                                         |
| `approvals`      | `sensitive` | `sensitive` / `all` / `none`                           |
| `advancedTools`  | `false`     | 是否加 9 个高级工具                                    |
| `timeoutMs`      | `120000`    | 单次上游调用                                           |
| `startTimeoutMs` | `20000`     | 握手                                                   |
| `maxRestarts`    | `3`         | 每分钟重启次数上限，超过就停下等面板重启               |

未知键只告警；非法值会让激活失败并列出合法值。

引擎查找顺序：`bin` → `MIRROIR_BIN` → `DSH_MIRROIR_BIN` → 自带副本 → `~/.local/bin/mirroir-mcp` → `PATH`。

## 取代 MCP 行

两套可以同时跑（引擎不是硬单实例），但两个写手会抢同一台手机，而且 schema 成本要付两份。插件验证可用后，
把 profile `cordis.patch.yml` 里的 `mcp-mirroir` insert 注释掉：

```yaml
# - insert:
#     - id: mcp-mirroir
#       name: '@deepseek-ai/dsh-mcp-client'
#       config: { serverName: mirroir, command: /Users/you/.local/bin/mirroir-mcp }
```

如果还有别的 mirroir 客户端在跑，插件面板会提示——连「另一份引擎安装」也能看出来，而引擎自己的锁
察觉不到它（面板为此会扫进程表，扫不到时回落到引擎的 run 锁）。

## 安全

- 手机是真的：消息会发出去、单会下、文件会删。技能与工具描述都要求模型先看屏、不可逆动作前先问人。
- 绝不要输入密码、PIN 或验证码；工具不会拦你，是说明在拦你。
- 除了本机 DSH web 服务，插件不引入任何网络面；面板路由只接受本机回环请求，也不渲染 HTML。
- 卸载插件会停掉引擎子进程，并移除工具、技能与路由。

## 架构

设计说明、引擎生命周期与回读算法见 [docs/zh/architecture.md](docs/zh/architecture.md)。

- `src/engine/`：引擎查找（自带副本优先）、NDJSON JSON-RPC 客户端、串行队列、懒启动、重启退避、
  取消时「毒化子进程」而不是重放动作。
- `src/tools/`：手写工具面、参数映射、屏幕 delta、工具定义。
- `src/plugin/`：行配置、审批守卫、技能手册、`doctor` 解析、面板路由、装配。
- `client/client.js`：插件页卡片。
- `src/dsh/contracts.ts`：本插件用到的宿主契约，按 DSH 0.2.2-rc.5 校对。插件**零运行时依赖**，
  所以 linked 安装不需要 `node_modules`。

## 开发

```sh
pnpm install
pnpm vendor:engine                          # 下载并校验钉住的引擎到 vendor/
pnpm typecheck && pnpm lint && pnpm test    # 或：pnpm check
pnpm build                                  # 产出 dist/（插件行加载的就是它）
pnpm check:engine                           # 离线校验 vendor/ 与 engine.pin.json 一致
pnpm sync:upstream                          # 从引擎刷新 docs/upstream-tools.json
pnpm e2e                                    # 对真实引擎的只读联调
```

`docs/upstream-tools.json` 是兼容基线：只要精选工具引用了基线里不存在的上游工具或参数，单元测试就失败——
上游漂移在 `pnpm test` 里暴露，而不是等到某次点击失灵。

`pnpm check:upstream` 探测已装引擎，工具增删、参数变化、required 变化、只读注解变化或引擎版本变化都会失败。
`.github/workflows/upstream.yml` 每周跑一次：上游发了新版本时，它会重新钉住 vendor、重生成基线，并开一个
PR 把漂移逐条列出来，而不是悄悄变红或悄悄变绿。另外，每次工具调用前都会先对照引擎自己的目录：旧引擎不认识
的参数会得到「更新插件」（自带副本）或「升级 mirroir-mcp」（你自己的那份）的提示，而不是一条似懂非懂的
上游报错。

## 目标（多目标）

引擎也能驱动 macOS 窗口。`iphone_target`（高级）可以列出并切换，但精选工具是 iPhone 形状的：目标不是 iPhone
时它们会以 `target-mismatch` 拒绝，`iphone_status` 会说明当前目标是哪一个，`iphone_raw` 仍可触达。
新引擎进程（崩溃重启、面板重启）会重新从 iPhone 开始。

## 已知限制

- 只支持 Apple Silicon 的 macOS：iPhone 镜像没有别的宿主，引擎是 arm64 构建，Intel Mac 不支持。
- 上游的探索流水线（`list_skills`、`generate_skill`、`classify_screen`、`calibrate_component`、编译回放）
  刻意不暴露：本插件用 DSH 技能替代。已有技能仓库仍可通过 `iphone_raw` 调用。
- 引擎行为（OCR 精度、settle 判定、键盘布局处理）属于上游二进制，本插件改不了。
- 插件更新替换引擎后，如果 macOS 记录的是引擎自身签名，可能会再要求一次屏幕录制授权；面板会说明要给谁。
- `iphone_clipboard` 需要两端开启 Handoff，并且会覆盖两边的剪贴板。
- 手机被占用或 Mac 锁屏时镜像会暂停；回包会说明，并让模型等用户处理，而不是反复重试。

## 许可

插件本身是 MIT。引擎是随包再分发的 `mirroir-mcp` 0.53.0 未修改副本，采用 Apache-2.0；许可全文在
`vendor/LICENSE.mirroir-mcp`，细节见 [THIRD_PARTY_NOTICES.zh.md](THIRD_PARTY_NOTICES.zh.md)。
