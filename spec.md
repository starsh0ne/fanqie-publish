# spec.md — 探索性测试缺陷修复规格

> 版本目标：v1.0.6（基于 v1.0.5 基线，含 P2-7 ~ P2-13 用户实测修复）
> 授权：用户于 2026-12-28 明确要求「先按这几个问题写 spec.md，然后按计划修复」，据此解除 `.handoff/freeze.json` 对本轮修复涉及运行时代码的冻结；其余文件遵守最小 diff 原则。
> 基线证据：`node server.test.mjs` 26 PASS + 1 SKIP；隔离临时副本动态探针复现 P0-1 / P0-2 / P1-1 / P1-3 / P1-4 / P2-1。

## 1. 全局约束（不可违反）

1. 所有 `.mjs` / `.bat` / `.sh` 源码保持**纯 ASCII**（非 ASCII 字符数 == 0）；中文文案只放 `i18n.zh.json` 或 `panel.html`。
2. `use_ai` 必须 `false`；写操作默认 `confirm=false`，`--dry-run`/预览绝不联网、绝不写进度文件；不破解验证码/滑块；不自动改全局 `mcp.json`；源章节目录全程只读。
3. 真实登录凭据、书本 ID、书名不进公开模板、测试与文档；中文路径只写在 UTF-8 JSON 配置，不内联进源码或命令行。
4. 最小 diff：不顺手重构、不改与缺陷无关的逻辑；所有写入优先用现有 `jwrite`/`logEvent` 风格与现有 i18n 键。
5. 无法在真实平台验证的改动，用合成 fixture / 本地 HTTP stub 验证其状态机，并在结果中如实标注未做真实平台提交。

## 2. 缺陷登记表与修复方案

### P0 高危

| ID | 位置 | 根因 | 修复方案 | 验收标准 |
|---|---|---|---|---|
| **P0-1** 报告缓存不随源稿刷新 | `server.mjs:60-100` `reportFor()`、`syncExtractedBodies()`、`handleConfig()`、`handleQidianConfig()` | 仅当 `report.json` 的 `chapterDir` 与当前目录不符时才重建；目录相同就直接复用旧报告，且把旧正文写回 `extracted/*.txt` | 引入源目录指纹（递归统计 `.md/.txt` 的 `filename + size + mtimeMs`）；报告记录 `dirSignature`；不匹配则删除旧报告/缓存并重建 `preflight.mjs`；`syncExtractedBodies()` 仅在报告签名有效时同步；**普通格式章节报告不含 `body`，同步时从只读源稿按「去标题行」规则补出纯正文**；`handleConfig` 保存设置强制使当前目录报告失效并重建 | 修改任一章标题/正文或新增章节后，`GET /api/status`、点「保存设置」、点「检测」任一操作都能看到新标题与新正文，`extracted/*.txt` 与源稿一致（含中文数字标题的普通格式），无旧文件残留 |
| **P0-2** 线上检测失败静默降级 | `server.mjs:273-326` `refreshOnline()`、`427-461` `refreshQidianOnline()`、`1014-1022` `handleCheck()`、`1107-1163` `handlePublish()`、`1047-1105` `handleQidianPublish()` | fetch 超时/异常/非 JSON/空响应一律 `return []`，`computeCheck` 得出 `resumeFrom=1`，`/api/check` 仍 `ok:true` | `refreshOnline`/`refreshQidianOnline` 返回 `{ ok, nos/total, error }` 结构；失败时 `global.__onlineError` 置位；`/api/check` 返回 `ok:false` 与明确 `message`；`/api/publish` 在 confirm 前检查 `__onlineError`，有错直接返回 `ok:false, paused:{reason:'online-check-failed'}`，**不 spawn 发布子进程**；预览分支保留只读但不因失败伪装成 0 章；`panel.html` 检测/发布失败时显示错误 | stub 返回 500/不可达/非法 JSON 时，`/api/check` 非 200 或 `ok:false`，`resumeFrom` 不参与发布决策；`/api/publish{confirm:true}` `networkCalls=0`、无子进程、日志明确提示；恢复后正常续发 |
| **P0-3** 起点 4s 超时无条件二次点击 | `qidian-publish.mjs:731-763` `confirmPublish()` | 首次 `page.click(sureSel)` 后 4s 未捕获响应即再次 `el.click()`，首次生效但响应慢会重复提交 | 彻底移除二次点击补偿路径；等待阈值提高到 8s，超时后记录弹窗/open 与 `#ccid` 状态并抛出 `publish-no-response` 暂停等待人工核对（起点重复提交不可撤销，弹窗仍未关闭不足以证明首次点击失败） | 慢响应或无响应 stub 场景均只触发 1 次 `btn-send-sure` click，日志出现 `publish-no-response` 且批次暂停 |
| **P0-4** 脱敏不彻底 / 明文有效会话 | `config.example.json:2-4`、`server.test.mjs:99-104`、工作区 `publish-session.json` / `qidian-session.json` | 模板与测试残留真实 `book_id` 与书名；登录态明文落盘且 24h 有效 | 模板与 `server.test.mjs` 全部改为占位 ID 与占位书名（不泄露真实数据）；会话文件仅保留 gitignore 与 `MANUAL.md` 中「含有效登录凭据、不外传、用后清理」的明确警告；不把真实会话纳入任何提交/打包；面板与文档不展示 Cookie 值。工作区已有真实会话文件**不删除**（属用户本地凭据，由用户自行处置），只在报告中提示风险 | ASCII/JSON 校验通过；模板/测试中搜索不到真实 ID 与书名；`server.test.mjs` 仍 ALL PASS |

