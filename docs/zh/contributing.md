# 参与开发

插件是三层结构套一个子进程；设计说明看[architecture.md](architecture.md)（中文版）。这一页是干活用的：
跑什么、东西放哪，以及两个要在多个文件里同时改版本号的工作流。

## 环境

Node.js 24 和 pnpm。运行时不安任何东西——插件零依赖，所以软链接进 profile 的 checkout 不需要
`node_modules` 就能激活。

```sh
pnpm install
pnpm vendor:engine   # 下载固定版本的引擎到 vendor/ 并校验
```

`vendor:engine` 第一次要联网。没跑过它的 checkout 也能用：插件会退回到 `~/.local/bin/mirroir-mcp` 或
`PATH`，`check:package` 对缺失的副本只记一条 note。

## 检查

| 命令                  | 覆盖什么                                                              |
| --------------------- | --------------------------------------------------------------------- |
| `pnpm check`          | 构建、类型检查、lint、单测，最后是 `check-package.mjs` 的包体形态检查 |
| `pnpm check:publish`  | 带引擎的 `check`；没有 `vendor/` 的包不可发布                         |
| `pnpm check:engine`   | 离线地把 `vendor/` 对着 `engine.pin.json` 再校验一遍                  |
| `pnpm check:upstream` | 用已装引擎重新探测，对着 `docs/upstream-tools.json` 比对              |
| `pnpm e2e`            | 对着真引擎跑只读调用（手机得处于镜像状态）                            |
| `pnpm format:check`   | 对 `.prettierignore` 之外的所有文件跑 prettier                        |

`check-package.mjs` 是管发布形态的那个脚本：manifest 字段、文件清单、`en.json` 与 `zh.json` 的键一致、
每个 locale 指定的详情文档、图标、bundle patch、内置引擎，以及 README 必须保留的几个短语（某个工具名、引擎
名、patch 文件、Apple Silicon）。它失败时会直接说出读的是哪个文件。

## 目录

| 路径          | 放什么                                                      |
| ------------- | ----------------------------------------------------------- |
| `src/engine/` | 子进程：二进制查找、NDJSON JSON-RPC、重启、结果与错误形状   |
| `src/tools/`  | 工具定义、精选核心集、高级集、读屏回传与目标守卫            |
| `src/plugin/` | 激活、配置解析与设置写入、审批、技能手册、面板路由与 doctor |
| `client/`     | 插件卡片的浏览器端 bundle                                   |
| `locale/`     | `en.json` 与 `zh.json`，两个文件的键必须完全一致            |
| `docs/`       | 架构与本页，各自带一份中文版放在 `docs/zh/` 下              |
| `scripts/`    | vendoring、上游同步、包体检查、真机 e2e                     |

## 引擎的固定

`mirroir-mcp` 是再分发，不是在这里开发的。三个文件必须互相一致：

- `engine.pin.json` —— release tag、tarball URL、tarball 摘要、要抽取的成员、二进制的摘要与大小、
  Apache-2.0 文本的位置。
- `vendor/engine.json` —— 由 `vendor:engine` 写出，面板读它来显示当前用的是哪个引擎。
- `THIRD_PARTY_NOTICES.md` —— 再分发的版本号与二进制摘要，中英两份都要有。

升级引擎的步骤：改 pin → `pnpm vendor:engine` → `pnpm sync:upstream` 让 `docs/upstream-tools.json`
跟上新目录 → `pnpm check:publish`。第三方声明、README 的引擎徽章和 `BUNDLED_VERSION` 常量是手写版本号
的地方；跑偏了会被测试或每周的 `upstream.yml` 抓到。

二进制本身永不进仓库：`.gitignore` 把 `vendor/` 挡在外面，发布工作流在打包前现拉并断言它进了 tarball。

## 发布

`publish.yml` 在每次 push 到 `main` 时运行，也可以从 `main` 手动 dispatch；第一步拒绝任何其他 ref，
因为这个 job 手里的 token 能写 Release。npm 侧走绑定到本仓库与该文件名的 trusted publisher，所以仓库里
没有 token。当 `package.json` 的版本还不在 registry 上时它才发布，并拒绝占位版本用的 `0.0.0-*` 区间。

同一个 job 接着给该版本打 tag、发 GitHub Release：

- tag 与标题是 `v<version>`，notes 由上一次 release 之后合并的 PR 自动生成；
- tag 通过 Git References API 创建，指向 npm 为该版本记录的提交（`gitHead`）；刚发完包时 registry 还没
  吐出这个字段，退回用工作流自己的提交；
- 带后缀的版本（如 `0.8.0-rc.1`）标成 prerelease。

tag 刻意不走 `gh release create --target`：当被 tagging 的提交里 `.github/workflows/` 与默认分支末端不一致
时，Releases API 会索要 `workflows` scope，而 `GITHUB_TOKEN` 拿不到它（只有 PAT 和 App token 有），于是回
`HTTP 403: Resource not accessible by integration`。走 API 建 ref 不是 receive-pack push，`contents: write`
就够，随后的 release 复用这个已存在的 tag。

这一步是幂等的，并且在 npm 上已经有该版本时也会跑：所以重跑工作流能补上漏掉的 tag 或 Release，而没改版本的
合并也会保证当前版本的 Release 存在。若 tag 已指向别的提交，则这次 run 直接失败，而不是重新打 tag。

仓库必须放行这个 job 要的写权限：**Settings → Actions → General → Workflow permissions** 要设成
"Read and write"。工作流里的 `permissions:` 只能收窄这个默认值，不能放宽；在 read 默认下，
`gh release create`、`git/refs` 这类写操作一律被拒成
`HTTP 403: Resource not accessible by integration`，文件里写什么权限都没用。重跑沿用它所重放的那次
run 的权限快照，所以改完设置只有下一次 push 到 `main` 才生效。

所以一次发布是：改 `package.json` 版本 → 合进 `main` → 盯一眼工作流。这次 run 会把该版本发到 npm，并在
GitHub 上发布 `v<version>`；两者都在时重跑什么都不会改。

## 文档与风格

- 文档先写英文，中文版保持同样的章节顺序：README 用 `README.zh.md`，其余放 `docs/zh/`。
- 工具描述、参数说明、回包文本是产品表面，不是文档：模型每次请求都会读到，所以要短，而且只有英文。中文
  属于给人看的那几层：`README.zh.md`、`docs/zh/`、`locale/` 和面板。
- prettier 覆盖 `.prettierignore` 之外的所有文件；`pnpm check` 是提交前的闸门。
