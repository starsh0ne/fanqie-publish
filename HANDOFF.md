# HANDOFF

> 跨 Agent 交接的唯一真相源。开工先读本文件，收工前更新语义区并运行 `checkpoint.py`。
> `SEMANTIC` 区由 Agent 维护；`MECHANICAL` 区由脚本自动生成，请勿手改。

<!-- HANDOFF:SEMANTIC:START -->
## 目标 / 验收
fanqie-publish：番茄小说 + 起点中文网章节批量发布工具（本地浏览器驱动填表，非伪造签名）。v1.0.5 为公开仓库开箱即用版本。
验收：跨 Agent（WorkBuddy 国内版/国际版、Codex、Claude Code）接续时不重做、不丢状态、工作区干净；发布前 `node server.test.mjs` 全 PASS，真实发布只由人工确认后触发；陌生人下载 ZIP 仅凭 `MANUAL.md` 即可完成安装、平台切换、检测与预览发布。

## 已完成（勿重做）
- 交接协议已接入：`git init`、`.gitignore`、`AGENTS.md`、`CLAUDE.md`、`.handoff/`、`HANDOFF.md`；当前 `workbuddy:intl / pending`。
- 版本基线：`v1.0.0` 冻结核心代码（`.handoff/freeze.json` 12 项）；`v1.0.5` 为最新冻结基线（含开箱即用、登录/平台切换、发布链路与章节目录导入修复），`freeze.py` PASS。
- 独立手册 `MANUAL.md`（章节文件名/`【第N章 完】` 规范、双平台 URL 示例、配置字段、扫码登录、检测续发、安全阀、平台规则、故障排查）与精简 `README.md` 已交付；AGENTS.md/HANDOFF.md 中个人绝对路径已改为通用写法。
- 开箱即用修复（v1.0.1）：新增 `sample-chapters/` 3 章合规示例，模板 `chapter_dir=./sample-chapters`；`server.mjs` 新增 `reportFor()` 自动按需调用 `preflight.mjs` 生成 `extracted/report.json`（mock 模式仅内存不落盘），修复新用户首次打开/切换起点平台时报 `ENOENT report.json` 的问题；`panel.html` 显示报告提示并移除真实 CBID 占位。
- 登录与平台切换修复（v1.0.2）：`package.json` 将 `puppeteer-core` 从 MCP 的可选依赖提升为项目直接依赖（^25.14.0，Node >=22.12），避免 ZIP 用户扫码登录报 `Cannot find package 'puppeteer-core'`；`server.mjs` 的 `getQCfg()` 在缺少 `qidian-config.json` 时回退到示例模板，避免 `/api/status?platform=qidian` 500；`launchBrowser()` 给出缺失依赖的明确提示；`panel.html` 切换平台时立刻应用 UI，且状态接口失败不再把下拉框伪装回番茄或沿用番茄平台发登录请求。
- 发布链路修复（v1.0.3）：`server.mjs` 的 `reportFor()` 自动补齐 `extracted/*.txt` 正文（供发布脚本读取），`handleQidianPublish()` 落盘起点配置并传入探测到的 Chrome 路径，`detectChrome()` 支持按平台回写 `chrome_path`，`spawnJson()` 增加超时保护，`applyPublishResult()` 优先显示子进程真实错误，`panel.html` 在完成日志中输出失败原因；`publish.mjs` 对浏览器/登录失效等确定性错误立即暂停（不再 60s×3 重试卡死）；`qidian-publish.mjs` 自动探测 Chrome 并补全 `page-not-ready` 占位符；`server.test.mjs` 的线上校准改为显式 opt-in，保证新环境确定性 ALL PASS。真实 Chrome 实测两平台二次确认后均能自动拉起浏览器发布页，伪造会话下分别返回「cookies 已失效」/「页面未就绪或会话失效」明确提示。
- 章节导入修复（v1.0.5）：Edge/Chrome `webkitdirectory` 文件夹选择器会过滤掉全部 `.md`/`.txt`（显示「没有与搜索条件匹配的项」）且 `File.path` 已移除，只能拿到文件夹名 `chapters` → 相对路径解析到程序目录导致「本地 0 章 / 待发 0 章」；`panel.html` 改为普通多文件选择器（`accept=".md,.txt" multiple`），读取所选文件内容 POST 到新接口 `/api/import-chapters`，服务端写入相对 ASCII 目录 `./.panel-selected-chapters`（已 gitignore）并自动设为当前 `chapter_dir`、重建报告与正文；`server.test.mjs` 新增导入回归用例；`MANUAL.md` 同步两种方式说明。
- 章节目录切换修复（v1.0.4）：`server.mjs` 的 `syncExtractedBodies()` 在每次使用报告时按当前目录强制覆盖并清理旧 `extracted/*.txt`（v1.0.3 只在文件不存在时补齐，导致换目录后仍上传示例正文）；`reportFor()` 仅在报告的 `chapterDir` 与当前目录一致时复用缓存；`/api/config` 保存后立即重建报告并返回 `chapterCount`/`warning`；`preflight.mjs` 的 `writeExtracted()` 同样同步清理旧预览并只写纯正文（去掉重复标题行）；`panel.html` 的目录选择器给出文件夹选择器说明与识别到的章节文件清单，并展示保存后的目录诊断。
- 双平台图形面板与发布链路：`server.mjs` + `panel.html` + `publish.mjs`（番茄）、`qidian-publish.mjs`（起点，默认单卷模式）；`start.bat` / `start.sh` 监听 127.0.0.1。
- 公开仓库脱敏：`config.json` / `qidian-config.json` / `extracted/` / 进度文件已从版本库移出并加入 `.gitignore`；提供 `config.example.json`、`qidian-config.example.json`、空结构 `title-overrides.json` / `volume-map.json`；旧开发日志本地保留为 `README.dev.md`（已忽略）。真实本地配置另备份为 `*.local.json`。