### P1 中危

| ID | 位置 | 根因 | 修复方案 | 验收标准 |
|---|---|---|---|---|
| **P1-1** 预览仍联网 | `server.mjs:1051, 1114` | `refreshOnline` 在 `if (!confirm)` 之前执行 | 仅在 `confirm === true` 时刷新线上；预览分支只基于本地报告与本地进度生成清单，返回 `message:'preview only: no network call, no submit'` | 预览期间本地 HTTP stub 命中数 == 0；预览清单仍正确 |
| **P1-2** 预填 `chrome_path` 阻断探测 | `config.example.json:65`、`server.mjs:216-228` | 模板写死 Edge 路径，`detectChrome` 命中 `configured` 即返回，不再探测标准路径 | 模板 `chrome_path` 置空；`detectChrome` 若 `configured` 不存在则继续遍历标准候选路径（仍优先 env > config），找到后回写 | 配置里填不存在的路径时，若本机有 Chrome/Edge 仍返回 `source:'detected', exists:true`；确实找不到才报明确缺失错误 |
| **P1-3** 番茄模板默认目录不存在 | `config.example.json:6` | `chapter_dir="chapters"` 而非 `./sample-chapters` | 改为 `./sample-chapters` | 全新副本 `node preflight.mjs` 输出 `allPass=true`、退出码 0；面板首次打开番茄 `totalLocal=3` |
| **P1-4** CLI dry-run 忽略 `--from/--count` | `publish.mjs:441-446`、`qidian-publish.mjs:1510-1515` | 提前 return 使范围过滤未执行 | 在 dry-run 分支对 `pending` 应用同样的 `doneNumbers / fromNo / countLimit` 过滤；`submitPlan`/`summary` 反映本次范围，并输出 `from/to/requested` 字段；无范围参数时行为与原来一致 | `--dry-run --from 2 --count 1` 输出 1 章第 2 章，且与 `--simulate --from 2 --count 1` 一致；纯 `--dry-run` 仍输出全量、零写文件 |
| **P1-5** 并发发布无互斥 | `server.mjs`、`panel.html:287-315` | 服务端与面板均无 in-flight 锁 | 服务端模块级 `let publishing = false`（按平台各一个或全局互斥），`handlePublish`/`handleQidianPublish` 进入时检查并返回 `409` 风格 `{ok:false,message:'...in progress'}`、`finally` 释放；面板确认后立即禁用「批量发布」按钮，完成后恢复 | 并发两次 `/api/publish{confirm:true}` 只有一次进入子进程，第二次立即返回 busy；UI 连点不产生第二个请求 |
| **P1-6** 异常路径仍 60s×3 重试 | `publish.mjs:618-628, 227-233` | `isFatalBrowserError` 未用于 catch 异常路径 | catch 分支先检查 `isFatalBrowserError({data:{message:String(e)}}, e)`，命中则与 `!r.ok` 分支同样立即暂停、记 `browser-error`、不重试 | 抛出 `Failed to launch` / `puppeteer` / `cookies 已失效` 时 `retryPublish` 不执行、无 60s sleep、立即返回 paused |
| **P1-7** 起点校准硬编码 90 章 | `qidian-publish.mjs:903-906` | `maxNo > 90` 视为非法 | 改为基于本地计划最大章号 `maxLocal = max(plan.chapters[].chapterNo)` 校验 `maxNo <= maxLocal`（不再写死 90），同时保留 `contiguous` 校验 | 120 章计划、线上已发 100 章时校准成功；线上章号超过本地计划时仍拒绝校准 |

