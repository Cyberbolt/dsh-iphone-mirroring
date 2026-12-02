# 架构

插件是在一个子进程之上的三层结构，每层只做一件事，只有最底层与原生引擎对话。

```text
DSH 宿主
└─ 插件行 `iphone-mirroring`          src/index.ts · src/plugin/apply.ts
   ├─ 工具（15 个，+9 个高级）          src/tools/specs.ts → build.ts
   ├─ 审批守卫                          src/plugin/approvals.ts   （tools/pre-execute）
   ├─ 目标守卫                          src/tools/target.ts
   ├─ 「允许粘贴」弹窗处理              src/tools/consent.ts
   ├─ 技能 `iphone-mirroring`          src/plugin/skill-manual.ts
   ├─ 面板路由 + doctor                 src/plugin/panel.ts · doctor.ts
   └─ Engine                            src/engine/engine.ts
      └─ McpStdioClient                 src/engine/client.ts （NDJSON JSON-RPC 2.0）
         └─ 拉起 `mirroir-mcp`（随包自带、懒启动、单子进程）
```

## 为什么是插件行，而不是 MCP 服务

`mcp-mirroir` 那行本来就能驱动同一个引擎，所以插件得自己有价值。它买到四件 MCP 行做不到的事：

|                | MCP 行                                | 插件行                                                             |
| -------------- | ------------------------------------- | ------------------------------------------------------------------ |
| 每次请求工具数 | 45                                    | 15（`advancedTools` 再开 9 个），schema ≈2.9k tokens 而不是 ≈11.5k |
| 命名与描述     | `mcp__mirroir__describe_screen`，英文 | `iphone_screen`，英文或中文（`language`）                          |
| 风险闸门       | 只有上游 `permissions.json`           | 另有按工具类别区分的 DSH 审批（`ask`/`never`，有审计）             |
| 动作之后       | 还得再读一次屏                        | 回包带 `<surface>`：当前屏幕、新增、消失                           |

数字是在 `mirroir-mcp 0.53.0` 上对两侧同口径测的（名字 + 描述 + 参数 schema，按 4 字符/token 折算）；
`src/tools/specs.test.ts` 断言了这份预算，所以它不会悄悄漂移。精选工具面正是模型操作一台手机所需要的那部分，
其余仍可通过 `iphone_raw` 触达。这段推理是写给维护者的——README 只讲好处，不做对比。

## 为什么引擎是一个自带的子进程

`mirroir-mcp` 负责屏幕捕获、Vision OCR、基于辅助功能的输入与设备行为。把这层改用 TypeScript 重写，等于自己
承担 TCC 重新授权和每一处 OCR 判定，所以插件保留它作为子进程，只跟它说线协议。

而且它**随包分发**：`vendor/mirroir-mcp` 是钉住版本的上游发布未修改副本（`src/engine/bundled.ts`、
`engine.pin.json`）。插件曾经只去找已装二进制，理由是「打进包里的一份副本需要重新授权」。这条理由两处都不
成立：macOS 把屏幕录制/辅助功能授给拉起引擎的那个 app（DeepSeek Harness），不是授给二进制路径；而这个二进制
本身是 ad-hoc/linker-signed、`TeamIdentifier=not set`，压根没有可迁移的签名身份。真正的代价是再分发责任、
跟版节奏和 tarball 里多出的约 3 MB：第一条由 `THIRD_PARTY_NOTICES.zh.md` 承担，第二条由
`scripts/vendor-engine.mjs` 与 `engine.pin.json` 承担，第三条就是体积本身。

自带换来的是：一步安装、工具面真正验证过的那个版本、离线可用。而它不能换掉的：**用你自己引擎的权利**——
显式的 `bin` / `MIRROIR_BIN` / `DSH_MIRROIR_BIN` 依然优先（写错也照样报错，不会悄悄回落）。插件自身只支持
Apple Silicon 的 Mac（`src/engine/platform.ts`）：`hostSupport()` 决定是否注册工具，其它宿主上面板会说明
要求，`package.json` 的 `os: darwin` / `cpu: arm64` 让 npm 在 Intel 上直接拒绝安装。

