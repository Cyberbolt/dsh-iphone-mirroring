# dsh-iphone-mirroring

一个 DeepSeek Harness 插件：通过 macOS **iPhone 镜像**操作真实 iPhone——看屏、按文字点按、输入、滑动、
打开应用，并告诉你屏幕上变了什么；高风险动作可走 DSH 审批，截图以图片返回，插件页里有健康面板。

[English](README.md) | 中文

```text
DSH  ─┬─ iphone_* 工具（13 个）        ← 本插件：工具面、审批、技能、面板
      └─ Engine（stdio JSON-RPC）──► mirroir-mcp（Swift，单独安装）
                                        └─ ScreenCaptureKit · Vision OCR · 辅助功能 · CGEvent
```

插件**不打包**原生引擎：它去拉起你已装好的 `mirroir-mcp`，这样 macOS 权限（屏幕录制、辅助功能）
仍然属于运行它的那个程序，不需要重新授权。

## 为什么不直接用 MCP 行

|                  | mirroir MCP 行                        | 本插件                                                 |
| ---------------- | ------------------------------------- | ------------------------------------------------------ |
| 每次请求的工具数 | 43                                    | 13                                                     |
| 工具 schema 开销 | 47,015 字符 ≈ **11.7k tokens**        | 8,385 字符 ≈ **2.1k tokens**                           |
| 工具命名/描述    | `mcp__mirroir__describe_screen`，英文 | `iphone_screen`，英文或中文（`language`）              |
| 危险动作         | 只有上游 `permissions.json`           | 另有 DSH 审批（`ask`/`never`，有审计）                 |
| 动作之后         | 还得再读一次屏                        | 回包带 `<surface>`：当前屏幕、新增、消失               |
| 面板             | 单独的 MCP 面板                       | 插件卡：程序路径、引擎状态、`mirroir-mcp doctor`、重启 |
| 技能             | 只有上游手册                          | 通过 `ctx.skills` 注册的 `iphone-mirroring` 技能       |

数字来自 `mirroir-mcp 0.52.0`；schema 预算是单元测试断言的，不会悄悄漂移。

## 环境要求