### P2 低危与文档偏差

| ID | 位置 | 修复方案 | 验收标准 |
|---|---|---|---|
| **P2-1** 面板日志 XSS 面 | `panel.html:147-152` | 新增 `esc()` HTML 转义函数，`log()` 中所有动态文本经 `esc()` 处理；`setBadge` 中的 `src` 同样转义 | `warning` 含 `<img src=x onerror=...>` 时日志显示字面文本，无 DOM 注入 |
| **P2-2** 面板忽略失败响应 | `panel.html:266-275, 287-290` | `/api/config` 与 `/api/publish` 先判 `r.ok === false` 并 `log('[错误] '+...)` 后返回，不显示「已保存」「无待发章节」 | 服务端 500 时面板显示真实错误 |
| **P2-3** 配置解析无容错 | `server.mjs:127` 等 | `jread` 封装为带明确错误的 `loadJsonOrThrow(ctx)`；启动与 `detectChrome` 回写配置均加 try/catch，避免整体崩溃/500 | 损坏 `config.json` 时启动或接口给出可读错误而非崩溃堆栈 |
| **P2-4** 判重/核验收敛 | `publish.mjs:246-284`、`qidian-publish.mjs:677-698` | `verifyOnline` 优先精确 `item_list` 章号；`total_count` 兜底仅在 `item_list` 为空时启用；起点 `alreadyPublishedByTitle` 排除导航/按钮等噪音并保留失败日志 | 精确列表存在时不依赖 `total_count` 误判 |
| **P2-5** 文档与一致性 | `MANUAL.md`、`HANDOFF.md`、`README.md` | 修正 `preflight.mjs` 写 `extracted/*.txt` 的表述（需 `--extract-dir` 或用 `extract.mjs`）；补会话凭据安全提示；`HANDOFF.md` 语义区记录 v1.0.5 修复摘要（保留 MECHANICAL 区不手改） | 手册命令与实际输出一致 |
| **P2-6** 起点中文数字标题正则 | `i18n.zh.json`、`config.example.json`、`qidian-config.example.json` | `source_title_regex` 由 `^第(\d+)章` 扩展为支持中文数字；避免「第一章 示例标题」被拼成「第1章 第一章 示例标题」 | 对中文数字标题的章节，起点 dry-run `finalTitle` 为「第1章 示例标题」 |

## 3. 分阶段执行计划

- **阶段 A（P0-1 ~ P0-4）**：数据一致性与发布安全，先改 `server.mjs`、`qidian-publish.mjs`、`config.example.json`、`server.test.mjs`；完成后跑隔离探针验证。
- **阶段 B（P1-1 ~ P1-7）**：承诺对齐与健壮性，改 `server.mjs`、`publish.mjs`、`qidian-publish.mjs`、`panel.html`、`config.example.json`。
- **阶段 C（P2-1 ~ P2-5）**：前端与文档收尾。
- **阶段 D**：在 `server.test.mjs` 增补回归用例（缓存刷新、线上失败拒发、预览零联网、范围过滤、并发互斥、会话/配置容错、XSS），执行全量验证。

