# PR 追踪插件（dsh-pr-tracker）使用说明

> 一句话：**在 DeepSeek Harness 左侧栏里自动追踪你用 AI 创建的 GitCode PR，定时刷新 PR 状态、流水线和 AI 检视意见，并帮你把需要修改的意见找出来、发起本地修复。**

---

## 1. 先看流程图

> 如果当前 Markdown 预览器不支持 Mermaid 流程图，可以直接看流程图下方的“文字版流程”和说明。

### 1.1 整体工作流程

```mermaid
flowchart TD
    A["在 DSH 中执行<br/>gitcode pr create ..."] --> B["监听工具结果和本地 Session 事件<br/>识别 PR 链接或 --json 中的 number"]
    M["列表页粘贴 PR 链接<br/>或输入 owner/repo#编号"] --> N["点击“手动添加”"]
    O["在其他窗口或网页创建 PR"] --> D["轮询发现当前账号的新 PR<br/>扫描已跟踪仓库及本地根目录下各仓库最近 30 个 open PR"]
    B --> P["登记到 PR 列表<br/>初始状态：开启"]
    D --> P
    N --> P
    P --> Q["定时轮询（默认 60 秒）<br/>或点击“刷新”"]
    Q --> R["调用 gitcode CLI<br/>刷新 PR 状态、流水线、检视意见"]
    R --> S["过滤并分类检视意见<br/>过滤总结类、✅ 未发现问题等非检视评论"]
    S --> T{"开启自动分析且<br/>该 PR 尚未自动分析过？"}
    T -->|是| U["在已注册 workspace 创建 Agent 会话<br/>准备工作区内的只读 analysis worktree"]
    T -->|否| V["详情页可手动点击<br/>“重新分析当前代码”"]
    U --> W["生成修复判定表<br/>更新“需修改/忽略”标记"]
    V --> W
    W --> X["飞书通知判断"]
    S --> Y["详情页选择“需修改”意见"]
    Y --> Z["点击“AI 修复所选（不提交）”"]
    Z --> Z1["复用最新分析/修复会话<br/>只改 fix worktree，不 commit / push / 评论"]
    X --> X1{"流水线是否失败？"}
    X1 -->|是| X2["单独发送流水线失败卡片"]
    X1 -->|否| X3["不发送流水线通知"]
    X --> X7{"GitCode mergeable 为 true（无冲突）<br/>流水线成功、检视意见全部解决<br/>无 AI 检视占位评论？"}
    X7 -->|是| X8["条件稳定 30 秒<br/>按 head 提交去重<br/>发送可合入卡片"]
    X7 -->|否| X9["不发送可合入通知"]
    X --> X4{"存在“需修改”意见<br/>且分析已完成？"}
    X4 -->|是| X5["单独发送检视意见卡片"]
    X4 -->|否| X6["不发送"]
```

**文字版流程**：

```text
创建 PR / 工具监听 / 轮询发现 / 手动添加
      ↓
登记到 PR 列表
      ↓
定时刷新：PR 状态 + 流水线 + 检视意见
      ↓
过滤、分类检视意见
      ↓
Agent 结合本地代码分析 → 生成修复判定表
      ↓
需要修改？→ 发起本地修复会话（不提交）
  流水线失败？→ 飞书失败卡片
  有需修改意见？→ 飞书检视意见卡片
  满足可合入条件且稳定 30 秒？→ 飞书可合入卡片（同一提交只发一次）
```

### 1.2 一次刷新发生了什么

```mermaid
sequenceDiagram
    participant U as 你
    participant P as PR 追踪插件
    participant G as gitcode CLI
    participant A as Agent 会话
    participant F as 飞书

    U->>P: 等待定时刷新 / 点击“刷新”
    loop 每个需要刷新的 PR
        P->>G: 查询 PR 详情
        P->>G: 查询流水线记录
        P->>G: 拉取检视意见
        G-->>P: PR 状态、流水线、检视意见
        P->>P: 分类并保存到本机 SQLite 数据库
        opt 开启了自动分析，且该 PR 尚未自动分析过
            P->>A: 用本地当前代码分析未解决 AI 意见
            A-->>P: 修复判定（需修复 / 无需修复 / 待确认）
            P->>P: 更新修复判定表
        end
        P->>F: 满足条件时发送飞书卡片
    end
    U->>P: 选择意见并点击“AI 修复所选（不提交）”
    P->>A: 创建本地会话并发送修复指令
```