MCP 在这里没有值得另造的非 MCP 传输：插件直接用二进制本来就提供的 stdio JSON-RPC，并且永远不传
`--yolo`，因此上游 `permissions.json` 继续生效。

## 引擎生命周期

- **懒启动**：激活时什么都不起。第一次工具调用才拉子进程、探 `--version`、完成 MCP 握手
  （`initialize` → `notifications/initialized`）。
- **串行**：子进程前只有一个队列。手机只有一个焦点，并发调用会让两个动作互相穿插；排队中被取消的调用
  根本不会碰引擎。
- **取消即毒化子进程**：超时或被 abort 时先发 `notifications/cancelled`，短暂宽限后杀掉进程，下次调用
  重新拉起。重放一个已经发出去一半的动作，比多付一次重启的代价更糟。
- **退避重启**：崩溃的子进程按需替换（0.5s、1s、2s… 上限 30s）。一分钟内失败**启动**超过 `maxRestarts`
  次就进入 `crash-loop`：不再自动重试，改由面板的「重启引擎」放行。
- **显式路径优先且权威**：`bin` / `MIRROIR_BIN` / `DSH_MIRROIR_BIN` 写错时报出该路径，而不是悄悄换成
  另一个二进制。其余情况依次回落到自带副本、`~/.local/bin`、`PATH`（`src/engine/bin.ts`）。

## 自带引擎

`vendor/` 里放三样东西：二进制、`engine.json`（面板读的清单：版本、摘要、字节数、来源 URL、许可）和上游
`LICENSE`。只有许可正文进 git；二进制与清单由 `pnpm vendor:engine` 按 `engine.pin.json` 生成。

| 环节                             | 它保证什么                                                             |
| -------------------------------- | ---------------------------------------------------------------------- |
| `engine.pin.json`                | release、资产、tarball SHA-256、二进制 SHA-256、许可都在 review 里钉住 |
| `scripts/vendor-engine.mjs`      | 落盘前同时对上钉住值**和** release 的 `SHA256SUMS`                     |
| `check-package --require-vendor` | 少了引擎的包发不出去                                                   |
| `prepack`                        | 每次打包都做同一份校验；命中缓存时不联网                               |
| 面板                             | 正在使用那份的版本、摘要、来源 URL；不可用时说明原因                   |
| `test/engine-pin.test.ts`        | `BUNDLED_VERSION` = pin 版本 = 生成目录基线时用的版本                  |

解析细节（[src/engine/bundled.ts](../../src/engine/bundled.ts)）：副本缺失、字节数与清单不符、没有执行位
（包管理器允许时用 `chmod 755` 自愈）、或不是本平台构建，都算「不可用」。但真正决定跑不跑的是宿主门禁：
不是 Apple Silicon 的 Mac 上插件不注册任何工具，查找链根本不会被用到。这里永不抛错——它跑在启动路径
上，坏掉的 vendor 目录必须变成面板能解释的状态。

**引擎不会自己升级。** `mirroir-mcp update` 按二进制自身路径推断安装渠道（`/Cellar/…`、
`/node_modules/mirroir-mcp/…`、`/Claude Extensions/…`），`vendor/` 匹配不上任何一种，命令会直接拒绝。而有
新版本时 `doctor` 仍然会打印「run `mirroir-mcp update`」，所以 `adaptDoctorForBundled` 把那一行改写成
「更新插件」，并补一句「引擎随插件替换」（`src/plugin/doctor.ts`）；面板自己那张卡片说的是同一件事。

## 工具面

每个工具都在 `src/tools/specs.ts` 里手写：名字、双语描述、参数 schema、调用哪个上游工具、参数怎么映射、
审批等级、回读模式。

`src/tools/build.ts` 用同一套执行流程服务所有工具：

1. 校验并映射参数（`spec.build`），畸形调用永远到不了手机；
2. 用已装引擎自己的目录预检这次调用（见下）；
3. 目标不是 iPhone 时，精选工具直接拒绝；
4. 需要 delta 时先读一次屏（给了 `expect` 就跳过，因为上游已经在等目标出现）；
5. 调用上游工具；
6. 再读一次屏，追加 `<surface>`；
7. 记录这次成功调用留下的活动目标；
8. 第一个 image block 经 `ctx.attachments` 落盘，返回 `{ text, image? }`；其中 `image` 是服务返回的
   持久引用对象 `ImageAttachmentRef`（`attachmentId`、`mediaType`、`bytes`、`width`、`height`）。
   宿主会先用声明的 output schema 校验这个值，再把同一个对象放进 `image` 内容块。

