# HANDOFF

> 跨 Agent 交接的唯一真相源。开工先读本文件，收工前更新语义区并运行 `checkpoint.py`。
> `SEMANTIC` 区由 Agent 维护；`MECHANICAL` 区由脚本自动生成，请勿手改。

<!-- HANDOFF:SEMANTIC:START -->
## 目标 / 验收
fanqie-publish：番茄小说 + 起点中文网章节批量发布工具（本地浏览器驱动填表，非伪造签名）。v1.0.0 代码冻结，面向公开仓库交付。
验收：跨 Agent（WorkBuddy 国内版/国际版、Codex、Claude Code）接续时不重做、不丢状态、工作区干净；发布前 `node qidian.test.mjs` / `node server.test.mjs` 全 PASS，真实发布只由人工确认后触发；陌生人仅凭 `MANUAL.md` 可独立完成配置、预检与发布。

## 已完成（勿重做）
- 交接协议已接入：`git init`、`.gitignore`、`AGENTS.md`、`CLAUDE.md`、`.handoff/`、`HANDOFF.md`；当前 `workbuddy:intl / pending`。
- 版本冻结：tag `v1.0.0`（commit `85839ac`）与 `.handoff/freeze.json` 12 项核心代码/测试冻结清单，`freeze.py` PASS。
- 独立手册 `MANUAL.md`（章节文件名/`【第N章 完】` 规范、双平台 URL 示例、配置字段、扫码登录、检测续发、安全阀、平台规则、故障排查）与精简 `README.md` 已交付。
- 双平台图形面板与发布链路：`server.mjs` + `panel.html` + `publish.mjs`（番茄）、`qidian-publish.mjs`（起点，默认单卷模式）；`start.bat` / `start.sh` 监听 127.0.0.1。
- 回归自测：`node server.test.mjs`（番茄）、`node qidian.test.mjs`（起点）、`node server.mjs --mock` 已通过；核心 `.mjs` 源码 ASCII 约束保持。
- 公开仓库脱敏：`config.json` / `qidian-config.json` / `extracted/` / 进度文件已从版本库移出并加入 `.gitignore`；提供 `config.example.json`、`qidian-config.example.json`、空结构 `title-overrides.json` / `volume-map.json`；旧开发日志本地保留为 `README.dev.md`（已忽略）。真实本地配置另备份为 `*.local.json`。

## 进行中
- 已发布到 `https://github.com/starsh0ne/fanqie-publish`（main 分支 + v1.0.0 标签，36 个文件，脱敏单基线历史；本地 `legacy-history` 分支保留原始历史备查）。真实章节发布与否由人工决定。

## 下一步（可执行命令）
1. 开工对账：`python "C:/Users/26024/.workbuddy-handoff/scripts/resume.py"`（若 `decision=cold` 则按 HANDOFF.md 复述状态再动手）。
2. 验证基线：`cd D:/workbuddy-proj/fanqie-publish && node server.test.mjs && node qidian.test.mjs`。
3. 只在人工确认后启动面板 `bash start.sh` / `start.bat`，扫码登录 → 检测已发布章节 → 预览 → 二次确认发布；发布脚本默认 `confirm=false`，`use_ai=false` 不得改。
4. 收工或额度告急：更新本语义区 → `python "C:/Users/26024/.workbuddy-handoff/scripts/checkpoint.py"` → `python "C:/Users/26024/.workbuddy-handoff/scripts/orchestrator.py" next`。

## 卡点 / 风险
- 安全红线：`use_ai` 必须 `false`（人工原创选「否」）；写操作默认 `confirm=false`，仅人工核对后置 `true`；不破解/绕过滑块或验证码。
- 中文路径只写在 UTF-8 的 `config.json` / `qidian-config.json`，不得内联进 `.mjs` 源码或命令行；PowerShell 5.1 会 GBK 乱码。
- 番茄无章节排序接口，顺序 = 创建顺序，必须按章号升序发布；起点有公众章节 ≥20 秒间隔（默认 60s±10s）与风控建议每天 ≤10 章、新书正文分卷首章 ≥1000 字。
- 登录凭据、会话、真实配置、章节正文与进度文件均已在 `.gitignore` 中排除，不进公开仓库；`node_modules/` 同样忽略。