---

## 2. 这个工具能做什么

- **自动发现 PR**：在 DSH 中执行 `gitcode pr create` 成功后立即登记。主监听使用 `tools/result`，同时监听 DSH 已提交的本地 `session/event` 工具调用/结果并按 callId 去重；即使插件在工具调用后、结果到达前重载，也能通过 `sourceEventSeqs` 找回原始命令。其他窗口或网页创建的 PR，由远端轮询按当前 GitCode 登录账号兜底补录。轮询范围包括已跟踪仓库、已注册 workspace 和 `localRepoRoot` 的直接子目录中具有 GitCode remote 的仓库，每仓检查最近 30 个 open PR；fork 工作流优先使用 `upstream` 主仓。只自动补录 open PR，不导入已合入或已关闭的历史 PR。支持普通输出和 `--json` 输出（JSON 中 `html_url` 为空也能识别 `number` 字段）。本地监听诊断写入 `data/listener.jsonl`。
- **手动添加 PR**：粘贴 PR 链接或输入 `owner/repo#编号`，立即刷新并加入列表。
- **定时刷新**：
  - PR 状态（开启 / 已合入 / 已关闭）
  - 流水线状态与每条流水线记录（按 `head_sha` 分组）
  - AI 检视意见
- **过滤无效检视意见**：不把总结类、评审说明、`✅ 未发现问题` 等当成真正的检视意见。
- **AI 修复判定表**：Agent 根据本地当前代码判断每条 AI 检视意见是否还需要修复，汇总成表格展示完整的依据与建议；判定与依据持久化保存，重新分析、拉取评论、失败或应用重启不会清空。只有 Agent 实际返回的意见才更新判定，已解决的评论仍保留原有判定并单独显示“是否已解决”。开启自动分析后，每个 PR 在首次出现未解决 AI 检视意见时最多自动分析一次；之后评论变化、新提交、失败或应用重启都不会再次自动触发，只有手动点击“重新分析当前代码”才会重新分析。
- **本地修复会话**：分析会话和修复会话都创建在已注册的 workspace 会话列表中；检视代码准备在 `workspace/.worktrees/` 下的独立 worktree 中。勾选“需修改”的检视意见后，优先复用最新分析会话（或已有修复会话）继续修改；**只改 fix worktree 中的文件，不提交、不推送、不回复评论**。
- **依赖按需安装**：analysis worktree 不安装依赖；fix worktree 默认 `on-demand`，仅当 Agent 确实需要构建/测试时，按 lockfile 在 fix worktree 内安装，不复制或链接本地仓库的 `node_modules`。
- **飞书通知**：流水线失败、存在“需修改”意见、PR 满足可合入条件时分别发送飞书卡片给当前飞书用户。可合入要求 GitCode `mergeable` 为 `true`（无冲突）、流水线成功、检视意见全部解决、没有 AI 检视占位评论，并且条件稳定至少 30 秒，按 head 提交去重。

---

## 3. 快速上手

### 3.1 确认前置条件

1. **GitCode CLI 已登录**：

   ```powershell
   gitcode auth status
   ```

   未登录时执行：

   ```powershell
   gitcode auth login
   ```

   也可以配置 Windows 用户级环境变量 `GC_TOKEN`。

2. **本地有对应的仓库目录**（用于 Agent 分析当前代码和本地修复）：

   - `localRepoRoot` 默认为空；未配置时插件不可用（不轮询、不自动记录 PR、操作按钮不可用）；
   - 请在列表页点击“配置”填写本地仓库根目录（必填），并按需调整目录模板和其他配置。

3. **飞书通知前置条件**（不使用通知可跳过）：

   ```powershell
   lark-cli auth status
   ```

   需要当前飞书用户身份可获取到 `openId`；插件会发送私聊消息给当前 `lark-cli` 登录的飞书用户（默认使用 bot 身份）。

4. **修复 skill 可用**：`gitcode-fix-ai-review-comments`（本地修复会话会使用它）。

### 3.2 安装插件

先在插件目录安装依赖并构建（要求 Node.js 22.13 或更高版本）：

```powershell
cd <dsh-pr-tracker 插件目录>
npm ci
npm run build
```

构建产物位于 `dist/`。随后在 DeepSeek Harness 中通过 `plugin_manager` 安装本地包：

```text
action = install_bundle
target = <dsh-pr-tracker 插件目录>
```