### 目录预检

每次调用前都会查 `engine.catalog()`（每个子进程一次 `tools/list`，客户端缓存）：工具必须存在，每个参数名
必须出现在该工具的 `inputSchema.properties` 里（`target` 是注册表层参数，永远放行）。于是新版本才有的参数
——`tap.index`、`expect_change`、`read_clipboard`、`scroll_to_top`——在旧引擎上会得到「升级 mirroir-mcp」，
而不是一条看不懂的上游报错。`iphone_raw` 同样受益：`args` 写错会被插件先拦住，工具没了会带着可用清单报错。

### 目标守卫

上游可以把引擎切到某个 macOS 窗口（`switch_target`）。精选工具是 iPhone 形状的，所以 `src/tools/target.ts`
记住插件自己切到过的目标：不是 iPhone 时用 `target-mismatch` 拒绝精选调用，只放行 `iphone_raw`、
`iphone_target` 和 `iphone_status`（后者会说明当前目标）。引擎进程换代时守卫自动复位：
`Engine.snapshot().generation` 每次成功启动 +1，每次调用都对照一次。

## 回读（surface）

`describe_screen` 返回 `- "设置" at (115, 218)` 这样的行。插件把这些行解析成元素文本、去重，再比较
动作前后两份列表：

```text
<surface>
Screen: 26 elements; new: 设置, 通用; gone: 相机, 照片.
Visible: 设置 · 通用 · 无线局域网 · …
</surface>
```

`delta` 前后都读，`after` 只读最终屏幕，`none` 只回引擎原文。`screenChars` 与 `deltaMax` 控制上限；
读屏失败只让这一段降级，不会改写动作本身的结果。

### 每次读屏都有状态

`describe_screen` 并不总返回元素列表：截图失败、文字识别没跑、画面是纯色过渡、镜像会话被暂停时，
引擎会改用一行标记说明。`classifyScreen` 把回包归成 `ok | blank | failed | paused`，回读按状态说话：

- 没答上或 `failed` —— 「Screen: could not be read …; the action's own result stands.」
- `blank` —— 「Screen: blank — the device is transitioning; read again once it has drawn.」
- `paused` —— 「Screen: iPhone Mirroring is paused; this frame shows the interruption, not the app.」

这几种都不输出差异。此前读屏失败会得到一个空元素列表，而集合差只能把它解释成「gone: 全部」——
等于告诉模型屏幕被清空了，其实是什么都没读到。

### 陈旧帧不等于「没变化」

镜像画面滞后于设备，动作刚做完就读，很容易读到动作前那一帧。因此事后读屏会等一个稳定帧
（`settle_ms: 300`）；一旦比对发现没有变化，再用更长的等待（700ms）重读一次，之后才敢在回包里说没变。
这次重读只在本来就「看起来没变化」的调用上花钱。

### OCR 抖动不算变化

同一张屏读两次，图标区和状态栏的文字会不一致。差异比较会忽略字母（含中日韩）少于两个的元素
（圆点、徽标、计数器、时钟），并把「一次编辑距离」之差的增删配对（如「淘寶」/「淘宝」），两边都不报。
代价是：真正只差一个字的改名会被当成没变——但 `Visible` 行仍会显示新文本。

### 翻页读取的行序到底是什么

`scroll: true` 像人一样读一整页：一屏一屏往下走，遇到的行都收进来。它回的行按 `y` 排序，而这个 `y` 是
**那一行被看到时所处视口内的**坐标，不是页面深度：两屏的坐标都落在同一个 0-766 区间里。于是第一屏和第二屏
的行互相穿插，整段读起来像两份文字被洗在一起。

看着像排版 bug，但排序修不好它——引擎本来就已经按 `y` 排过了。在真实微信文章上量过（`scroll_count=2`、
`total_offset=555`）：第一屏的行 y 从 127 到 681，第二屏的行 y 从 425 到 681，整份列表按 y 升序排列。
插件照原样把行交出去，并在措辞上讲清这个顺序意味着什么：一堆句子，不是连贯文章。

