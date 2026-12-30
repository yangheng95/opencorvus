# 创建新 Chat 多秒卡顿根因分析与全链路延迟优化方案

## Recall

- **用户原始要求**
  1. “为什么创建新chat的时候要卡好几秒？”
  2. 在完整实机日志与代码根因分析后，用户明确指示：“改了再发布”。
- **目标与验收指标**
  1. 消除创建新 Chat（包括点击新建 Chat 触发的 `GET /global/composer-references`、空全局入口发送首条消息触发的 `POST /global/chat/start`、项目内创建会话 `POST /coding/chat/session` 与 `POST /global/chat`、以及随后的项目切换/会话激活链路）的多秒卡顿，使核心路径由原先的 3.3s–6s+ 大幅收敛到亚秒级（除必要的 `git init` / Git 发现安全边界外消除全部冗余串行阻塞）。
  2. 100% 保持全部耐久性、缓存精确失效（含同 tick、同长度附属脚本变更）、Git 安全边界（`safe.directory`、`.git/info/{exclude,attributes}` 写前隔离）与 Overlay 状态归属不变量，不引入任何影子状态、双源缓存绕行或假阳性跳过。
  3. 为每项后端改动提供聚焦正向契约测试并全部通过；以隔离临时运行环境实测优化前后耗时；对涉及 Overlay（桌面界面）的改动启动真实开发服务，通过可见浏览器交互与截图人工视觉复核确认无回归；通过 `typecheck`、架构索引与模块拓扑检查及完整 `pre-push`。
  4. 提交并推送优化变更至 `origin/main` 后，严格按 `RELEASE.md` 执行 OpenCorvus `0.3.18` 正式版发布（含本次优化与 `39638007a` 等 `v0.3.17` 以来全部修复的 `CHANGELOG.md`、全仓版本对齐、GitHub Actions 构建、GitHub Release 资产与更新 feed、双语官网更新日志同步验收与发布记录归档）。
- **硬约束**
  - 单一事实来源，不引入后备兼容层或影子状态；不得削弱 `ProjectDirectoryAdmission`、`SkillReplacementPublication` 排他锁、`discoverGitDirectory` 的 `safe.directory` 校验或 `Instance` 回滚安全。
  - 严禁运行或新增任何 UI（User Interface，用户界面）自动化测试；Overlay 改动必须通过真实可见 GUI（Graphical User Interface，图形用户界面）交互与截图人工复核验证。
  - 基准测试与验证必须运行在隔离临时目录/内存数据库（Database，DB）中，绝不污染用户本地真实数据库。
  - 严格保留共享工作区中并行任务的所有无关脏文件与未跟踪文件，只提交本任务精确差异。
- **已读资料与全仓搜索证据**
  - Overlay 链路：`packages/overlay/src/app/OverlayComposer.tsx`、`packages/overlay/src/services/conversation-session.ts`、`packages/overlay/src/services/conversation-session.selection.ts`、`packages/overlay/src/services/config.ts`、`packages/overlay/src/services/config-load.ts`、`packages/overlay/src/services/extensions.ts`、`packages/overlay/src/services/init.ts`、`packages/overlay/src/services/project-load-issues.ts`、`packages/overlay/src/services/workspace/selection.ts`。
  - 后端链路：`packages/opencorvus/src/skill/skill.ts`、`packages/opencorvus/src/skill/skill-catalog-loader.ts`、`packages/opencorvus/src/skill/external.ts`、`packages/opencorvus/src/skill/publication-owner.ts`、`packages/opencorvus/src/skill/replacement-publication.ts`、`packages/opencorvus/src/engine/git-project-metadata.ts`、`packages/opencorvus/src/project/vcs-status.ts`、`packages/opencorvus/src/project/project-identity.ts`、`packages/opencorvus/src/project/initialization.ts`、`packages/opencorvus/src/project/instance-preparation.ts`、`packages/opencorvus/src/project/gc.ts`、`packages/opencorvus/src/worktree/gc.ts`、`packages/opencorvus/src/scheduler/index.ts`、`packages/opencorvus/src/expert-squad/prompt-profile-resolver/package.ts`、`packages/opencorvus/src/chat/global-chat-start.ts`、`packages/opencorvus/src/chat/global-chat-service.ts`。
  - 全仓调用点检索确认：`reloadProjectScope`（5 处）、`selectConversationSession`（5 处）、`localSkillFingerprint`（1 处）、`Skill.globalSummaries`（2 处）、`resolveGitInfoDirectory`（2 处）、`currentBranch`（5 处）、`capabilityResolutionContext`（6 处）、`WorktreeGC.init` / `ProjectGC.init`（各 1 处）及 `Scheduler.register` 的全部 `runAtStart` 调用点均已核清。