其中 `target` 填写 `dsh-pr-tracker` 插件所在目录。安装后刷新 DSH Web 页面，左侧栏会出现 **“PR 追踪”** 入口。

### 3.3 开始使用

1. 在 DSH 中正常创建 PR，例如：

   ```powershell
   gitcode pr create -R owner/repo --head fork-owner:branch --base main --title "..." --body-file body.md
   ```

   或者粘贴 PR 链接手动添加。

2. 打开左侧栏 **“PR 追踪”**。
3. 点击某条 PR 查看详情：流水线、Agent 修复建议、AI 检视意见。
4. 需要修复时，勾选/标记“需修改”，点击 **“AI 修复所选（不提交）”**。

---

## 4. 界面说明

### 4.1 列表页

顶部：

- **上次刷新时间**
- **配置**：修改本地仓库根目录、目录模板、轮询间隔、轮询时段、自动分析开关、分析模型、分析超时
- **刷新**：立即刷新所有 PR
- **手动添加**：输入 PR 链接或 `owner/repo#编号`

每条 PR 显示：

- 仓库名、PR 编号、标题
- 分支 → 目标分支、作者
- **PR 状态**：开启 / 已合入 / 已关闭
- **流水线状态**：通过 / 失败 / 运行中 / 已取消 / 已跳过 / 无
- **可合入**（GitCode `mergeable` 为 `true`、流水线成功、检视意见全部解决、无 AI 检视占位评论，且条件稳定至少 30 秒时显示）
- **AI 检视中**：AI 检视占位评论“🤖 AI 代码检视正在进行中，请稍候…”仍在时显示；此期间不会发送可合入通知和检视意见通知
- **需修改 N**：需修改的 AI 检视意见数量
- **+N 新增**：新增且需修改的意见数量
- **Agent 分析中**：分析任务运行中
- **有错误 / 通知发送失败**提示
- **复制链接**、**删除**按钮（删除记录会清理插件管理的干净 worktree；有未提交修改的目录和含独立提交的修复分支会保留）

### 4.2 详情页

从上到下通常包括：

1. **基本信息**：标题、状态、分支/目标分支、作者、会话 workspace、本地仓库目录、analysis/fix worktree 路径、修复分支、评论文件、评论拉取时间；analysis/fix worktree 行提供“删除分析目录”或“删除修复目录和分支”按钮
2. **操作按钮**：拉取检视意见、复制链接、打开 GitCode、AI 修复所选（不提交）等
3. **流水线记录**：
   - 按 `head_sha` 分组
   - 下拉选择提交，显示 SHA 前 8 位
   - 默认显示最新一组
4. **Agent 修复建议**：
   - 总体结论
   - **AI 检视意见修复判定表**：检视意见、文件位置、修复判定、依据与建议、是否已解决
   - 依据与建议在判定后持续展示且不截断；平台解决状态变化或重新分析时，列出的 Agent 判定不会被平台状态替换
   - 可点击 **“重新分析当前代码”**
5. **AI 检视意见**：
   - 默认只显示真正的检视意见，可勾选“显示全部评论（含非 AI）”
   - 每条可标记 **“需修改”** 或 **“忽略”**
   - 已解决的评论显示 **“已解决”**，不会自动标为需修改
6. **飞书通知状态**：流水线失败、检视意见、可合入通知的最近发送时间与失败原因

分析区会显示 analysis worktree 对应提交、目录是否过期；详情页会在 fix worktree 有未提交修改或未对齐 PR 最新提交时显示提示。删除本地内容仅删除插件管理的本地 worktree（修复内容还会删除本地 `pr-fix-*` 分支），不推送、不改动远端分支、PR 记录或会话历史；未提交文件或分支额外提交会在二次确认中显示数量，分析运行中不能删除分析目录。

---

## 5. 检视意见的处理规则

### 5.1 哪些评论会被认为是真正的检视意见

插件会过滤以下内容，不把它们当成需要处理的检视意见：

- AI 的总结、概述、评审说明
- `✅ 未发现问题` 这类“无问题”提示
- 非 AI 的普通评论（勾选“显示全部评论”后可查看）

只有过滤后的 AI 检视意见才进入修复建议表格和通知统计。

### 5.2 修复判定状态

| 判定     | 含义                                           |
| -------- | ---------------------------------------------- |
| 需修复   | Agent 结合当前代码判断仍需要修复               |
| 无需修复 | 当前代码已经修复，或该意见不适用               |
| 待确认   | Agent 无法确定是否需要修复                     |
| 待分析   | Agent 尚未返回该意见的有效判定                 |

