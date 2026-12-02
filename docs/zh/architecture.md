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

### 翻页读取是怎么走出来的

引擎自己也能翻页（`describe_screen` 带 `scroll`），但它按屏幕顺序回报：第一屏的行和第二屏的行落在同一个
`y` 区间里，于是互相穿插，事后无法还原阅读顺序。在真实微信文章上量过（`scroll_count=2`、
`total_offset=555`）：第一屏的行 y 从 127 到 681，第二屏的行 y 从 425 到 681，整份列表按 y 升序——按
`y` 排序正是引擎已经做过的事，不存在可以据以排序的页面偏移。

所以 `scroll: true` 改由插件自己走，引擎的翻页留作退路（有些界面拖不动）：

1. 先向引擎要**一屏**带坐标的读屏。这一读本来就是这次调用要付的成本，走页因此不额外多付一次。
2. 插件拖过窗口的大部分高度，读下一屏，只保留上一屏没出现过的行。在微信文章上实测：从窗口 85% 拖到 12%
   （手指行程 559 点、400ms），页面移动了 476 点，占窗口 62%——随手拖 400 点只走 390 点（51%），而甩动那
   下会带上整个惯性。两屏故意重叠——重叠既保证没有任何一行
   掉在两次读之间，也是衔接的校验：若某屏与前一屏毫无共享文字，说明拖过了头、中间漏了内容，于是停止并在
   回包里明说接缝处可能缺行，而不是给出一份看着完整、其实有洞的页面。
3. 每一屏都丢掉状态栏。状态栏的时钟在两屏之间会变，会被当成"新内容"，既毁掉结束判断也毁掉重叠判断。
4. 每次拖动后的读屏要连续两次一致才采信。内容跟着拖动以约 140 点/秒移动，所以一次跨越大半个窗口的拖动，
   一秒后可能还在动；把滚动中的半帧拼进页面，比读慢一点更糟。
5. 一屏要被算数，页面必须**真的动了**：上一屏也有的某一行，现在得在更高的位置。判据不是「屏幕上有没有新
   东西」——轮播横幅、时钟、实时小组件都会在页面不动时自己变。Safari 上实测：横幅每读一次就换一条，只问
   「有没有新文字」的走页于是报了 `screens=3`，而页面一步都没离开顶部。
6. 走页有预算（40 秒），到点就带着已有的内容收工。工具自己的超时是 90 秒，实测 `max_scrolls: 8` 的一次
   走页撞上它，整个调用什么都没返回——已经付过钱的每一屏都随错误一起丢了。

第一次拖动什么都没动时，就没有可拼的接缝：改由引擎自己的翻页作答（同样限时 40 秒，它也一样慢）；引擎也
不行时，回包里就是这次调用已经付过的那一屏，并且用插件自己的格式写 `stopped=no-move`，短页因此不会被当成
「读被截断」。引擎的翻页还会按文本去重，而列表本来就重复（三个会话都显示 `16:37`），所以当它的答案里没有
这一屏之外的新文字时，回包直接给这一屏本身。回包正文是整页的文本，外加一行 `_meta:` 说明走了几屏、以及是调用方
给的上限还是预算结束了这次走页（`stopped=`）——短页和「读被截断」因此不会混为一谈。坐标是故意不给的：第一屏之后的每一屏都是在页面移动之后读的，那些行的坐标已经不存在了；要点击，就是「眼前这一屏」
的事，普通读一次就有。

页面读的上限是 `READ_LIMIT`（12,000 字符），不是随手一瞥的 4,000：按后者的上限，一篇文章在开头之后就被
截断，模型只好去追那些其实已经到手的文字。

### 一行里的东西，不只是一个元素

列表或收件箱会把账号名和收到时间画在同一行、同一个 `y` 上。元素清单把它摊平了：名字和时间变成四十条里的
两条，那句"2 小时前"属于哪张卡片就看不出来了。一次实测验收正为此多花了一张截图。

所以普通读屏保留引擎给的原始清单——坐标也在，因为点击要用它——并在下面补一段
`Lines that hold more than one thing`：每一行放了不止一个元素时，列出它的 `y` 和从左到右的内容。
`CHROME_MAX_Y_PT` 以上的行不算（状态栏是没人问的那一行）；而每行只有一个元素的屏幕（文章、对话框、
设置列表）什么都不补。

两个实测细节决定这一段可不可信。分行按距离合并，不是按 `floor(y / 8)` 分桶：一个会话的名字在 y=173、时间
在 y=170，取整后落进不同的桶——微信一屏里就这样漏掉五对真实的「名字+时间」。清单读的时候也不能沿用「同文本
去重」，因为同一段文字会出现在多行——两个会话都显示 "14:31"，去重后第二个就丢了时间。

网格里的一行也不算「一行一样东西」。主屏把四个应用画在同一个 `y`、同一个间距上，那些槽位是邻居，不是同一个
条目的组成部分；照行分组，报出来是十二行 OCR 碎片。所以间距均匀的行会被略过，整屏大多是网格时（主屏、
App 资源库）什么都不补。底部标签栏形状相同，而且引擎会自己报出来（提示里的 `Tab bar:`），所以那一行按
chrome 丢掉，而不是当成「一行放四个栏目」报上去。