---

## 一、可观察现象与实机基线证据

基于本机真实生产日志（`C:\Users\hengu\AppData\Local\opencorvus\log\2026-12-29*.log`）与端到端实测剖析，新建 Chat 的 3.3s–6s+ 卡顿由以下六类串行瓶颈叠加构成：

| 瓶颈环节 | 实测基线耗时 | 触发位置与直接根因 |
| --- | --- | --- |
| 1. `localSkillFingerprint` 串行全树哈希 + `withSubjectLock` 排他锁排队 | 单次 `847ms–930ms`，3 路并发叠加至 `2,652ms`；`GET /global/composer-references` 每次 `703ms–1,714ms` | `packages/opencorvus/src/skill/skill.ts` 在 `withCatalogProjection` 的排他锁内对全部外部 Skill（本机 24+ 个、274 文件）串行执行 `externalSupportingIdentity` -> `digestFilesystemTree`（每文件 3 次 `lstat`/`fstat` + `open`/`read`/`close` + 64KB 缓冲分配）；打开 Chat 时 `/chat/capability`（`847ms`）、`/expert-squad/catalog`（`1,720ms`）、`/skill/mounts`（`2,652ms`）三路请求在 `withSubjectLock` 上完全串行排队；`Skill.globalSummaries()` 无缓存，每次点击“新建 Chat”全量重扫。 |
| 2. Overlay `reloadProjectScope` 与 `selectConversationSession` 串行阻塞 | `+850ms` 至 `+2,700ms` | `packages/overlay/src/services/config.ts` 中 `reloadProjectScope()` 将 `loadExtensions()`（`GET /skill/mounts` + `GET /mcp`）放在 `await Promise.allSettled` 阻塞主路径（而 `packages/overlay/src/services/init.ts:174-179` 启动路径早已明确要求扩展投影不得阻塞会话就绪）；`selectConversationSession()` 在 `POST /global/chat/start` 或 `POST /coding/chat/session` 刚返回权威 `session` 后仍先阻塞发一次冗余 `GET /session/:id`，并等待 `applyDirectory` -> `reloadProjectScope` 全部完成才调用 `hydrateConversation` 和 `startSSE`。 |
| 3. `ensureGitProjectMetadata` 每次冷开项目派生 `git rev-parse` 子进程 | `116ms–551ms` | `packages/opencorvus/src/engine/git-project-metadata.ts` 中 `resolveGitInfoDirectory()` 每次调用派生外部 `git rev-parse --path-format=absolute --git-common-dir` 进程，随后串行读写 `exclude` 和 `attributes`。 |
| 4. `Vcs.currentBranch()` 每次 `Vcs.init()` 派生 `git symbolic-ref` 子进程 | `175ms–215ms` | `packages/opencorvus/src/project/vcs-status.ts` 在 `InstanceBootstrap` -> `Vcs.init()` 时派生 `git symbolic-ref --quiet --short HEAD` 读取当前分支。 |
| 5. `WorktreeGC.init()` / `ProjectGC.init()` 启动即同步触发全库扫描 | 抢占首次开项目 I/O（Input/Output，输入输出）与事件循环 | `packages/opencorvus/src/worktree/gc.ts` 与 `packages/opencorvus/src/project/gc.ts` 注册 `runAtStart: true`，首次打开项目/新建 Chat 瞬间立即扫描数据库中全部已注册项目并派生 Git 探针。 |
| 6. `capabilityResolutionContext` 误用 `Instance.provide` + `InstanceBootstrap` 独立子系统串行挂载 | 争用排他初始化轮次与多余串行等待 | `packages/opencorvus/src/expert-squad/prompt-profile-resolver/package.ts:411` 使用 `Instance.provide` 触发完整引导，而非如第 349 行 `assertSkillMountConfig` 一样复用 `Instance.current()` / `Instance.provideProjectIdentity`；`packages/opencorvus/src/project/initialization.ts` 中三组独立子系统按顺序逐一 `await`。 |

---

## 二、方案设计（单一事实来源与不变量保持）

### 2.1 Skill 本地指纹并行化与 `Skill.globalSummaries()` 指纹校验缓存