“是否已解决”是独立的一列，由 GitCode 评论的解决状态同步而来，不等于 Agent 的修复判定。已解决的评论保留原判定与依据，但不会进入“需修改”修复列表。

### 5.3 手动标记与自动分析的优先级

- 页面支持手动标记 **需修改 / 忽略**。
- 一旦手动标记，后续自动分析不会覆盖你的手动选择。
- 未手动标记的意见，会根据 Agent 分析结果同步为“需修改”或“忽略”。
- 手动标记只改变是否纳入修复的选择，不修改 Agent 的修复判定、依据、建议或平台解决状态。
- 新分析只更新 Agent 实际返回且仍存在的评论；漏返回、已删除评论的已有建议不会被覆盖或删除。新分析开始、失败或取消也不会清空已有建议。
- 检视意见内容发生变化后，旧分析结果可能显示“已过期”，可点击“重新分析当前代码”。
- 自动分析次数按 PR 持久化记录，每个 PR 最多触发一次；“重新分析当前代码”是手动操作，不受该限制。

---

## 6. 本地修复流程

```mermaid
flowchart LR
    A["详情页勾选/标记需修改的 AI 意见"] --> B["点击“AI 修复所选（不提交）”"]
    B --> C["复用最新分析/修复会话；无则新建已注册 workspace 会话"]
    C --> D["发送修复指令<br/>包含 PR、意见位置、修复建议"]
    D --> E["Agent 只在 fix worktree 修改代码<br/>analysis worktree 与本地工作树保持只读"]
    E --> F["你在会话中检查修改结果"]
    F --> G["由你决定是否 commit / push"]
```

说明：

- 插件只会启动本地会话并发送修复指令，**不会自动 commit、不会 push、不会回复远端评论**。
- 修复指令明确要求禁止提交和远端写操作，最终是否提交由你确认。
- 如果本地仓库目录没找到，修复会话无法定位代码，需要先在“配置”里补充目录信息。

### 6.1 工作目录、会话与 worktree

- DSH 会话（分析/修复）的当前目录是已注册的 workspace 目录，因此会出现在对应 workspace 分组下，而不是“未分组”。
- analysis worktree 位于 `<workspace>/.worktrees/<repo>-pr<N>-analysis`，用于只读分析 PR 源分支提交；重新分析会替换旧 analysis worktree。
- fix worktree 位于 `<workspace>/.worktrees/<repo>-pr<N>-fix`，分支为 `pr-fix-<repo>-<N>`；创建后保留其中的未提交修改，不会因为重新分析而删除，也不会自动应用到本地仓库工作树。
- PR 合入或关闭后，插件自动清理可删除的 analysis worktree 和干净的 fix worktree；有未提交修改的 worktree 会保留并在详情页提示。合入的 PR 默认强制删除本地修复分支（`deleteFixBranchOnMerge: true`），关闭该配置时保留；未合入的关闭 PR 仅在确认该修复分支没有独立提交时才删除分支，否则保留分支并提示。
- 详情页可以手动删除本地内容：“删除分析目录”只删 analysis worktree；“删除修复目录和分支”会删除 fix worktree 和本地修复分支（无论 `deleteFixBranchOnMerge` 如何设置），始终不推送或改动远端。存在未提交修改或分支额外提交时需要二次确认；非当前仓库的 worktree、正被其他 worktree 使用的分支会被拒绝。
- 插件启动时会扫描已知 workspace 下符合命名规则的 `.worktrees/<repo>-pr<N>-analysis|fix` 孤儿目录，只清理已没有对应 PR 记录、并且确实属于插件命名与分支规则的干净目录；不会触碰其他 worktree。
- 重新分析会归档旧分析会话、保留最新分析会话；AI 修复优先复用最新分析会话，其次复用已有修复会话，避免重复创建。
- 默认不改动本地仓库的工作树、分支和暂存区；所有 PR 代码操作都在 worktree 中完成。

### 6.2 依赖安装

| `installDependencies` | 行为                                                                                                                 |
| --------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `on-demand`（默认）   | 创建 fix worktree 时不安装依赖；Agent 若确需构建/测试/类型检查，在 fix worktree 内按检测到的包管理器和 lockfile 安装 |
| `before-fix`          | 创建或复用 fix worktree 后、发送修复指令前，插件按 lockfile 自动安装依赖；安装失败时仍发送修复指令并提示             |
| `never`               | 不安装依赖，提示词要求 Agent 不安装依赖，仅做静态修复                                                                |