## 4. 验证矩阵

| 命令 / 场景 | 期望 |
|---|---|
| `node server.test.mjs` | ALL PASS（含新增用例） |
| `node preflight.mjs` | `summary.allPass=true`，exit 0 |
| `node preflight.mjs --chapter-dir ./test-fixtures` | exit 1，6 章 / 224 字 / gaps[4] |
| `node publish.mjs --dry-run --from 2 --count 1` | submitPlan 1 章（第 2 章），`networkCalls=0`，无进度文件写入 |
| `node qidian-publish.mjs --dry-run --from 2 --count 1` | 同上，`networkCalls=0` |
| ASCII / JSON 校验（MANUAL 8.1） | 所有源码 0 个非 ASCII；模板与 JSON 均可解析 |
| 隔离临时副本探针 | 预览 stub 命中 0；改源稿后报告刷新；线上失败拒绝 confirm；并发仅 1 个子进程 |

## 4.1 追加修复（用户实测反馈，2026-12-28 21:05）

| ID | 现象 | 根因 | 修复 | 验收 |
|---|---|---|---|---|
| **P2-7** | 已登录时点「扫码登录」后按钮停在「等待扫码…」，无扫码且长时间无反馈 | `/api/login` 无条件启动 puppeteer 并等待最长 180s；前端无确认与取消 | `handleLogin()`/`handleQidianLogin()` 在会话有效且 `force!==true` 时立即返回 `alreadyValid`；前端已登录先弹窗确认，等待期间按钮变「取消扫码」并 `AbortController` 中止请求；服务端监听 `res.close` 关闭扫码浏览器 | 已登录点登录 0 秒返回且不开浏览器；取消后原会话不变 |
| **P2-8** | 「选择目录」系统选择器里文件夹显示为空，看不到章节文件；选中后只得到文件夹名 `chapters`，保存报 `chapterDirMissing: D:\fanqie-publish\chapters`；改用的自定义弹窗在路径无效时一片空白、不知如何操作 | `webkitdirectory` 是文件夹选择器（FOS_PICKFOLDERS），不列文件、不暴露绝对路径；`/api/config` 直接把相对名落盘；自定义弹窗对不存在路径直接早退 | 保留系统「选择目录」为**默认**（用户反馈其更熟悉），选中后调用 `POST /api/resolve-dir` 按目录名+文件名/大小自动定位绝对路径并保存；另设「浏览文件」可选入口，`server.mjs` 的 `GET /api/dirs` 在路径不存在时回退到最近存在的目录并显示醒目的提示条与可点快捷入口，绝不空白；`/api/config` 对不存在的相对目录自动补齐唯一候选，找不到则拒绝保存 | 系统选择器选中 `chapters` 自动写入 `D:\Desktop\chapters` 并生成 `extracted/*.txt`；「浏览文件」可见 3 个 `.md` 且无效路径时仍可点选目录 |