插件真正改变的是留给页面的长度：页面读用 `READ_LIMIT`（12,000 字符），不再是随手一瞥的 4,000——按原来
的上限，一篇文章在开头之后就被截断，模型只好去追那些其实已经到手的文字。

阅读顺序来自读的单位，而不是列表本身：一次 `describe_screen` 就是一个视口，自上而下，滚动之后依然成立。
长文章就是"读一屏、滑一屏、再读一屏"。

### 做不到的手势，会告诉你哪个做得到

有些失败，原因和下一步都是确定的。滑动就是拖动，内容跟着拖动以约 140 点/秒移动，所以慢滑一次只走三分之一
屏，网页视图还可能完全不理会；`to_top` 靠点状态栏跳顶，这要应用主动支持，微信并不支持；`iphone_launch` 会
粘贴 Mac 键盘上打不出的名字，而粘贴失败时应用往往就在屏幕上。这几种回包都以「该用哪个」收尾，于是一次失败
不会变成围绕一个永远落不下来的手势继续搭计划。

其中三种不只是在文字里说明，而是直接替用户重试——重试的正是用户要的那个动作：

- **点在图标名字上。** iOS 把控件画在名字上方，名字本身不响应。当一次按文字的点击确认匹配却什么都没改变，
  且这个名字所在的整行看起来是一排控件（同一行上三个以上短名字，与引擎自己判断图标行的标准一致）时，插件
  会往名字上方 30 点再点一次，并说明这次有没有让屏幕变化。菜单项和正文里的词与散文同行，所以永远不会被挪动。
- **启动时粘贴没落上。** 插件自己读屏，在应用已经画出来的地方（Spotlight 建议、主屏图标）点它；只有在屏幕上
  根本找不到这个应用时，才报告粘贴失败。
- **`to_top` 的状态栏点击被忽略。** 引擎仍会答「At the top」。插件从引擎自己的方向报告里取窗口尺寸，自己
  一屏一屏往上滚，直到内容不再移动，然后说明到底滚到了哪里。

### 实测：同一篇文章，三次运行

同一个请求——"打开微信，进公众号，读它现在推送的第一篇文章，告诉我讲了什么"——交给一个没有任何其他上下文的
全新 agent，改前改后各跑一次：

| 运行                      | 工具调用 | 耗时            | 结果                                                               |
| ------------------------- | -------- | --------------- | ------------------------------------------------------------------ |
| 改前                      | 41       | 11 分钟，被中断 | 没读出来：对着已经到底的页面滑了 8 次，最后退化成手动操作 Mac 窗口 |
| 只放宽读屏上限 + 改写指引 | 17       | 6 分钟          | 读出来了，其中 4 次花在进入微信                                    |
| 加上三处自动重试          | 10       | 2.5 分钟        | 读出来了；启动那一步一次自愈，没有再重复做不到的手势               |

最后一次运行自己的吐槽值得记下：公众号页面上 OCR 把顶部的"常看"账号横条和下面卡片的时间混在一起，光看文字
分不清那句"2 小时前"属于哪张卡片，它补了一张 `iphone_screenshot` 才定下来。文字识别是剩下的毛边，而截图正是
这个插件一直指向的答案。

## 审批

插件自己不弹窗：对配置判定为高危的调用，它向 `tools/pre-execute` 回答 `{ kind: 'ask' }`，由宿主套用会话
策略（`ask` → 交给配置的答案器，没有答案器就 fail-closed；`never` → 确定性拒绝），审计一次问答，并渲染
提示。`approvals: sensitive | all | none` 决定哪些工具要问；只读工具永远不问。

| `approvals`         | 会询问                                                                                                                             |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `sensitive`（默认） | `iphone_run`、`iphone_raw`（任何会改手机的动作）、`iphone_app` 的 reset/restart、`iphone_record`、目标切换、网络切换、手势、写备注 |
| `all`               | 所有会改动手机的动作                                                                                                               |
| `none`              | 都不问，只保留引擎自己的 `permissions.json`                                                                                        |