## 进行中
- `https://github.com/starsh0ne/fanqie-publish`（main 分支 + `v1.0.0` / `v1.0.1` / `v1.0.2` / `v1.0.3` / `v1.0.4` 标签，脱敏单基线历史；本地 `legacy-history` 分支保留原始历史备查）。真实章节发布与否由人工决定。

## 下一步（可执行命令）
1. 开工对账：`python "$HOME/.workbuddy-handoff/scripts/resume.py"`（若 `decision=cold` 则按 HANDOFF.md 复述状态再动手）。
2. 可移植验证基线：`node server.test.mjs` 与 `node preflight.mjs`（在示例目录）；`qidian.test.mjs` 依赖未发布的 90 章真实稿件，仅原作者本地可跑。
3. 只在人工确认后启动面板 `bash start.sh` / `start.bat`，扫码登录 → 检测已发布章节 → 预览 → 二次确认发布；发布脚本默认 `confirm=false`，`use_ai=false` 不得改。
4. 收工或额度告急：更新本语义区 → `python "$HOME/.workbuddy-handoff/scripts/checkpoint.py"` → `python "$HOME/.workbuddy-handoff/scripts/orchestrator.py" next`。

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
- 交接协议：`python "$HOME/.workbuddy-handoff/scripts/status.py"`、`identity.py --decide`、`resume.py`、`checkpoint.py`；工作区 clean 且产生 WIP commit。
- 项目回归：`node server.test.mjs`、`node preflight.mjs`（示例目录 allPass=true）、`node server.mjs --mock`；`MANUAL.md` 第 8 节的 ASCII 与 JSON 校验命令。
- ZIP 新用户端到端：在独立临时目录用 `git archive origin/main | tar -x` 展开 → `npm install` → 仅复制 `config.example.json`（故意不复制 qidian-config.json）→ 启动面板核对双平台 status/check 均 200 且 totalLocal=3、`extracted/report.json` 自动生成、`require.resolve('puppeteer-core')` 成功、带无效 Chrome 路径调用双平台 `/api/login` 均进入浏览器启动阶段且报错文案按平台区分 → `publish.mjs --dry-run` 与 `qidian-publish.mjs --dry-run` 均 networkCalls=0。

## 冻结清单（非人工确认不得改动）
版本基线 v1.0.5，与 .handoff/freeze.json 一致；真实小说源目录只读、全局 mcp.json 不自动写；发布配置为脱敏模板，真实个人配置仅留本地。安全阀 use_ai=false、confirm=false 起步。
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
- 采集时间：2026-12-28T13:11:08+08:00
- 说明：以下为交接瞬间的现场快照，全部代码改动将由本次 checkpoint 固化为 WIP commit，接手时工作区应为干净。
- 分支：`main`
- HEAD：`964a661`
- 变更文件数：1（其中未跟踪 0 个）

### 未跟踪文件（交接前须纳入 WIP commit）
- 无

### git status --porcelain
```
(clean)
```

### 最近 5 次提交
```
964a661 v1.0.5: import selected chapter files directly instead of broken folder picker
93d745b v1.0.4: sync extracted bodies on chapter dir change, improve directory picker
2f57651 wip: checkpoint handoff #2ba9f6b17a (workbuddy:intl)
b191ed3 v1.0.3: fast-fail deterministic publish errors, fill qidian page-not-ready, deterministic test
58790ae wip: checkpoint handoff #d982fb22b1 (workbuddy:intl)
```

### diff --stat（工作区 / 暂存区）
```
(无未暂存改动)

---

(无已暂存改动)
```

### 冻结清单比对
- 冻结模式：preflight.mjs, extract.mjs, publish.mjs, qidian-publish.mjs, server.mjs, server.test.mjs, qidian.test.mjs, panel.html, i18n.zh.json, start.bat, start.sh, package.json
- 结果：PASS（未触碰冻结文件）
<!-- HANDOFF:MECHANICAL:END -->