## 试过但放弃（gotchas）
- 放弃手机验证码 / 账号密码登录：触发滑块人机验证，自动化浏览器无法拖动；只走扫码登录。
- 番茄 CSRF token 不再从响应头 `x-ware-csrf-token` 或 `document.cookie` 取，只认请求头 `x-secsdk-csrf-token`。
- 放弃用 `book_list/v0` 的 `chapter_number` 判断已发布章数（恒为 0 不可靠），改用 `chapter_list/v1` 的 `total_count`。
- 起点旧分卷 URL `.../portal/booknovels/volume/CBID/...` 跳 404，且旧弹窗选择器 `.ui-dialog.volume-dialog` 0 命中；默认单卷模式跳过建卷逻辑。

## 验证方式
- 交接协议：`python "C:/Users/26024/.workbuddy-handoff/scripts/status.py"`、`identity.py --decide`、`resume.py`、`checkpoint.py`；工作区 clean 且产生 WIP commit。
- 项目回归：`node server.test.mjs`、`node qidian.test.mjs`、`node server.mjs --mock`；`MANUAL.md` 第 8 节的 ASCII 与 JSON 校验命令。

## 冻结清单（非人工确认不得改动）
版本基线 v1.0.0（commit 85839ac），与 .handoff/freeze.json 一致；真实小说源目录只读、全局 mcp.json 不自动写；发布配置为脱敏模板，真实个人配置仅留本地。安全阀 use_ai=false、confirm=false 起步。
- `preflight.mjs`
- `extract.mjs`
- `publish.mjs`
- `qidian-publish.mjs`
- `server.mjs`
- `server.test.mjs`
- `qidian.test.mjs`
- `panel.html`
- `i18n.zh.json`
- `start.bat`
- `start.sh`
- `package.json`

## 环境清单（只写变量名/服务，不写值）
- Node >= 20（实测 v22.23.4）、本机 Chrome 或 Edge、Python 3（交接脚本）、Git 2.x
- 可选环境变量：`FANQIE_CHROME_PATH`、`FANQIE_TEST_QIDIAN_NO_JITTER`、`FANQIE_TEST_QIDIAN_INTERVAL_NO_SLEEP`、`HANDOFF_IDENTITY`
<!-- HANDOFF:SEMANTIC:END -->

<!-- HANDOFF:MECHANICAL:START -->
- 采集时间：2026-12-27T16:16:54+08:00
- 说明：以下为交接瞬间的现场快照，全部代码改动将由本次 checkpoint 固化为 WIP commit，接手时工作区应为干净。
- 分支：`main`
- HEAD：`238c703`
- 变更文件数：1（其中未跟踪 0 个）

### 未跟踪文件（交接前须纳入 WIP commit）
- 无

### git status --porcelain
```
M HANDOFF.md
```

### 最近 5 次提交
```
238c703 v1.0.0: frozen fanqie + qidian chapter publisher with standalone manual
a8d8b3c v1.0.0: frozen fanqie + qidian chapter publisher with standalone manual
67c80f7 init: initialize repository
```

### diff --stat（工作区 / 暂存区）
```
HANDOFF.md | 2 +-
 1 file changed, 1 insertion(+), 1 deletion(-)

---

(无已暂存改动)
```

### 冻结清单比对
- 冻结模式：preflight.mjs, extract.mjs, publish.mjs, qidian-publish.mjs, server.mjs, server.test.mjs, qidian.test.mjs, panel.html, i18n.zh.json, start.bat, start.sh, package.json
- 结果：PASS（未触碰冻结文件）
<!-- HANDOFF:MECHANICAL:END -->
