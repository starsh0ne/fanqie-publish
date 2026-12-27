# AGENTS.md — 跨 Agent 交接协议

本文件是本项目所有 AI Agent 的**稳定知识层**，被 WorkBuddy、Codex、Copilot、Gemini CLI、Cursor 等共同读取。
Claude Code 通过 `CLAUDE.md` 中的 `@AGENTS.md` 导入本文件。

> 核心原则：**所有任务状态落在磁盘文件 + git，不依赖任何平台的会话记忆。**
> 换工具时，新 Agent 从 `HANDOFF.md` 续做，而不是从对话历史续做。

## 开工协议（每次会话第一步，必须执行）

1. 若平台已装 hook，`SessionStart` 会**仅在存在待认领交接时**自动注入提示；冷启动无感放行。
2. 先读 `HANDOFF.md`，再读 `DECISIONS.md`。
3. 运行 `python "C:/Users/26024/.workbuddy-handoff/scripts/resume.py" --agent <你的工具名>` 生成对账提示词（附环境校验摘要）。
4. **先对账再写代码**：复述你理解的状态，跑一遍「验证方式」里的命令，确认与 `HANDOFF.md` 一致。
5. 若发现与文档不符，先更新文档并说明，不要直接改业务代码。
6. 严格遵守 `HANDOFF.md` 中的「冻结清单」与「已完成（勿重做）」；编辑冻结文件会被 `PreToolUse` hook 直接拦截。

## 触发模型（装 hook 后自动生效，务必理解）

**核心是 pull 模型：不依赖上一个 agent「用完额度前」一定发起交接**（额度会瞬间耗尽、进程会被杀，无法保证），而是由下一个 agent 启动时对比「开发者标签」主动识别。

- **开发者标签 `current_developer`**：写在 `.handoff/state.json`，粒度是「额度池/账号」而非工具名（如 `claude:work`、`codex:plus`、`workbuddy`）。
- **身份判定 `scripts/identity.py`**：身份由可信进程/配置注入，**绝不由 agent 自述**。优先级：`--identity` > 环境变量 `HANDOFF_IDENTITY` > **进程级平台/变体自动探测**（`WORKBUDDY_*` / `CLAUDECODE` / `CODEX_HOME`）> `.handoff/identity.local.json`（共享兜底）> 低置信推断。
- **WorkBuddy 国内版 vs 国际版**：两版账号/模型池/计费完全独立，且 `WORKBUDDY_*` 环境变量可区分（国际版 `LOCALE=en-US` + `DATA_FOLDER_NAME=.workbuddy-ai`；国内版 `zh-CN` + `.workbuddy`）。因此**无需人工配置即可自动判定「不是自己」并触发交接**；`python "C:/Users/26024/.workbuddy-handoff/scripts/identity.py" --probe` 可查看当前版本信号与指纹。若某环境下两版信号相同，再用 `HANDOFF_IDENTITY=workbuddy:cn` / `workbuddy:intl` 显式覆盖。注意：`identity.local.json` 是项目内共享文件，同机同目录的两版不能靠它区分，必须靠进程信号或显式注入。
- **三态决策**：无标签→`cold` 首次开发放行；`current_developer == 我`→`same` 同账号续做，不触发换人同步；`!= 我`→`handover` 触发同步记忆并认领（无论任务是否完成、无论上一个是否崩溃）。
- **辅助判据**：平台指纹（`model` / `CLAUDECODE` / `CODEX_HOME` / 版本），仅用于身份缺失时兜底、或标签相同但指纹突变时告警「可能配错身份」。不存明文、不泄密。
- **Stop 不每轮 commit**：`Stop` 每次「判断」，默认仅 `.handoff/signal.json` 有信号才 checkpoint；里程碑模式可在 `config.json` 打开。
- **PreCompact 强制落盘**：上下文压缩前自动 checkpoint，保证标签与工作现场新鲜。
- **多轮交接 A→B→C→A**：`resume.py` / `checkpoint.py` 都把 `current_developer` 更新为当前身份，所以 A→B→C→A 每次身份变化都触发同步。
- 防死循环：hook 检查 `stop_hook_active`，异常静默退出 0，永不打断开发。

### 配置自己的身份（关键，一次性）

每个额度池/账号设置一个稳定标签，例如在工作号与个人号之间切换：