依赖安装会按以下顺序检测：

```text
pnpm-lock.yaml  -> pnpm install --frozen-lockfile
package-lock.json -> npm ci
yarn.lock       -> yarn install --frozen-lockfile
```

analysis worktree 不安装依赖，也不执行构建/测试。不复制或链接本地仓库的 `node_modules`，避免 lockfile 不一致和缓存互相污染；优先复用包管理器全局 store。

---

## 7. 飞书通知规则

| 事件                                  | 是否发送   | 说明                                                                                                                                                           |
| ------------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 流水线失败                            | 发送       | 单独发送流水线失败卡片，包含失败任务和 Actions 链接                                                                                                            |
| 流水线成功 / 取消 / 运行中            | 不发送     | 按设计不打扰                                                                                                                                                   |
| PR 满足可合入条件                     | 发送       | 必须同时满足 GitCode `mergeable` 为 `true`（无冲突）、流水线成功、检视意见全部解决、无 AI 检视占位评论；条件稳定至少 30 秒后的下一次拉取仍满足才发送；默认开启 |
| 条件首次满足但未满 30 秒              | 等待       | 记录首次满足时间；30 秒内任一条件失效（含新提交、新意见、占位评论）则清空，需重新计时                                                                          |
| 仍有 AI 检视占位评论                  | 不发送     | 正文为“🤖 AI 代码检视正在进行中，请稍候…”的 AI 评论视为占位；此期间也不发送检视意见通知                                                                        |
| 同一 PR 的同一 head 提交再次满足      | 不重复发送 | 按 head 去重，即使中途条件变化，未出现新提交也不会重发                                                                                                         |
| 新提交后再次满足可合入条件            | 发送       | 按 PR 的 head 提交去重，每个提交最多发送一次；新 head 需重新稳定 30 秒                                                                                         |
| Agent 分析完成且“需修改”数量 > 0      | 发送       | 单独发送检视意见卡片，包含意见位置、文件链接、建议                                                                                                             |
| “需修改”数量为 0                      | 不发送     | 没有需要处理的问题                                                                                                                                             |
| 同一失败任务集合 / 同一需修改意见集合 | 不重复发送 | 通过指纹去重                                                                                                                                                   |
| 发送失败                              | 记录错误   | 约 5 分钟后重试，详情页可查看错误                                                                                                                              |

通知默认发给 **当前 `lark-cli` 登录的飞书用户**，使用 `bot` 身份私聊发送。
通知卡片会展示 PR 的完整链接（可右键或长按复制链接地址）；飞书卡片本身不支持“一键写入剪贴板”的按钮。

---

## 8. 配置说明

可以在列表页右上角点击 **“配置”** 修改以下内容（保存后立即生效）：

- 本地仓库根目录
- 目录模板
- 轮询间隔（10–3600 秒）
- 轮询时段（本机时间 `HH:mm`，默认 `08:00–23:59`；结束早于开始表示跨天，开始与结束不能相同）
- 自动分析开关（每个 PR 最多自动分析一次，之后仅可手动重新分析）
- PR 合入后删除本地修复分支（默认开启；关闭后合入时保留分支）
- 分析超时（30–3600 秒）
- 分析模型（下拉选择，选项来自当前 DSH 模型目录；不选则使用会话默认模型，仅作用于后台分析会话，不修改默认选择）

更多配置在插件包 `cordis.patch.yml` 中：