### 做不到的手势，会告诉你哪个做得到

有些失败，原因和下一步都是确定的。滑动就是拖动，内容跟着拖动以约 140 点/秒移动，所以慢滑一次只走三分之一
屏，网页视图还可能完全不理会；`to_top` 靠点状态栏跳顶，这要应用主动支持，微信并不支持；`iphone_launch` 会
粘贴 Mac 键盘上打不出的名字，而粘贴失败时应用往往就在屏幕上。这几种回包都以「该用哪个」收尾，于是一次失败
不会变成围绕一个永远落不下来的手势继续搭计划。

其中三种不只是在文字里说明，而是直接替用户重试——重试的正是用户要的那个动作：

- **点在图标名字上。** iOS 把控件画在名字上方，名字本身不响应。当一次按文字的点击确认匹配却什么都没改变，
  且这个名字所在的整行看起来是一排控件（同一行上三个以上短名字，与引擎自己判断图标行的标准一致）时，插件
  会往名字上方 30 点再点一次，并说明这次有没有让屏幕变化。菜单项和正文里的词与散文同行，所以永远不会被挪动。
  这次重试在「没变化」以引擎**报错**的形式回来时同样会跑：`expect_change` 会把「屏幕前后一样」变成失败，
  而那恰恰是最需要重试的一次调用。实测：带 `expect_change` 点主屏文件夹的名字失败了，手动点那个坐标才打开。
- **URL 根本没进到地址栏。** `open_url` 在碰地址栏之前先用 Spotlight 启动 Safari，而那次查找用的是英文名
  "Safari"。把应用画成「Safari浏览器」的手机对此答不出东西，于是调用在输入 URL 之前就死了——实测：这台手机上
  每一次 `iphone_launch({ url })` 都这样失败，模型随后跑去主屏找一个 Spotlight 明明正显示着的应用。插件自己
  补上缺的那一步：把浏览器带到前台（屏幕上已有的那个标签，或 Spotlight 对输入名字的回答），直接点地址栏本身，键入 URL（纯 ASCII，所以是打字而不是粘贴），按 Return；只有当屏幕上出现
  这个页面自己的地址时，才把导航后留下的那一屏当作成功交出来。屏幕变了不等于页面载入了：实测有一次回包说 URL
  已打开，而浏览器停在 Google 搜索结果页。读屏还会等导航落定——按 Return 之后的第一帧仍是上一页（实测屏幕上
  还是 opencode 的控制台页，而地址栏已经写着 zh.wikipedia.org），所以交出去的那一屏必须「与按 Return 之前
  不同，并且随后不再变化」。地址栏按它画出来的位置去找——屏幕底部那一条，上面写着当前页面的域名（"opencode.ai"）或起始页的占位文字——
  因为 Cmd+L 根本到不了那里：在 iOS 26 的镜像会话上实测，Cmd+L 只回了 "pressed command+l"，键盘没弹、布局没变，
  之后敲的每一个字符都落进了空气。
  名字按前缀匹配，且**取最靠上的那一个**：实测在 Spotlight 里搜 "Safari"，应用本体是 y=189 的
  「Safari浏览器」，y=268 是 Siri 建议的「Safari」，再往下是两条 App Store 行（「App-Safari浏览器」）。按精确名
  匹配会挑中那条建议，于是调用落进了 App Store；排名第一的那个答案才是应用。而顶层命中响应的是它的
  **图标**：实测点那一条的名字打开了 App Store 的 Safari 商品页，点它上方 30 点的图标才打开 Safari，
  所以那里先试图标。
- **Spotlight 没能完成启动。** 可能是粘贴没落上，也可能是 Spotlight 答了别的东西（"Spotlight lists no app as
  its top result …… 可能未安装"——那是猜测不是事实：藏在文件夹里的应用 Spotlight 根本看不见）。插件读失败后
  留下的那一屏，在应用已经画出来的地方点它；只有屏幕上根本找不到时才报告失败。当挡住粘贴的是 iPhone
  自己的粘贴权限弹窗时，答完弹窗只是让文字落进了搜索框，应用仍停在搜索页没打开——一次实测调用报了
  「粘贴已落上」，而微信还差一次点击。所以这次调用自己把启动做完：先按 Return（引擎因为确认不了顶部结果
  而没按的那一下），再点粘贴出来的那条结果；两个都没让屏幕变化时，回包直说应用没打开，而不是让一次半成品
  调用看起来像完成了。点哪里由那一行决定：
  Spotlight 的结果行靠行内文字打开，主屏图标靠名字上方的控件；一行看不出是哪一种时，一下没动就再试另一个点
  ——多点一次，好过让模型去追一个其实就在屏幕上的图标。引擎自己的权限配置明确拒绝时不会这样绕：
  那是策略，不是没点中。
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