```bash
# 方式 A：环境变量（推荐，按启动场景切换）
export HANDOFF_IDENTITY=claude:work      # Claude 工作号
export HANDOFF_IDENTITY=claude:personal  # Claude 个人号
export HANDOFF_IDENTITY=codex:plus       # Codex 账号

# 方式 B：本机固定身份（写 .handoff/identity.local.json，gitignore）
python "C:/Users/26024/.workbuddy-handoff/scripts/identity.py" --set claude:work

# 查看当前身份与同步决策
python "C:/Users/26024/.workbuddy-handoff/scripts/identity.py"
python "C:/Users/26024/.workbuddy-handoff/scripts/identity.py" --decide
```

> 若 multiple 平台都想区分「同工具不同账号」，务必用 `HANDOFF_IDENTITY` 显式命名；只靠平台名无法区分同一工具的两个账号。

## 开发纪律（全程）

- **最小 diff 原则**：不顺手重构、不改动与当前任务无关的文件。
- **里程碑化**：每完成一个可独立验证的单元就提交，commit 点天然就是交接点。
- **负面约束优先**：踩过的坑以「禁止用 X，原因 Y，改用 Z」的形式写进 `DECISIONS.md`。
- **代码即记忆**：关键约束尽量落成测试或 lint，而不是只写文档。
- **先提交代码，再写交接**：绝不留未跟踪文件（untracked 在 `git diff` 里看不见，交接即丢）。

## 收工 / 中断前协议（额度告急、上下文将满、任务暂停时）

1. 收敛：跑一遍「验证方式」，半成品标 `TODO`，失败尝试写进 `试过但放弃`。
2. 填写 `HANDOFF.md` 的**语义区**（`SEMANTIC` 标记之间），尤其是「下一步」写成可执行命令 + 预期结果。
3. 运行 `python "C:/Users/26024/.workbuddy-handoff/scripts/checkpoint.py" --agent <你的工具名>`：
   自动采集机械状态、原子写入交接文件、将全部代码（含未跟踪文件）打成 WIP commit、重置认领锁为待认领。
4. 不要手写 `MECHANICAL` 标记之间的内容，它由脚本生成。

## 中断信号分流（别把所有中断都当成换工具）

| 信号 | 判断 | 处置 |
|---|---|---|
| 上下文将满 / 模型开始遗忘 | 上下文窗口问题 | 同平台压缩或重开会话，不必跨平台 |
| 429 / RPM 限流 | 短时速率问题 | 退避重试或换模型档位，不必交接 |
| 额度 / 配额报错 | 真没钱了 | 执行收工协议，换另一个 Agent 接手 |

可用 `python "C:/Users/26024/.workbuddy-handoff/scripts/status.py" --signal <429|context|quota>` 查看分流建议。

## 隐私红线

- 交接文件、commit message 中**禁止出现**：密钥值、token、内网地址、客户数据、个人敏感信息。
- 环境清单只写变量名与服务端口，不写具体值。
- 敏感项目须确认目标平台在允许清单内，再执行交接。

## 命令速查

```bash
python "C:/Users/26024/.workbuddy-handoff/scripts/resume.py" --agent codex        # 接手：对账 + 认领（附环境校验）
python "C:/Users/26024/.workbuddy-handoff/scripts/checkpoint.py" --agent codex    # 交接：机械状态 + WIP commit + 解锁
python "C:/Users/26024/.workbuddy-handoff/scripts/status.py"                      # 查看当前交接与 git 状态
python "C:/Users/26024/.workbuddy-handoff/scripts/status.py" --signal quota --record  # 记录额度信号，下一次 Stop 自动交接
python "C:/Users/26024/.workbuddy-handoff/scripts/status.py" --signal 429         # 中断信号分流建议
python "C:/Users/26024/.workbuddy-handoff/scripts/envcheck.py" --strict           # 环境清单校验（不泄密）
python "C:/Users/26024/.workbuddy-handoff/scripts/freeze.py"                      # 冻结清单比对（违规 exit 2）
python "C:/Users/26024/.workbuddy-handoff/scripts/hook.py" --event stop --agent codex  # 手动触发某 hook 事件（调试）
python "C:/Users/26024/.workbuddy-handoff/scripts/identity.py" --decide               # 查看当前身份与同步决策
python "C:/Users/26024/.workbuddy-handoff/scripts/identity.py" --probe                # 查看进程版本信号与指纹（对比国内/国际版）
python "C:/Users/26024/.workbuddy-handoff/scripts/identity.py" --set claude:work      # 设置本机身份
```

## P2：隐私护栏、额度池编排、硬杀基准

- **隐私护栏** `scripts/privacy.py`：扫描密钥/token/内网地址等（报告仅显示脱敏片段 `sk-****456`），
  并在交接前校验目标身份是否在 `.handoff/privacy.json` 的 `allowed_targets` 白名单。
  `action=block` 时命中敏感信息将阻断 checkpoint；白名单外目标会阻断 resume。