| **P2-9** | 起点单卷模式发布第 1 章报 `[page-not-ready] Waiting for selector 'a.volume-list' failed，未判定为卷名不匹配`，实际不应匹配卷名、直接在已有/默认卷发布；且 `publish_page` 仍是未替换的 `REPLACE_WITH_CBID` 模板 URL | `submitQidianChapter()` 在 `single_volume_mode=true` 时仍先 `waitForPublishModel()` 等 `a.volume-list` / `_model.publishVolumeList`，且 `defaultVolumeOk()` 读卷文本；`publishUrl()` 原样返回 `publish_page` 占位符，导致打开无效页面 | 单卷分支彻底移除卷模型等待与卷名校验，记 `default-volume-direct`，由标题/正文选择器（`setField`）作为页面就绪信号；`publishUrl()` 与 `openVolumeDialog()` 在 `publish_page` 含 `REPLACE_WITH_CBID` 时从 `cbid`/`book_url` 生成真实发布页；`/api/config` 保存起点配置时自动把模板 URL 中的 CBID 占位符替换为解析出的 CBID | 页面无 `a.volume-list`、卷文本为空时仍能提交至默认卷；独立页面桩探针 `NO-VOLUME PROBE PASS`；`/api/config` 后 `publish_page` 不再含占位符 |
| **P2-10** | 番茄线上已有 3 章曾因 `REPLACE_WITH_BOOK_ID` 占位符返回 `code:-2` 被当成「线上 0 章」，且启动未检测时状态页报 0 | ① `config.json` 的 `chapter_list_endpoint` 残留占位符；② `refreshOnline()` 未检查业务 `code`；③ 启动后 `__onlineCache=[]` 无「未检测」态 | `materializeBookPlaceholders()` 自动补齐 `REPLACE_WITH_BOOK_ID` 并落盘；`refreshOnline()` 对业务 `code!=0` 显式判失败并阻止 confirm；新增 `onlineLoaded`，未检测时面板显示「未检测」；日志解释「已提交但线上未显示（审核中）」 | 番茄 `/api/check` 返回 `onlineTotal=3, publishedCount=3, resumeFrom=4, pendingCount=0`；`code=-2` 返回 `ok:false` 且拒绝 confirm；新增 2 条回归用例 |
| **P2-11** | 起点报「chapter_list API error code=1000000」，确认发布被 `online-check-failed` 挡住；番茄正常无误 | P2-10 把番茄的「成功码 0」规则套到 `parseQidianVolumes()`，但起点 Contentv3 接口成功码是 `returnCode/code = 1000000`（`qidian-publish.mjs` 全篇按 `returnCode===1000000` 判成功），导致「成功、线上 0 章」被误判成 API 失败 | `parseQidianVolumes()` 同时检查 `returnCode` 与 `code`，接受 `1000000`（及合成夹具的 `0`）为成功，其他码才显式报错并阻止 confirm；面板检测日志改为按当前平台输出「续发起点/番茄」 | 起点实测 `/api/check` `ok:true, onlineTotal=0, onlineVolumes=2, resumeFrom=1, pendingCount=3`，预览零联网；`/qok` 返回 2 章时 `resumeFrom=3`；`/qerr` 返回 `1000001` 时拒发；真实起点编辑页只读探针确认 `#inputTitle`/正文/发布按钮就绪 |
| **P2-12** | 新书线上 0 章时首章发布会弹「阅文集团作家创作须知」，需先勾选 `#creationConfirm` 再点「同意」才能继续 | 原 `handleCreationNotice()` 只检测一次（弹窗异步渲染易漏），用 `page.click('#creationConfirm')` 在复选框被样式遮挡时可能失败；站点 CSS 对未勾选状态设 `pointer-events:none`，导致「同意」点击无效果且流程卡死 | 轮询等待须知弹窗或发布确认框；通过 DOM 触达 `#creationConfirm`（必要时点 `label[for="creationConfirm"]`）勾选并记录 `creation-check`；等 CSS 恢复后点「同意」并验证弹窗已消失，否则抛 `creation-notice-still-open` 暂停，避免带着阻塞弹窗进入提交 | 隔离桩探针 `creation-check checked:true` + `creation-agreed checked:true` + `paused:null` + 1 章 `submitted`；站点脚本/CSS 实测确认 `#creationConfirm`、`.ui-dialog-container`、`:checked~button` 与 `agreeToPublish()` 触发时机 |
| **P2-13** | 已进入「确认章节信息」弹窗却报 `publish-no-response: no publishChapter response after first click`，弹窗仍在、未发布 | `confirmPublish()` 用 `waitForSelector('.publish-form-dialog .btn-send-sure')` 只等 DOM 出现（实测弹窗出现后仅 0.75s 就点击），而站点在弹窗打开后异步做标题/字数校验，期间「确认发布」按钮带 `.disabled` 且 CSS `pointer-events:none`，点击被吞掉、从未发出 `publishChapter` 请求 | 新增 `readyFn` 轮询等待按钮 `!disabled`、无 `.disabled` class、`pointerEvents!=='none'`、可见且有布局矩形后才点击；超时记 `publish-confirm-not-ready` 与按钮/弹窗诊断并暂停不点击；`publish-no-response` 时额外记录当前可见弹窗文本；仍严守「首次点击后绝不二次点击」 | 真实编辑页带请求拦截探针：早点 `INTERCEPTED COUNT 0`，等 `readyFn` 后点 `INTERCEPTED publishChapter` 且 `COUNT 1`（请求已拦截未提交）；`qidian.test.mjs`/`server.test.mjs` 静态守卫与回归通过 |
| **P2-14** | 全新 clone 直接运行 CLI 预览报 `ENOENT: extracted/report.json` 或 `qidian-config.json`；README 不足以支撑陌生人开箱 | `preflight.mjs` 只把报告打到 stdout，不落盘 `report.json`；`publish.mjs`/`qidian-publish.mjs` 直接读取该文件；`qidian-publish.mjs` 也比 `publish.mjs` 少了模板配置回退 | 两个 CLI 新增 `ensureReport(cfg)`：报告不存在时离线执行 `preflight.mjs` 并写入 `report_file`；`qidian-publish.mjs` 的 `loadConfig()` 在无显式配置且本地配置缺失时回退到 `qidian-config.example.json`；重写 `README.md` 为完整安装/操作/排障指南，`.gitignore` 排除 `.workbuddy/`，`spec.md`/`HANDOFF.md` 去除真实路径与章节标题 | 干净导出树 + `npm ci`（120 包）后 `preflight.mjs` allPass=true、`server.test.mjs` ALL PASS、双平台 CLI `--dry-run` networkCalls=0、mock 面板检测与预览正常、非 ASCII 0、暂存区隐私命中 0 |
| **P2-15** | 独立环境保存真实书 URL 后检测仍报 `chapter_list API error code=-2: 参数有误` | `config.example.json` 的 `book_id` 是全 0 占位，启动时 `materializeBookPlaceholders()` 把 `chapter_list_endpoint` 的 `REPLACE_WITH_BOOK_ID` 替换成了全 0 并落盘；之后保存真实 `book_url` 只更新 `cfg.book_id`，全 0 端点不再是 `REPLACE_WITH_BOOK_ID`，无法跟随更新 | `materializeBookPlaceholders()` 排除全 0 / `REPLACE_WITH_*` 占位 `book_id`，拿到真实 ID 后同时替换 `REPLACE_WITH_BOOK_ID` 与 `chapter_list_endpoint` 中的 `book_id=0{10,}`；`publish.mjs` 的 `loadConfig()` 同步补齐；新增回归用例与静态守卫 | 独立环境重启后 `config.json` 的 `chapter_list_endpoint` 自动补齐为真实 `book_id`，`/api/check` 返回 `ok:true, onlineError:""`（不再 `code=-2`）；`server.test.mjs` ALL PASS |

## 5. 不做项与风险

- 不删除用户工作区的真实 `*-session.json` / `*-config.json` / `extracted/`，不修改真实小说源目录，不自动写全局 `mcp.json`。
- `qidian.test.mjs` 中的真实 CBID 已替换为占位数字；该测试仍与本地 `qidian-config.json` 配套、依赖原作者私有 90 章稿件与 `config.json`，仅原作者本地可跑（MANUAL 明确禁止新环境运行）。公开开箱自检链路（`config.example.json`、`qidian-config.example.json`、`server.test.mjs`、`preflight.mjs`、面板与 CLI dry-run）已彻底脱敏，在干净 git clone 中全通。
- 不做真实平台发布验证（需人工扫码与二次确认）；起点发布页 DOM 改动只能靠 stub 验证状态机。
- 交接脚本（`~/.workbuddy-handoff/scripts`）在当前环境缺失，无法执行 `checkpoint.py`；本地 git 已重新初始化并与远端 `main` 对齐，修复结论写在 `HANDOFF.md` 语义区，不伪造 MECHANICAL 快照。