一个 spec 可以按动作临时改等级（`resolveApproval`）：`iphone_app` 的 `reset`/`restart` 要问，切换器不问；
`iphone_target` 的 `switch` 要问，`list` 不问。`iphone_raw` 则由引擎自己的 `annotations.readOnlyHint` 决定：
只读的上游工具永远不问，所以用 raw 探索不会每次都弹窗。录制是刻意的例外——上游把它标成只读（确实不动手机），
但它会在 Mac 上写 `.mov`，所以 `start_recording`/`stop_recording` 一律要问。目录读不到时 fail-closed（询问）。

插件永远不传 `--dangerously-skip-permissions`/`--yolo`；上游的 `deny`、`blockedApps`、`perApp`、`driving`
规则继续生效。

## 两个客户端，一台手机

引擎的并发警告只针对**同一个二进制路径**：只有另一个进程跑同一路径时才会在 stderr 上报「another process
runs」。自带引擎让跨路径变成常态：自带副本和用户 Homebrew 装的那份是两条路径，两边的警告都看不见对方，于是
两个写手都能驱动手机。所以 `src/plugin/peers.ts` 改为读进程表：`/bin/ps -axo pid=,command=`，留下 argv[0]
是 `mirroir-mcp`（或它的别名 `mirroir`）的行，去掉一次性的 `doctor`/`update`，去掉本插件自己的子进程
（pid 在引擎快照里），再把对端路径和我们的比一下，区分「同一份安装」和「另一份安装」。两级诚实的回落：`ps`
拉不起来时（沙箱宿主会直接 EPERM），改扫引擎自己的 run 锁（`~/.mirroir-mcp/run/<pid>`，上游在隔离副本时才会
写），那只会看见更少的 peer；两边都读不到就报「没有 peer」。这里误报比漏报更糟——它只喂给面板一条提示，不是
锁。结果缓存一分钟，因为卡片每 5 秒轮询一次。

## 面板与信任边界

`webServer.register({ kind: 'exact', path: '/dsh-iphone-mirroring/panel', handler })` 为插件卡片提供
JSON。处理器只接受本机回环连接 + 回环 `Host`，跨站 `Origin` 一律拒绝；POST 必须是 4 KiB 以内的 JSON。
动作只有四个：跑 `doctor`、探连接、重启引擎、复制安装命令。返回状态在引擎自报之外，多了自带引擎的状态与
peer 扫描结果。

## 宿主契约

`src/dsh/contracts.ts` 镜像了插件用到的 DSH 形状（工具定义、`tools/pre-execute`、附件、技能、web 路由、
`ctx.effect`/`inject`/`get`/`on`），按 DSH 0.2.2-rc.5 校对。把这些契约放在本地，是插件「零运行时依赖」的
代价与前提：linked 安装不需要 `node_modules` 就能跑。

## 漂移

`docs/upstream-tools.json` 由 `scripts/sync-upstream.mjs` 从真实引擎生成（用一次性的临时 `HOME` 跑，
其中的 `permissions.json` 放行所有工具，这样目录不会被开发者本机的权限文件塑形）。文件记录工具名、参数、
required、只读注解和描述长度。精选工具引用了基线里没有的工具或参数，`pnpm test` 就失败；
`pnpm check:upstream` 重新探测已装引擎，工具增删、参数/required/注解/引擎版本变化都会失败。

基线的 `server.version` 必须等于 `engine.pin.json` 的 `version` 与 `BUNDLED_VERSION`
（`test/engine-pin.test.ts`、`scripts/check-package.mjs`），这样「验证过」不会悄悄指两个不同引擎。
`.github/workflows/upstream.yml` 每周在 arm64 runner 上跑：上游发了新版本时重新钉住
（`vendor-engine.mjs --bump`）、重生成基线，并开一个 PR 把漂移列出来——是 review 过的提交，而不是一次变红
或一次安静的绿。

## 换引擎

工具层依赖的是 `Engine` 门面而不是 MCP：`call`、`catalog`、`health`、`snapshot`、`restart`、`close`。
将来换成 `HttpEngine`（二进制 `serve` 模式 + bearer token）或原生实现，只需要替换 `McpStdioClient`，
工具面、审批、技能和面板都不用动。