| 配置项                   | 默认值                     | 说明                                                                                                                                                         |
| ------------------------ | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `localRepoRoot`          | 空                         | 本地仓库根目录（绝对路径）；必填，未配置时插件不可用                                                                                                         |
| `localPathTemplates`     | `["{baseDir}/{repoName}"]` | 目录模板，每行一个；支持 `{baseDir}`、`{owner}`、`{repoName}`、`{repo}`                                                                                      |
| `pollIntervalSeconds`    | `60`                       | 定时刷新间隔（秒），范围 10–3600                                                                                                                             |
| `pollWindowStart`        | `08:00`                    | 定时刷新时段开始（本机时间 `HH:mm`，包含端点）；旧配置缺失时使用默认值                                                                                       |
| `pollWindowEnd`          | `23:59`                    | 定时刷新时段结束（本机时间 `HH:mm`，包含端点）；早于开始表示跨天，不能与开始相同                                                                             |
| `autoAnalysis`           | `true`                     | 拉取评论后是否自动启动 Agent 分析；每个 PR 最多自动分析一次，后续仅手动重新分析                                                                              |
| `deleteFixBranchOnMerge` | `true`                     | PR 合入后是否强制删除本地修复分支（`pr-fix-*`）；关闭后合入时保留本地修复分支；不影响远端分支；有未提交修改的 worktree 仍会保留                              |
| `analysisTimeoutSeconds` | `600`                      | Agent 分析超时（秒），范围 30–3600                                                                                                                           |
| `analysisModel`          | 空                         | 可选，后台分析会话使用的模型，格式 `provider/model`；为空时使用当前 DSH 会话默认模型，不影响默认模型设置                                                     |
| `installDependencies`    | `on-demand`                | 修复 worktree 的依赖安装策略：`on-demand`（按需）、`before-fix`（修复前安装）、`never`（不安装）                                                             |
| `feishu.enabled`         | `false`                    | 是否启用飞书通知（插件配置中可开启）                                                                                                                         |
| `feishu.recipient`       | `current-user`             | 接收人；`current-user` 表示动态获取当前 lark-cli 用户                                                                                                        |
| `feishu.userId`          | 空                         | 可选，固定接收人 `open_id`（`ou_...`）                                                                                                                       |
| `feishu.identity`        | `bot`                      | 发送身份：`bot` 或 `user`                                                                                                                                    |
| `feishu.notifyPipeline`  | `true`                     | 是否发送流水线失败通知                                                                                                                                       |
| `feishu.notifyReview`    | `true`                     | 是否发送检视意见需修改通知                                                                                                                                   |
| `feishu.notifyMergeable` | `true`                     | 是否在 PR 同时满足 GitCode `mergeable` 为 `true`、流水线成功、检视意见全部解决、无 AI 检视占位评论，且条件稳定至少 30 秒时发送可合入通知（按 head 提交去重） |
| `feishu.maxItems`        | `5`                        | 卡片最多展示的失败任务/意见条数（1–20）                                                                                                                      |
| `feishu.larkCliPath`     | 空                         | 可选，手动指定 `lark-cli` 路径                                                                                                                               |
| `feishu.timeoutMs`       | `30000`                    | `lark-cli` 调用超时（毫秒），范围 3000–120000                                                                                                                |

轮询时段只限制定时刷新：时段外不会触发新的定时拉取，恢复时也不会补跑；手动“刷新”和已在进行中的请求不受影响。

`deleteFixBranchOnMerge` 仅对已合入（`merged`）的 PR 生效，会在下一次刷新检测到合入后删除本地 `pr-fix-*` 分支；开启时使用强制删除（包括 squash/rebase 合入或本地额外提交）。关闭时合入后保留本地修复分支。未合入的关闭 PR 仍按安全规则清理，有未提交修改的 worktree 始终保留。

目录查找顺序：

```text
PR 已记录的 repoPath / cwd
      ↓
DSH 工作区按仓库名匹配
      ↓
当前工作目录
      ↓
localRepoRoot 按仓库名匹配
      ↓
localPathTemplates 逐个展开并校验
（目录存在 + .git + 任意 remote 地址匹配 owner/repo）
```

兼容 fork 工作流：`origin` 是 fork、`upstream` 是主仓时，只要任意 remote 匹配即认为目录有效。

---

## 9. 常见问题

### Q1：我刚创建了 PR，列表里没有？

1. 先点击列表页“刷新”，或等待一个轮询周期（默认 60 秒）。
2. 在 DSH 中通过 `gitcode pr create` 创建时会通过工具结果及本地 Session 事件监听；使用 `--json` 时会解析输出中的 `number` 字段。若仍未显示，查看 `data/listener.jsonl` 中的 `received`、`parsed`、`recorded` 或 `error` 记录。
3. 在其他窗口或网页创建时，插件会扫描已跟踪仓库、已注册 workspace 及本地根目录直接子目录中的 GitCode 仓库，每仓检查最近 30 个 open PR，只自动补录当前 GitCode 登录账号创建的 open PR。
4. 如果 PR 所属仓库不在上述本地范围内、超出最近 30 个或上述时间范围，或属于其他账号，需要复制链接在列表页“手动添加”。

### Q2：PR 状态 / 流水线不更新？