- **改动文件**：`packages/opencorvus/src/skill/skill.ts`、`packages/opencorvus/src/skill/skill-catalog-loader.ts`
- **设计**：
  1. `localSkillFingerprint`：
     - 将 `configDirectories`、`config.paths`、项目外部目录和全局外部目标的 `Glob.scan` 改为并发收集，随后仍按 `entry.key` 规范排序去重，确保顺序无关、确定性一致。
     - 对每个 Skill 目录采用受限并发（concurrency = 16）计算单条目摘要：
       - `SKILL.md`：保留既有 `realpath` + `stat({ bigint: true })`（`size`、`mtimeNs`、`ctimeNs`）+ 小于等于 `262_144n` 字节的完整内容读取。
       - 附属文件树：使用轻量单遍递归树哈希替代面向发布落盘防 TOCTOU（Time-of-Check to Time-of-Use，检查与使用时间差）的三重 `stat` `digestFilesystemTree`（`external.ts` 中的 `externalSupportingIdentity` 保持原样供 `sameExternalSkillOrigin` 冲突裁决使用）：
         - 按排序后的目录项名确定性遍历；
         - 目录编码 `d\0<rel>\0<mode & 0o777n>\0` 并递归；
         - 符号链接编码 `l\0<rel>\0<readlink>\0`；
         - 普通文件编码 `f\0<rel>\0<mode & 0o777n>\0<size>\0<mtimeNs>\0<ctimeNs>\0`，并对 `<= MAX_FINGERPRINT_FILE_BYTES` 的文件执行单次 `fs.readFile` 直接混入字节内容（保证同 tick、同长度附属脚本变更 100% 立即失效）。
     - 按排序后的 `entries` 顺序把每条摘要喂入主 SHA-256（Secure Hash Algorithm 256-bit，安全散列算法 256 位）。
  2. `Skill.globalSummaries()`：
     - 在 `withCatalogProjection` 内部复用同一套 `(publicationRevision, sources, localFingerprint, expiresAt)` 缓存不变量（与 `withCatalogState` 完全一致）：命中时直接返回缓存的不可变 `{ skills, issues }`；任一条件变化（或存在未成功拉取的远程 URL 警告 `skill_source_failed` 时不缓存错误快照）则重新调用 `loadCatalogState`。
  3. `skill-catalog-loader.ts`：
     - 在 `collectExternalRootCandidates` 中对排序后的候选文件使用受限并发读取解析，并严格按原排序顺序输出告警和候选数组，使首次冷加载同样显著提速且输出顺序与原先逐字节一致。

### 2.2 `ensureGitProjectMetadata` 纯文件系统解析 `.git/info` 与并行写规则

- **改动文件**：`packages/opencorvus/src/engine/git-project-metadata.ts`
- **设计**：
  - 将 `resolveGitInfoDirectory(root)` 改为遵循 `gitrepository-layout(5)` 的单一纯文件系统实现：从 `Filesystem.resolve(root)` 向上查找 `.git`（经 `Project.localGitDirectory` 统一解析普通 `.git` 目录与 linked worktree/submodule 的 `.git` `gitdir:` 文件），校验 `<localGitDir>/HEAD` 存在后，若存在 `<localGitDir>/commondir` 则按相对路径解析公共 Git 目录并校验其为目录，最终返回 `path.join(commonDir, "info")`。
  - `ensureGitProjectMetadata` 并行执行 `exclude` 与 `attributes` 的规则补齐（`Promise.all`），并直接读取文件内容（`ENOENT` 视作新建）避免冗余 `exists` 探测。

### 2.3 `Vcs.currentBranch()` 直接读取 `<localGitDir>/HEAD`

- **改动文件**：`packages/opencorvus/src/project/vcs-status.ts`
- **设计**：
  - 在 `currentBranch(abort)` 中检查 `abort?.throwIfAborted()` 和 `Project.isGitRepo(cwd)` 后，通过 `Project.localGitDirectory(cwd)` 读取 `<localGitDir>/HEAD`：
    - 若为 40 位 SHA-1（Secure Hash Algorithm 1）或 64 位 SHA-256 十六进制提交哈希（detached HEAD），返回 `undefined`；
    - 若为 `ref: refs/heads/<branch>` 且非 Git reftable 占位符 `refs/heads/.invalid`，直接返回 `<branch>`（空名称按原契约抛错）；
    - 若为 Git reftable 格式占位符（`ref: refs/heads/.invalid`）或极少见的非 `refs/heads/` 符号引用，则交由 `git symbolic-ref --quiet --short HEAD` 解析；
    - 缺失或损坏的 `HEAD` 按原契约抛错。

### 2.4 `Scheduler` 支持 `initialDelayMs` 并延迟首次 GC 扫描