- **额度池编排** `scripts/orchestrator.py`：维护多平台/账号额度池状态（`.handoff/pools.json`），
  `mark <id> --exhausted` 标记额度耗尽，`next` 自动推荐下一个可用池并生成 headless worker 命令
  （`claude -p` / `codex exec`）。默认只生成命令不执行，人在回路。
- **硬杀基准** `scripts/bench.py`：在临时沙盒模拟推进到一半硬杀（不 checkpoint）、换身份接手，
  度量接续成功率、未跟踪文件保全、崩溃接管等 7 项指标，报告写入 `.handoff/bench-report.json`。
  当前 21/21 = 100%。

```bash
python "C:/Users/26024/.workbuddy-handoff/scripts/privacy.py" --scan              # 敏感信息扫描（脱敏）
python "C:/Users/26024/.workbuddy-handoff/scripts/privacy.py" --target claude:work  # 目标白名单校验
python "C:/Users/26024/.workbuddy-handoff/scripts/orchestrator.py" list           # 额度池状态
python "C:/Users/26024/.workbuddy-handoff/scripts/orchestrator.py" mark codex:plus --exhausted   # 标记额度用完
python "C:/Users/26024/.workbuddy-handoff/scripts/orchestrator.py" next --with-cmd               # 推荐下一池 + worker 命令
python "C:/Users/26024/.workbuddy-handoff/scripts/bench.py" --milestones 3        # 硬杀基准测试
```

## 把交接能力接入其它项目（两种模式）

核心分层：**能力层**（scripts + hook + skill）可全局装一次；**数据层**（每项目的 `HANDOFF.md` /
`.handoff/state.json` / git）必须每项目一份。`common.detect_root()` 让一份全局脚本按当前工作目录自动定位项目。

### 模式 A：全局装一次，所有项目复用（推荐）

```bash
python "C:/Users/26024/.workbuddy-handoff/scripts/global_install.py" --dry-run   # 预览
python "C:/Users/26024/.workbuddy-handoff/scripts/global_install.py"             # 装一次：全局脚本 + 用户级 hook + 用户级 skill
```
装一次后，任何新项目**一条命令**完成建档 + 首个开发者标签（安全预检 → 轻量建档 → checkpoint）：
```bash
python "C:/Users/26024/.workbuddy-handoff/scripts/quickstart.py" "<项目目录>"
# 未跟踪临时文件过多时：加 --auto-ignore（只追加安全忽略项，不删文件）
# 批量：--scan "D:/workbuddy-proj" 预览，加 --apply 批量接入
```
也可手动分两步：`install.py --light "<项目目录>"` → 在该目录 `checkpoint.py`。
**对话触发（无需记命令）**：`global_install.py` 已在三个平台写入全局触发约定——WorkBuddy 用户级 skill
`cross-agent-handoff`、Codex `~/.codex/AGENTS.md`、Claude Code `~/.claude/CLAUDE.md`（合并，不覆盖原内容）。
在任意平台说「交接 / 建档 / 接入交接协议」，agent 会自主执行上述 `quickstart.py` 安装协议或对账。
卸载用户级 hook：`python "C:/Users/26024/.workbuddy-handoff/scripts/global_install.py" --uninstall`（保留全局脚本与 skill）。

### 模式 B：单项目完整接入（不装全局，项目自包含）

```bash
python "C:/Users/26024/.workbuddy-handoff/scripts/install.py" --target "D:/workbuddy-proj/interview-assist" --dry-run
python "C:/Users/26024/.workbuddy-handoff/scripts/install.py" --target "D:/workbuddy-proj/interview-assist"
```
把 scripts + 协议 + 项目级 hook 全拷进目标项目，适合项目要独立迁移/无全局权限的场景。
两种模式都**合并而非覆盖**：保留已有 `.git`、`CLAUDE.md`、`.gitignore`、hook 配置；已存在的
`HANDOFF.md` / `state.json` 默认跳过（`--force` 才覆盖）。

接入后流程一致：首次 `checkpoint.py` 打上开发者标签 → 另一版打开同目录自动识别身份变化并触发
`resume.py` 对账。多个项目各有各的状态，互不串扰。

## 安装 hook（一次性）

- **Claude Code**：项目根 `.claude/settings.json` 已配好，重启即生效。
- **Codex**：项目根 `.codex/hooks.json` 已配好，需 `codex` 中 `/hooks` 审阅并信任一次（按哈希，改动后需重信任）。
- 其他平台：无 hook API 时按上述命令手动执行，协议同样成立。
