# 架构

插件是在一个子进程之上的三层结构，每层只做一件事，只有最底层与原生引擎对话。

```text
DSH 宿主
└─ 插件行 `iphone-mirroring`          src/index.ts · src/plugin/apply.ts
   ├─ 工具（15 个，+9 个高级）          src/tools/specs.ts → build.ts
   ├─ 审批守卫                          src/plugin/approvals.ts   （tools/pre-execute）
   ├─ 目标守卫                          src/tools/target.ts
   ├─ 技能 `iphone-mirroring`          src/plugin/skill-manual.ts
   ├─ 面板路由 + doctor                 src/plugin/panel.ts · doctor.ts
   └─ Engine                            src/engine/engine.ts
      └─ McpStdioClient                 src/engine/client.ts （NDJSON JSON-RPC 2.0）
         └─ 拉起 `mirroir-mcp`（懒启动、单子进程）
```

## 为什么引擎是独立进程

`mirroir-mcp` 是签过名的 Swift 可执行文件，它的 macOS 权限（屏幕录制、辅助功能）属于拉起它的那个 app。
把这一层在插件里重写，等于自己承担 TCC 重新授权、OCR 判定和设备行为。所以插件只**找到**已安装的二进制、
说它的线协议；换来的是：不打包二进制、不需要第二套发布流水线、用户既有的授权继续有效。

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
  另一个二进制（那会顺带把权限授权挪走）。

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

## 审批

插件自己不弹窗：对配置判定为高危的调用，它向 `tools/pre-execute` 回答 `{ kind: 'ask' }`，由宿主套用会话
策略（`ask` → 交给配置的答案器，没有答案器就 fail-closed；`never` → 确定性拒绝），审计一次问答，并渲染
提示。`approvals: sensitive | all | none` 决定哪些工具要问；只读工具永远不问。

一个 spec 可以按动作临时改等级（`resolveApproval`）：`iphone_app` 的 `reset`/`restart` 要问，切换器不问；
`iphone_target` 的 `switch` 要问，`list` 不问。`iphone_raw` 则由引擎自己的 `annotations.readOnlyHint` 决定：
只读的上游工具永远不问，所以用 raw 探索不会每次都弹窗。录制是刻意的例外——上游把它标成只读（确实不动手机），
但它会在 Mac 上写 `.mov`，所以 `start_recording`/`stop_recording` 一律要问。目录读不到时 fail-closed（询问）。

## 面板与信任边界

`webServer.register({ kind: 'exact', path: '/dsh-iphone-mirroring/panel', handler })` 为插件卡片提供
JSON。处理器只接受本机回环连接 + 回环 `Host`，跨站 `Origin` 一律拒绝；POST 必须是 4 KiB 以内的 JSON。
动作只有四个：跑 `doctor`、探连接、重启引擎、复制安装命令。

## 宿主契约

`src/dsh/contracts.ts` 镜像了插件用到的 DSH 形状（工具定义、`tools/pre-execute`、附件、技能、web 路由、
`ctx.effect`/`inject`/`get`/`on`），按 DSH 0.2.2-rc.5 校对。把这些契约放在本地，是插件「零运行时依赖」的
代价与前提：linked 安装不需要 `node_modules` 就能跑。

## 漂移

`docs/upstream-tools.json` 由 `scripts/sync-upstream.mjs` 从真实引擎生成（用一次性的临时 `HOME` 跑，
其中的 `permissions.json` 放行所有工具，这样目录不会被开发者本机的权限文件塑形）。文件记录工具名、参数、
required、只读注解和描述长度。精选工具引用了基线里没有的工具或参数，`pnpm test` 就失败；
`pnpm check:upstream` 重新探测已装引擎，工具增删、参数/required/注解/引擎版本变化都会失败；
`.github/workflows/upstream.yml` 每周对最新发布跑一次。

## 换引擎

工具层依赖的是 `Engine` 门面而不是 MCP：`call`、`catalog`、`health`、`snapshot`、`restart`、`close`。
将来换成 `HttpEngine`（二进制 `serve` 模式 + bearer token）或原生实现，只需要替换 `McpStdioClient`，
工具面、审批、技能和面板都不用动。
