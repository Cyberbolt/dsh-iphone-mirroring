# 架构

插件是在一个子进程之上的三层结构，每层只做一件事，只有最底层与原生引擎对话。

```text
DSH 宿主
└─ 插件行 `iphone-mirroring`          src/index.ts · src/plugin/apply.ts
   ├─ 工具（13 个，+4 个高级）          src/tools/specs.ts → build.ts
   ├─ 审批守卫                          src/plugin/approvals.ts   （tools/pre-execute）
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
2. 需要 delta 时先读一次屏（给了 `expect` 就跳过，因为上游已经在等目标出现）；
3. 调用上游工具；
4. 再读一次屏，追加 `<surface>`；
5. 第一个 image block 经 `ctx.attachments` 落盘，返回 `{ text, image? }`。

`iphone_raw` 在调用时解析上游工具名，并用引擎的 `tools/list` 校验：上游新增工具无需发版即可用，
上游删掉工具会带着可用清单报错，而不是丢一句 JSON-RPC 错误。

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

## 审批

插件自己不弹窗：对配置判定为高危的调用，它向 `tools/pre-execute` 回答 `{ kind: 'ask' }`，由宿主套用会话
策略（`ask` → 交给配置的答案器，没有答案器就 fail-closed；`never` → 确定性拒绝），审计一次问答，并渲染
提示。`approvals: sensitive | all | none` 决定哪些工具要问；只读工具永远不问。

## 面板与信任边界

`webServer.register({ kind: 'exact', path: '/dsh-iphone-mirroring/panel', handler })` 为插件卡片提供
JSON。处理器只接受本机回环连接 + 回环 `Host`，跨站 `Origin` 一律拒绝；POST 必须是 4 KiB 以内的 JSON。
动作只有四个：跑 `doctor`、探连接、重启引擎、复制安装命令。

## 宿主契约

`src/dsh/contracts.ts` 镜像了插件用到的 DSH 形状（工具定义、`tools/pre-execute`、附件、技能、web 路由、
`ctx.effect`/`inject`/`get`/`on`），按 DSH 0.2.2-rc.5 校对。把这些契约放在本地，是插件「零运行时依赖」的
代价与前提：linked 安装不需要 `node_modules` 就能跑。

## 换引擎

工具层依赖的是 `Engine` 门面而不是 MCP：`call`、`catalog`、`health`、`snapshot`、`restart`、`close`。
将来换成 `HttpEngine`（二进制 `serve` 模式 + bearer token）或原生实现，只需要替换 `McpStdioClient`，
工具面、审批、技能和面板都不用动。