1. 检查 `gitcode auth status` 是否已登录。
2. 点击“刷新”强制刷新。
3. 已合入或已关闭的 PR 不再自动轮询，但可以手动刷新；新 PR 需要保持开启状态。
4. 详情页或列表页出现错误提示时，把鼠标放到错误信息上或查看详情页中的错误内容。

### Q3：本地仓库目录找不到，导致不能分析 / 修复？

在列表页点击“配置”检查：

- `本地仓库根目录` 是否正确；
- 目录模板是否匹配你的仓库结构，例如：
  - `{baseDir}/{repoName}`
  - `{baseDir}/{owner}/{repoName}`
  - `{baseDir}/{owner}-{repoName}`
- 目标目录是否存在 `.git`，以及 remote 地址是否包含 `owner/repo`。

### Q4：为什么没有收到飞书通知？

- 流水线成功不会单独发送；只有 PR 同时满足 GitCode `mergeable` 为 `true`、流水线成功、检视意见全部解决、无 AI 检视占位评论，并且条件稳定至少 30 秒时才发送可合入通知。流水线取消、运行中不会发送。
- 没有“需修改”意见时不会发送检视意见通知。
- 检查 `lark-cli auth status` 是否登录，以及用户 `openId` 是否可用。
- 同一条失败任务集合 / 同一组需修改意见 / 同一 PR 的同一 head 提交不会重复发送；新提交后再次满足可合入条件会重新通知。AI 评论仍在“🤖 AI 代码检视正在进行中，请稍候…”占位时，检视意见通知和可合入通知都会等待；条件需连续稳定 30 秒（下一次拉取仍满足）才发送。
- 可合入通知默认开启；如不需要，可在插件配置中设置 `feishu.notifyMergeable: false`。
- 详情页“飞书通知”区域可以查看最近发送时间与失败原因。

### Q5：为什么有些评论没有出现在“AI 修复建议”里？

这是正常的过滤行为：

- 汇总类、说明类评论不是真正的检视意见；
- `✅ 未发现问题` 代表没有发现问题；
- 已解决的评论不作为待修改意见；
- 可以在详情页勾选“显示全部评论（含非 AI）”查看原始全部评论。

### Q6：“AI 修复所选（不提交）”会自动提交吗？

不会。它只会复用最新分析/修复会话（没有则新建已注册 workspace 会话）并发送修复指令，修改限定在 fix worktree 中，禁止 commit、push 和远端评论。修改后的代码是否提交由你决定；本地仓库工作树默认保持不动。

### Q7：analysis/fix worktree 在哪里？会动我本地仓库吗？

在 DSH 已注册 workspace 的 `.worktrees` 目录下：

```text
<workspace>/.worktrees/<repo>-pr<N>-analysis
<workspace>/.worktrees/<repo>-pr<N>-fix
```

analysis worktree 只读、可重建；fix worktree 保留未提交修改。PR 合入/关闭后，插件只自动清理干净的工作区：有未提交修改的 worktree 会保留并提示，含独立提交的修复分支也会保留。详情页也可手动删除本地 analysis/fix worktree 和本地修复分支（不推送、不动远端）；风险改动需要二次确认。启动时同样清理没有对应 PR 记录的插件命名孤儿目录；不属于插件命名规则的 worktree 一律不动。插件不会 checkout/reset/stash 或修改本地仓库的工作树；需要把修复结果带回本地时，由你自行检查 diff 并应用。

---

## 10. 数据文件

```text
dsh-pr-tracker/
├─ data/
│  ├─ pr-tracker.db                      # 主存储：SQLite 数据库（规范化数据表）
│  └─ config.json                        # 列表页“配置”保存的覆盖配置（首次保存后生成）
├─ src/
│  ├─ server.ts                          # 兼容导出：宿主加载 apply/inject，包入口保持不变
│  ├─ runtime.ts                         # 组合根：轮询、分析/修复任务、生命周期与依赖装配
│  ├─ server/routes.ts                   # HTTP 边界：解析、状态码与响应，通过注入调用业务
│  ├─ application/                       # 通知判定/去重、发送尝试代次与关闭排空
│  ├─ domain/                            # 纯规则：PR、评论、流水线、分析、飞书指纹/卡片、提示词
│  ├─ adapters/                          # Git、GitCode、lark-cli、路径与子进程边界
│  ├─ shared/                            # 前后端契约 schema、串行队列、按 key 锁与工具
│  ├─ config.ts / schema.ts / types.ts   # 配置归一化、边界校验与内部类型
│  ├─ core.ts                            # 向后兼容的领域规则汇总导出
│  ├─ store.ts / locations.ts            # 存储入口、事务与数据位置
│  ├─ storage/schema.ts / database.ts    # 规范化表结构、实体行映射与读写
│  ├─ client.tsx / ui/                   # React Query + React Hook Form
│  │  ├─ api.ts                          # 前端 API 客户端
│  │  └─ pr/                             # 列表、详情、分析/评论/流水线分区、hooks 与 helpers
│  └─ vite-env.d.ts                      # CSS / SVG 资源类型声明
├─ test/                                 # node:test：契约、领域/应用、存储、生命周期与并发
├─ dist/                                 # npm run build 生成的宿主与面板入口
└─ package.json / tsconfig.*.json / vite.config.js
```