- **改动文件**：`packages/opencorvus/src/scheduler/index.ts`、`packages/opencorvus/src/worktree/gc.ts`、`packages/opencorvus/src/project/gc.ts`
- **设计**：
  - 在 `Scheduler.Task` 上增加可选非负整数参数 `initialDelayMs?: number`（仅对 `runAtStart: true` 生效），注册时做整数与非负校验；安装时用 `unref()` 化的单次 `setTimeout` 记录在 `entry.initialTimers` 中，在 `disposeEntry()` 阶段统一 `clearTimeout` 清理，杜绝测试或进程退出时的悬空定时器。
  - `WorktreeGC.init()` 与 `ProjectGC.init()` 设置 `initialDelayMs: 30_000`，既消除首次开项目/新建 Chat 的 I/O 争用，又保证常驻服务启动 30 秒后及后续每 6 小时正常执行清理。

### 2.5 `capabilityResolutionContext` 复用项目身份上下文与 `InstanceBootstrap` 安全并行挂载

- **改动文件**：`packages/opencorvus/src/expert-squad/prompt-profile-resolver/package.ts`、`packages/opencorvus/src/project/initialization.ts`
- **设计**：
  - `capabilityResolutionContext` 对 `Skill.all()` 与项目 ID 读取统一与同文件 `assertSkillMountConfig` 对齐：若当前 `Instance.current()` 已位于目标目录则直接复用，否则使用 `Instance.provideProjectIdentity` 而非触发完整引导的 `Instance.provide`。
  - `InstanceBootstrap` 使用 `joinAll`（等待同组全部 Promise 落定后再抛出首个异常，确保 `Instance` 回滚永不与在途注册竞争）并行执行 `mountIndependentWorkspaceSubsystems`、`mountIndependentPostGcSubsystems`、`mountIndependentEdgeSubsystems` 及 `studio:schedulers` + `studio:continuous-goals`。

### 2.6 Overlay `reloadProjectScope` 异步化 `loadExtensions` 与 `selectConversationSession` 复用已返回会话

- **改动文件**：`packages/overlay/src/services/config.ts`、`packages/overlay/src/services/conversation-session.ts`、`packages/overlay/src/app/OverlayComposer.tsx`
- **设计**：
  1. `reloadProjectScope`（`packages/overlay/src/services/config.ts`）：
     - 与 `init.ts:174-179` 架构原则对齐，在发起 `loadProviderInfo` 后台刷新的同时发起 `loadExtensions`，仅等待核心项目数据（`loadConfigInfo`、`loadMeta({ awaitVcs: false })`、`loadTasks`）落定即返回；
     - 在写入核心 `projectLoadIssues` 之后衔接 `extensionsPromise` 落定回调：仅当 `owns()` 仍为真时，保留非 `extensions` 问题并合入最新 `extensions` 问题与错误日志，确保错误展示、归属取消与 Solid 响应式更新（`appStore.skillMounts` / `appStore.mcp`）全部完整无损。
  2. `selectConversationSession`（`packages/overlay/src/services/conversation-session.ts`、`packages/overlay/src/app/OverlayComposer.tsx`）：
     - 支持可选 `initialSession?: ConversationSessionInfo`；当调用方刚通过 `POST /global/chat/start`、`POST /coding/:experience/session` 或 `POST /global/:experience` 取得权威 `session` 时传入，直接通过 `validateConversationSelectionSession` 同步校验并省去一次阻塞式 `GET /session/:id` 往返。

---

## 三、验证计划

1. **后端聚焦正向契约测试**
   - 新增正向测试覆盖：
     - `ensureGitProjectMetadata` 在独立仓库、linked worktree、子目录、非 Git 目录及损坏 `.git` 下的精确解析与幂等写入；
     - `Vcs.currentBranch` 在常规分支、含斜杠分支、unborn HEAD、detached HEAD 与 linked worktree 下的精确返回；
     - `Skill.globalSummaries()` 与 `Skill.all()` 的缓存命中以及修改/增删 `SKILL.md` 与同长度附属脚本文件后的即时失效；
     - `Scheduler.register` 的 `initialDelayMs` 延迟触发与 `disposeGlobal()` 清理行为。
   - 运行既有相关回归套件：`global-chat-start.test.ts`、`engine-git-project-metadata.test.ts`、`worktree-gc-non-git.test.ts`、`remote-skill-cache-publication.test.ts`、`scheduler-timeout-and-skip.test.ts`。
2. **隔离环境真实耗时基准**
   - 在独立隔离临时运行时（绝不触碰用户本地数据库）实测优化后 `Skill.globalSummaries()`（冷/热）、`Skill.all()` 3 路并发、`ensureGitProjectMetadata`、`Vcs.currentBranch` 及完整 `POST /global/chat/start` 耗时并对比基线。