- macOS 15+，且 iPhone 镜像已连接（系统设置 → 桌面与程序坞 → iPhone 镜像）
- [`mirroir-mcp`](https://github.com/jfarcand/mirroir-mcp) ≥ 0.52.0：
  `brew install jfarcand/tap/mirroir-mcp` 或 `npm install -g mirroir-mcp`
- 给运行引擎的程序（DeepSeek Harness 或你的终端）授予屏幕录制与辅助功能权限；
  `mirroir-mcp doctor` 会逐行说明缺什么、怎么补
- DSH 0.2.2-rc.5 或兼容版本

## 安装

1. 先装引擎（见上），跑一次 `mirroir-mcp doctor`，直到每项都通过。
2. 安装本插件：**插件 → 添加插件**选包名/目录，或 `dsh plugin install dsh-iphone-mirroring`；
   出现名为 `iphone-mirroring` 的插件行。
3. 打开插件页：卡片会显示找到的引擎路径，并可运行健康检查。

插件行按默认配置插入；想改哪一项，就在 profile 的 `cordis.patch.yml` 里用同一个 `id` 覆盖。

## 工具

| 工具                          | 作用                                                           |
| ----------------------------- | -------------------------------------------------------------- |
| `iphone_status`               | 连接状态；`deep: true` 跑完整自检                              |
| `iphone_screen`               | 屏幕文本 + 点击坐标（`query`、`scroll`、`text_only`、`image`） |
| `iphone_screenshot`           | 屏幕截图（`region`、`scale`）                                  |
| `iphone_tap`                  | 按文字（OCR 匹配）或坐标点按，回报屏幕变化                     |
| `iphone_type`                 | 往已聚焦输入框输入（`clear`、`keyboard_layout`）               |
| `iphone_key`                  | 回车/esc/tab/删除/方向键或单字符，可带修饰键                   |
| `iphone_swipe`                | 两点之间滑动                                                   |
| `iphone_scroll_to`            | 滚到某个文字出现                                               |
| `iphone_home` / `iphone_back` | 回主屏 / 点返回箭头                                            |
| `iphone_launch`               | 按名字打开应用，或在 Safari 打开链接                           |
| `iphone_run`                  | 一次跑完多步流程                                               |
| `iphone_raw`                  | 逃生口：按名字调用任意底层工具，按已装引擎校验                 |

`advancedTools: true` 额外注册 `iphone_gesture`（长按、双击、拖拽、捏合、旋转）、`iphone_notes`、
`iphone_listen`、`iphone_network`。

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

## 审批

动作按类别通过 `tools/pre-execute` 瀑布回答，因此会话策略生效：`ask` 弹提示（没有答案器时 fail-closed），
`never` 直接拒绝，两种结果都由宿主审计。

| `approvals`         | 会询问                                                           |
| ------------------- | ---------------------------------------------------------------- |
| `sensitive`（默认） | `iphone_run`、`iphone_raw`（非只读目标）、网络切换、手势、写备注 |
| `all`               | 所有会改动手机的动作                                             |
| `none`              | 都不问，只保留引擎自己的 `permissions.json`                      |

插件永远不传 `--dangerously-skip-permissions`/`--yolo`；上游的 `deny`、`blockedApps`、`perApp`、
`driving` 规则继续生效。

## 配置

| 键               | 默认        | 含义                                      |
| ---------------- | ----------- | ----------------------------------------- |
| `bin`            | —           | `mirroir-mcp` 的绝对路径或命令名          |
| `language`       | `en`        | 工具描述语言：`en` / `zh`（注册时选一次） |
| `surface`        | `delta`     | 回读策略：`delta` / `after` / `none`      |
| `screenChars`    | `800`       | 可见文本行的上限                          |
| `deltaMax`       | `8`         | 增删条目的上限                            |
| `approvals`      | `sensitive` | `sensitive` / `all` / `none`              |
| `advancedTools`  | `false`     | 是否加 4 个高级工具                       |
| `timeoutMs`      | `120000`    | 单次上游调用                              |
| `startTimeoutMs` | `20000`     | 握手                                      |
| `maxRestarts`    | `3`         | 每分钟重启次数上限，超过就停下等面板重启  |

未知键只告警；非法值会让激活失败并列出合法值。

查找顺序：`bin` → `MIRROIR_BIN` → `DSH_MIRROIR_BIN` → `~/.local/bin/mirroir-mcp` → `PATH`。

## 取代 MCP 行

两套可以同时跑（引擎不是硬单实例），但两个写手会抢同一台手机，而且 schema 成本要付两份。插件验证可用后，
把 profile `cordis.patch.yml` 里的 `mcp-mirroir` insert 注释掉：

```yaml
# - insert:
#     - id: mcp-mirroir
#       name: '@deepseek-ai/dsh-mcp-client'
#       config: { serverName: mirroir, command: /Users/you/.local/bin/mirroir-mcp }
```

如果还有别的 mirroir 客户端在跑，插件面板会提示。

## 安全

- 手机是真的：消息会发出去、单会下、文件会删。技能与工具描述都要求模型先看屏、不可逆动作前先问人。
- 绝不要输入密码、PIN 或验证码；工具不会拦你，是说明在拦你。
- 除了本机 DSH web 服务，插件不引入任何网络面；面板路由只接受本机回环请求，也不渲染 HTML。
- 卸载插件会停掉引擎子进程，并移除工具、技能与路由。

## 架构

设计说明、引擎生命周期与回读算法见 [docs/zh/architecture.md](docs/zh/architecture.md)。

- `src/engine/`：NDJSON JSON-RPC 客户端、串行队列、懒启动、重启退避、取消时「毒化子进程」而不是重放动作。
- `src/tools/`：手写工具面、参数映射、屏幕 delta、工具定义。
- `src/plugin/`：行配置、审批守卫、技能手册、`doctor` 解析、面板路由、装配。
- `client/client.js`：插件页卡片。
- `src/dsh/contracts.ts`：本插件用到的宿主契约，按 DSH 0.2.2-rc.5 校对。插件**零运行时依赖**，
  所以 linked 安装不需要 `node_modules`。

## 开发

```sh
pnpm install
pnpm typecheck && pnpm lint && pnpm test    # 或：pnpm check
pnpm build                                  # 产出 dist/（插件行加载的就是它）
pnpm sync:upstream                          # 从引擎刷新 docs/upstream-tools.json
pnpm e2e                                    # 对真实引擎的只读联调
```

`docs/upstream-tools.json` 是兼容基线：只要精选工具引用了基线里不存在的上游工具或参数，单元测试就失败——
上游漂移在 `pnpm test` 里暴露，而不是等到某次点击失灵。

## 已知限制

- 只支持 macOS（iPhone 镜像没有别的宿主）。
- 引擎行为（OCR 精度、settle 判定、键盘布局处理）属于上游二进制，本插件改不了。
- 换二进制路径可能需要重新授予 macOS 权限；面板会说明原因。
- 手机被占用或 Mac 锁屏时镜像会暂停；回包会说明，并让模型等用户处理，而不是反复重试。

## 许可

MIT。引擎（`mirroir-mcp`）是独立的 Apache-2.0 项目，不随本插件分发；见
[THIRD_PARTY_NOTICES.zh.md](THIRD_PARTY_NOTICES.zh.md)。