运行时会在对应 DSH workspace 下使用 `.worktrees/<repo>-pr<N>-analysis` 与 `.worktrees/<repo>-pr<N>-fix`。

> 主存储为 `pr-tracker.db`。PR、修复工作区、流水线、运行记录、评论、分析、分析项、Agent 建议和通知状态分别保存在 `tracker_prs`、`tracker_fixes`、`tracker_pipelines`、`tracker_pipeline_runs`、`tracker_comments`、`tracker_analysis`、`tracker_analysis_items`、`tracker_agent_suggestions`、`tracker_notifications` 表，字段是可直接查询的列。`tracker_analysis_items` 保留最近一次完成的 Agent 分析快照，`tracker_agent_suggestions` 则按 PR 与评论持久化最近一次实际返回的判定、完整依据、建议、是否已解决及更新时间。`extra_json` 只保存单个实体上尚未建模的扩展字段，`null_fields_json` 只记录该行哪些列显式存的是 `null`（SQL NULL 本身无法区分“null”与“字段未提供”）；二者都不保存整份状态。评论的 `diffPosition` 因本身是结构化对象也以 JSON 列保存。
>
> 每次保存先校验完整状态，再在一个事务里按表核对：只插入或更新实际变化的行、只删除消失的行，未变化的数据不会被重写；父表删除会通过外键级联清理子表。
>
> 主存储使用规范化表结构，数据保存在 `pr-tracker.db`。打开数据库时直接按当前结构创建缺失的表，只读取当前表集合；其他表和数据保持不变。配置保存在 `config.json` / `cordis.patch.yml` 中，不写入数据库。

---

## 11. 验证与测试

```powershell
cd <dsh-pr-tracker 插件目录>
npm ci
npm run lint
npm run check
npm run build
npm test
```

`npm run lint` 使用 ESLint 检查 JS/TS/TSX 的通用错误（启用 `no-undef` 和 `no-unused-vars`）和 React Hooks 规则，`npm run lint:fix` 自动修复可修复项；ESLint 的 TypeScript 解析器通过 `typescript` 的 TypeScript 6 API 兼容依赖运行，实际类型检查和构建仍使用 TypeScript 7。`npm run check` 执行服务端与客户端 TypeScript 类型检查；`npm run build` 生成 `dist/`；`npm test` 会先执行 lint、类型检查和构建，再运行全部测试；`npm run verify` 是等同的验收入口。测试覆盖 PR 输出解析（含 `--json`）、PR/流水线/评论归一化、AI 意见过滤与判定、修复指令生成、飞书卡片与通知指纹、目录模板和本地路径、规范化存储（仅更新变更行、事务回滚、重开与替换、缺少表时自动建表），以及真实运行时边界（SQLite、HTTP、监听并发、关闭排空）和通知服务的可控时钟/异步并发回归。

### 11.1 并发与一致性边界

- **状态事务**：`SerialQueue` 串行化短状态事务；网络、Git、模型、会话和依赖安装不被全局锁覆盖。
- **按 PR 排序**：同一 PR 的刷新、拉取、本地修复准备使用 `KeyedLock`；所有 worktree/分支变更另经全局资源队列。
- **刷新合并**：定时轮询与手动刷新共用合并入口；手动刷新中保持一次强制刷新机会，不会被后续普通刷新覆盖。
- **分析代次**：每个分析任务有独立 generation/AbortController；删除、重新分析或卸载旧任务后，迟到的提交和通知不能写回新记录。
- **通知提交**：按 PR/通知类型串行；网络调用在事务外，结束后只在原尝试代次和原 live record 仍有效时写回；卸载先拒绝新任务，再排空已经接收的通知和请求，最后关闭存储。