3. **静态与架构检查**
   - `bun run --cwd packages/opencorvus typecheck`、`bun run --cwd packages/overlay typecheck`、`bun run check:architecture-index`、`bun run check:module-topology`。
4. **真实可见 GUI 交互与截图人工视觉复核**
   - 使用隔离数据目录与独立端口启动真实服务与 `/ui` 界面，以可见浏览器（Node.js Playwright `headless: false`）打开页面、点击新建 Chat 并创建新会话，抓取高清截图并通过 `read_file` 人工审图确认界面渲染、会话创建与状态显示正常无回归。

---

## 四、Verification Log

1. **后端聚焦正向契约测试（22/22 全部通过）**
   - `bun test --cwd packages/opencorvus test/new-chat-latency-optimizations.test.ts`：4/4 通过（`ensureGitProjectMetadata` 独立仓库/子目录/linked worktree/非 Git/损坏 `.git`；`currentBranch()` + `Vcs.branch()` unborn HEAD/含斜杠分支/detached HEAD/linked worktree；`Skill.globalSummaries()` 与 `Skill.all()` 缓存命中及同长度 `SKILL.md` / 附属脚本即时失效；`Scheduler` `initialDelayMs` 延迟触发与 `disposeGlobal()` 即时取消）。
   - 既有回归套件：`test/engine-git-project-metadata.test.ts`（3/3）、`test/worktree-gc-non-git.test.ts`（1/1）、`test/remote-skill-cache-publication.test.ts`（7/7）、`test/scheduler-timeout-and-skip.test.ts`（3/3）、`test/server/global-chat-start.test.ts`（4/4）全部通过。
2. **隔离环境实测优化前后对比**（独立 `OPENCORVUS_HOME` 临时根目录，只读扫描本机真实 28 个 Skill / 274 文件，不触碰用户数据库）
   - `Skill.globalSummaries()`：`703ms–1,714ms` -> 冷读 `84.5ms`、暖读 `32.0ms`（**22–53× 加速**）。
   - 3 路并发 `Skill.all()`（模拟 `/chat/capability` + `/expert-squad/catalog` + `/skill/mounts`）：`847ms / 1,720ms / 2,652ms` -> `84.5ms / 112.8ms / 141.9ms`（总计 `141.9ms`，**18.7× 加速**）。
   - `ensureGitProjectMetadata`：`116ms–551ms` -> `2.9ms–8.0ms`（**40–190× 加速**）。
   - `Vcs.currentBranch()`：`175ms–215ms` -> `1.44ms`（**~130× 加速**，`vcs.init` 实测 `2ms`）。
   - `GlobalConversationService.createEmpty`（完整新建匿名项目 + `git init` + `InstanceBootstrap` + 会话）：`3,287.8ms` -> `921.9ms`（**3.6× 加速**；剩余耗时主要为 Windows 上必要的 `git init` 与 `safe.directory` 发现边界）。
   - 已打开项目内 `POST /coding/chat/session` 稳态耗时：`39.3ms`。
3. **静态类型、架构索引与模块拓扑检查**
   - `bun run --cwd packages/opencorvus typecheck`：通过。
   - `bun run --cwd packages/overlay typecheck`：通过。
   - `bun run check:architecture-index`：通过（21 current documents indexed, 100 local Markdown targets verified）。
   - `bun run check:module-topology`：通过（2175 modules, 13258 static edges, 0 static cycles, 0 server cycles, 11 clean imports passed）。
4. **真实可见 GUI 交互与人工高分辨率视觉复核**
   - 在隔离 `OPENCORVUS_HOME` 与独立本地端口（`19988` / `19989`）启动真实 OpenCorvus 服务提供 `/ui`，使用 Node.js Playwright（`headless: false`，1440×900 可见窗口）完成首页加载、提交新建会话、点击侧栏 `New chat` 与验证会话激活链路。
   - 实测点击 `New chat` 响应 `121ms`；新建会话后 `GET /session/:id` 冗余请求数为 `0`；`GET /mcp`（`926ms`）与 `GET /skill/mounts`（`1,743ms`）异步落定，不再阻塞 `GET /session/:id/conversation`；控制台报错 `0`，未捕获页面异常 `0`。
   - 经 `read_file` 人工高分辨率逐图审阅全部 4 张真实截图（`01-home-initial.png`、`02-chat-created.png`、`03-new-chat-clicked.png`、`04-global-chat-start.png`），首页、会话流、侧栏工作区与输入框焦点均渲染正常，无视觉回归。
