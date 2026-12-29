# fanqie-publish 使用说明操作手册与约束规范

> 适用版本：v1.0.6（v1.0.5 + 登录/目录体验、起点单卷直发与业务码、首章创作须知、确认按钮就绪等实测修复，详见 `spec.md`）
> 适用平台：番茄小说（fanqienovel.com）、起点中文网（write.qq.com）
> 阅读对象：首次克隆本仓库、没有任何前置上下文的使用者。按本文从环境安装到真实发布逐步执行即可，无需阅读源码或历史开发日志。
>
> **重要声明**：本工具仅供**个人自有原创作品**省去手工填表。番茄/起点用户协议禁止自动化操作，合规与账号风险由使用者自行承担。工具通过驱动**本机真实浏览器**填表（不伪造签名、不破解验证码/滑块）；是否使用由你自行决定。

---

## 目录

1. [快速开始（10 分钟跑通）](#1-快速开始10-分钟跑通)
2. [章节源文件约束规范（最重要）](#2-章节源文件约束规范最重要)
3. [平台链接规则与示例](#3-平台链接规则与示例)
4. [配置文件说明](#4-配置文件说明)
5. [完整操作流程](#5-完整操作流程)
6. [标题映射与分卷配置（可选）](#6-标题映射与分卷配置可选)
7. [安全红线与平台规则](#7-安全红线与平台规则)
8. [自检、回归测试与故障排查](#8-自检回归测试与故障排查)
9. [附录：文件清单与版本交接](#9-附录文件清单与版本交接)

---

## 1. 快速开始（10 分钟跑通）

### 1.1 环境要求

| 依赖 | 要求 | 说明 |
|---|---|---|
| Node.js | >= 22.12（推荐 22 LTS） | 运行所有 `.mjs` 脚本与本地面板；`puppeteer-core@25` 要求 >=22.12 |
| npm | 随 Node 安装 | `npm install` 直接安装 `fanqie-autopub-mcp` 与 `puppeteer-core`（均为正式依赖，不会被当作可选依赖跳过） |
| 浏览器 | 本机 Chrome 或 Edge | 扫码登录与真实浏览器填表；按 `FANQIE_CHROME_PATH` → 配置 `chrome_path` → 标准安装路径自动探测 |
| 平台账号 | 番茄作者账号 / 起点作者账号 | 需已有**已创建的空书**，本工具不负责建书 |
| Python / Git | 可选 | 仅用于跨 Agent 交接协议 |

### 1.2 安装与初始化

```bash
# 1) 进入解压后的项目目录（GitHub ZIP 解压目录可能叫 fanqie-publish-main）
cd fanqie-publish

# 2) 安装依赖
npm install

# 3) 由模板生成本地配置（这两个文件已被 .gitignore 忽略，只留在本机）
cp config.example.json config.json
cp qidian-config.example.json qidian-config.json
```

> Windows 用户若使用 PowerShell，`cp` 可用 `Copy-Item config.example.json config.json` 替代。
> `config.json`（番茄）与 `qidian-config.json`（起点）互相独立，可只用其中一个平台。
> 仓库内**不含任何写死的个人绝对路径**；模板默认指向自带的 `./sample-chapters` 示例章节，开箱即可在面板里完成检测。

### 1.3 最小闭环（不联网、不发布，先验证章节数据）

```bash
# 用仓库自带的 3 章合规示例跑预检（预期 allPass=true，退出码 0）
node preflight.mjs

# 用 6 个故意含问题的合成回归样本跑预检（预期退出码 1）
node preflight.mjs --chapter-dir ./test-fixtures

# 启动本地面板的只读 mock 模式（临时副本，不弹浏览器、不联网、不碰真实配置）
node server.mjs --mock
```

预检输出是 JSON，重点看 `summary.allPass`（必须为 `true`）、`gaps`（必须为空）、`duplicateTitles` / `shortSuffixTitles`（必须为空）。详见第 2 节。

### 1.4 面板开箱验证（先跑通再换成自己的书）

```bash
bash start.sh      # 或双击 start.bat，自动打开 http://127.0.0.1:31415
```

1. 顶部「选择平台」可在 **番茄小说 / 起点中文网** 间自由切换，切换后配置、会话、进度、日志完全隔离。
2. 默认 `chapter_dir=./sample-chapters`，点「检测已发布章节」应显示「本地 3 章、续发起点第 1 章、待发 3 章」；`extracted/report.json` 会由面板按需自动生成，**无需预先手工执行提取命令**。
3. 换成自己的书：点「选择目录」用熟悉的系统文件夹选择器定位，面板会按文件夹名与章节文件名/大小**自动补齐完整绝对路径并保存**；若要先看目录里有哪些 `.md / .txt` 文件，可点「浏览文件」打开内置目录浏览器（列出真实子文件夹与章节文件，点「选用此目录」即填入并保存）；也可粘贴绝对路径（如 `D:\Desktop\chapters`）点「保存设置」，随后点「检测」。面板会立即按新目录重建 `extracted/report.json` 与 `extracted/*.txt` 正文预览，并给出「本地 N 章」的诊断。也可直接编辑 `config.json` / `qidian-config.json` 的 `chapter_dir`。
   - 若粘贴的只是文件夹名（如 `chapters`）且该目录不存在，面板会在本机常见位置按目录名与章节文件名自动匹配唯一候选并补齐为绝对路径；找不到或存在多个同名候选时会明确报错，**绝不保存一个指向不存在目录的配置**。
   - 切换目录后，旧目录残留的 `extracted/*.txt` 会被自动覆盖/清理，**绝不会把示例章节正文上传到你的书里**。

---

## 2. 章节源文件约束规范（最重要）

发布能否一次成功，90% 取决于本地章节文件是否符合以下规范。**源目录全程只读，工具绝不会修改你的小说原稿**；所有提取、映射、标题改写只发生在发布阶段与 `extracted/` 临时预览目录。

### 2.1 目录与文件名格式

- 把全部章节放在**同一个目录**（例如 `D:/my-novel/我的书/chapters`），支持 `.md` 和 `.txt`，**UTF-8 编码**。
- 推荐文件名：`CH-001.md`、`CH-002.md` … `CH-090.md`（ASCII、固定 3 位补零、按章号升序）。
- 章号从文件名解析，优先级依次为：
  1. `第N章` / `第N章 标题`（N 支持阿拉伯数字与中文数字，如 `第12章.md`）
  2. `chapter-N`（如 `chapter-12.md`）
  3. 文件名中第一段连续数字（如 `001.md`、`CH-001.md`）
  4. 中文数字串（如 `第十二章.md`）
- **强烈建议三处章号一致且统一使用阿拉伯数字**：文件名数字、标题行数字、结尾标记数字。三处不一致会被预检判为 `chapterNoMismatch` / `markerNoMismatch`。
- **章号必须连续无缺口**：`1,2,3,...,N`，缺任何一章都会在 `gaps` 中报出。

### 2.2 单章内容架构与 `【第N章 完】` 关键标记

每个章节文件由三段构成：**标题行 → 纯正文 → 完结标记行（+ 可选元信息）**。

```markdown
# 第1章 四口

竹片抵进左臂的时候，沈砚的手还压在第四个绳结上。

「别动。」他低声说。

（……正文全文，段落之间用空行分隔……）

【第1章 完】
章节字数：2180
承接：本章为开篇，交代左臂轻伤与一桩瞒报。功能：立悬念。伏笔：绳结
```

**精确规则（与 `preflight.mjs` 完全一致）：**

| 部分 | 规则 |
|---|---|
| 标题行 | 首个非空行，去掉开头的 `#`～`######` 与空格后，必须形如 `第N章 标题`（正则 `^第\s*([0-9]+)\s*章\s*([\s\S]*)$`） |
| 标题后缀 | `第N章` 之后的部分：**至少 2 个字符**，且**全书不得重复**（例如 `第3章 雨` 不合规；两章都叫 `第28章 对号` 不合规） |
| 正文 | 标题行之后、`【第N章 完】` 之前的所有行；**保留段落与空行**，仅裁掉首尾空行 |
| **完结标记** | 独立一行，严格匹配 `^【\s*第\s*([0-9]+)\s*章\s*完\s*】\s*$`，**只接受阿拉伯数字**，例如 `【第1章 完】`；`【第一章 完】`、`【第1章完】`、行尾附带其他文字均**不识别** |
| 标记之后 | 标记行及其后所有内容（字数统计、承接、功能、伏笔等元信息）**整段丢弃** |

> **绝对不要按元信息字段前缀逐行剥离！** 真实稿件里元信息字段数量不固定、还可能出现额外字段（如 `伏笔：`），甚至多个字段写在同一行（`承接：…功能：…`）。**只认 `【第N章 完】` 这一条边界，一刀切最可靠。**

**一个可直接复制的最小合规样例（`CH-001.md`）：**

```markdown
# 第1章 雨夜来客

雨下了一整夜，檐下的灯还亮着。

门被推开时，来人没有先说话，只把一枚湿透的铜牌放在桌上。

【第1章 完】
```

> 实际发布标题为 `第1章 雨夜来客`（去掉 `# `），正文为两段文字，`【第1章 完】` 与其后内容不会进入发布内容。

### 2.3 预检与提取

```bash
# 预检：输出 JSON 报告到 stdout；退出码 0=全部通过，1=有问题
node preflight.mjs
node preflight.mjs --chapter-dir "D:/my-novel/我的书/chapters"

# 提取：传入任意一个 ASCII 文件名，自动扫描整个目录
node extract.mjs CH-001.md

# 手动生成发布所需的报告文件（面板会自动生成，CLI 发布前需执行此步）
node preflight.mjs > extracted/report.json
```

- `extract.mjs` 与面板会把每章正文写成 `extracted/<原文件名>.txt`（UTF-8，**纯正文，不含标题行**，因为标题单独填入发布页的标题栏），例如 `extracted/CH-001.txt`。`preflight.mjs` 仅在显式传 `--extract-dir` 时才写这些正文预览文件；若只执行 `node preflight.mjs > extracted/report.json`，需先/再执行 `node extract.mjs CH-001.md` 以同步正文。发布脚本正是读取这些文件作为正文，切换章节目录或编辑源稿后，面板会同步重建并清理旧目录残留的同名/多余 `.txt`。
- v1.0.1 起，面板在打开或切换平台、修改章节目录后会自动调用 `preflight.mjs` 生成 `extracted/report.json`；只有**命令行** `publish.mjs` / `qidian-publish.mjs` 仍需先手动生成报告。
- 报告字段：`summary.allPass`、`summary.totalChapters`、`summary.totalWords`、`gaps`、`duplicateTitles`、`shortSuffixTitles`、`quota.levels`（按番茄 Lv0-1/Lv2-3/Lv4+ 每日字数估算是否超额）、`extractAllPass`（ marker 提取与三处章号一致性）。
- **中文路径硬约束**：含中文的目录只写在 UTF-8 的 `config.json` / `qidian-config.json`，**绝不内联进 `.mjs` 源码或命令行参数**（Windows PowerShell 5.1 会按 GBK 乱码）。命令行只传 ASCII 文件名，如 `node extract.mjs CH-001.md`；也可通过 `--chapter-dir` 或环境变量 `FANQIE_CHAPTER_DIR` 指定目录。

---

## 3. 平台链接规则与示例

以下 URL 中的数字均为**示例占位值**，请替换为你自己作者后台中的真实值。

### 3.1 番茄小说

| 用途 | 格式 | 示例 |
|---|---|---|
| 书本 / 章节管理页（`book_url`） | `https://fanqienovel.com/main/writer/chapter-manage/<book_id>&<书名>?type=1` | `https://fanqienovel.com/main/writer/chapter-manage/1234567890123456789&示例书名?type=1` |
| `book_id` | 管理页 URL 中 `chapter-manage/` 后的**纯数字**（通常 19 位） | `1234567890123456789` |
| 章节目录 / 已发布列表只读接口（`chapter_list_endpoint`） | `https://fanqienovel.com/api/author/chapter/chapter_list/v1?aid=2503&app_name=muye_novel&book_id=<book_id>&page_count=200&page_index=0` | `https://fanqienovel.com/api/author/chapter/chapter_list/v1?aid=2503&app_name=muye_novel&book_id=1234567890123456789&page_count=200&page_index=0` |

获取方法：打开番茄作家后台 → 进入目标书籍的「章节管理」，浏览器地址栏形如 `https://fanqienovel.com/main/writer/chapter-manage/<你的book_id>&<书名>?type=1`，整条复制进 `config.json` 的 `book_url`，程序会自动提取 `book_id`。也可把地址栏中的 `chapter-manage/1234567890123456789...` 替换为自己的链接，**书名可中文或 URL 编码**。

> 番茄已发布章数从 `chapter_list/v1` 的 `data.data.total_count` 读取，已发布章号从 `data.data.item_list[].index` 读取；**不要使用 `book_list/v0` 的 `chapter_number`**（常为 0，不可靠）。

### 3.2 起点中文网

| 用途 | 格式 | 示例 |
|---|---|---|
| 书本 / 发布页链接（`book_url`） | `https://write.qq.com/portal/booknovels/chaptertmp/CBID/<CBID>` | `https://write.qq.com/portal/booknovels/chaptertmp/CBID/12345678901234567` |
| `CBID` | URL 中 `/CBID/` 后的**至少 10 位数字** | `12345678901234567` |
| 发布页（`publish_page`） | `https://write.qq.com/portal/booknovels/chaptertmp/CBID/<CBID>/#ccid=-1` | `https://write.qq.com/portal/booknovels/chaptertmp/CBID/12345678901234567/#ccid=-1` |
| 章节目录只读接口（`chapter_list_endpoint`） | `https://write.qq.com/Contentv3/Chapter/getVolumeChapters/CBID/<CBID>` | `https://write.qq.com/Contentv3/Chapter/getVolumeChapters/CBID/12345678901234567` |
| 登录入口（`login_url`） | 固定 | `https://write.qq.com/portal/dashboard/books` |

获取方法：登录起点作家助手 → 打开目标书的章节发布页，地址栏中的 `/CBID/<数字>` 即为 CBID。整条复制进 `qidian-config.json` 的 `book_url`，程序自动提取 CBID 并拼出只读检测链接与发布页链接。

> 起点已发布章数通过 `result.volumes[].chapters[]` **按卷统计总数**，章号为卷内相对序号；检测时会用线上章数校准 `qidian-progress.json`。

---

## 4. 配置文件说明

### 4.1 番茄：`config.example.json` → `config.json`

| 字段 | 含义 / 约束 |
|---|---|
| `book_id` | 番茄书本纯数字 ID，见 3.1 |
| `book_url` | 章节管理页完整链接，面板用它自动提取 `book_id` |
| `chapter_list_endpoint` | 只读章节列表接口，`book_id` 需与上面一致 |
| `chapter_dir` | 本地章节目录绝对路径（含中文只能写在此处，UTF-8） |
| `extract_dir` / `report_file` | 提取预览目录与报告路径，默认 `./extracted`、`./extracted/report.json` |
| `title_pattern` | 发布标题模板，默认 `第{N}章 {TITLE}` |
| `publish_mode` | `publish`（直接发布）/ `draft` / `scheduled` |
| `use_ai` | **必须为 `false`**（人工原创在平台选「否」） |
| `confirm` | **必须为 `false` 起步**；仅人工核对后由命令行 `--confirm` 或面板二次确认真正提交 |
| `per_chapter_interval_ms` | 每章之间限速毫秒数，默认 `1500` |
| `retry_wait_ms` / `retry_max` | HTTP/网络异常重试等待与次数，默认 `60000` / `3` |
| `session_file` / `mcp_cookie_file` | 扫码登录写入的会话与 cookies 路径（均已 gitignore） |
| `chrome_path` | 可留空，自动探测本机 Chrome / Edge；也可用 `FANQIE_CHROME_PATH` 覆盖 |
| `login_window` | 登录浏览器窗口尺寸，默认 `1440×900` |
| `title_overrides_file` / `volume_map_file` | 标题映射与分卷配置文件路径，见第 6 节 |

### 4.2 起点：`qidian-config.example.json` → `qidian-config.json`

| 字段 | 含义 / 约束 |
|---|---|
| `cbid` / `book_url` / `publish_page` / `chapter_list_endpoint` | 见 3.2，CBID 与 URL 需一致 |
| `chapter_dir` / `extract_dir` / `report_file` | 与番茄共用同一套本地章节与提取目录 |
| `single_volume_mode` | **默认 `true`**：直接发进起点默认第一卷，无需建卷、使用全局章号（推荐） |
| `expected_volume_name` | 单卷模式下只读核对的卷名，可留空或填后台实际卷名 |
| `volume_mode` | `auto`（自动建卷）/ `manual`（不建卷，缺失则暂停）；仅 `single_volume_mode=false` 时生效 |
| `per_chapter_interval_ms` / `interval_jitter_ms` | 默认 `60000` ± `10000` ms，用于满足公众章节 ≥20 秒间隔与风控 |
| `login_timeout_ms` | 扫码等待超时，默认 `180000` |
| `selectors` | 起点页面 CSS 选择器多候选列表；改版失效时先更新此处，无需改代码 |

> `config.json`、`qidian-config.json`、`*-session.json`、`mcp-cookies.json`、`*.log`、`extracted/`、进度文件均已被 `.gitignore` 排除，**不要把它们提交到公开仓库**。

---

## 5. 完整操作流程

推荐用**图形面板**完成登录、检测、预览与发布；命令行适合批量/自动化与问题排查。

### 5.1 启动面板

```bash
# Windows 双击 start.bat，或 Git Bash 执行：
bash start.sh
# 也可直接：
node server.mjs
# 只读演练（推荐第一次先跑）：
node server.mjs --mock
```

服务只监听 `127.0.0.1`，默认端口 `31415`，被占用则自增，并自动打开默认浏览器。面板顶部先选平台：**番茄小说** 或 **起点中文网**；两平台配置、会话、进度、日志、发布脚本完全隔离。

### 5.2 扫码登录

- **番茄**：点「扫码登录」，在弹出浏览器用番茄 App **扫码**；工具只轮询登录态并抓取 Cookie 与请求头中的 `x-secsdk-csrf-token`，写入 `publish-session.json`。**不要选「手机验证码登录」**（会弹滑块，自动化浏览器无法拖动）。窗口默认 `1440×900`，显示不全可调大 `login_window`。
- **起点**：点「扫码登录起点」，用 **QQ / 微信扫码**；核心登录态 cookie 为 `pubtoken`，与完整 cookies、localStorage 一起写入 `qidian-session.json`，**24 小时有效**。**不要用账号密码登录**（触发滑块）。
- 默认 `single_volume_mode=true`：起点发布**不校验或匹配卷名、不创建分卷**，直接提交到当前编辑页已选中的默认卷；即使页面没有 `a.volume-list` 指示器也不再报 `page-not-ready`。保存起点配置时会自动把模板 URL 中的 `REPLACE_WITH_CBID` 替换为解析出的 CBID。
- 登录态失效（过期 / 缺少关键 cookie / 文件损坏）时重新扫码即可；工具不会用半截会话继续提交。
- **已是「已登录」时**点「扫码登录」会先弹窗确认是否换号覆盖现有会话，避免误触进入最长 3 分钟的等待；等待扫码期间按钮变为「取消扫码」，再点一次即中止并关闭扫码浏览器，不改动原会话。

### 5.3 填写设置与检测已发布章节

1. 在面板「设置」填入章节目录绝对路径与书本链接，点「保存设置」（番茄自动提取 `book_id`，起点自动提取 `CBID`）。
2. 点「检测已发布章节」：只读查询线上已发布章数，计算 **续发起点 = 线上最大连续已发布章号 + 1**，并结合本地进度文件去重；页面显示「线上已发布 N 章」「待发 M 章」。
3. **番茄特别注意**：番茄没有章节排序/移动接口，**章节顺序 = 创建顺序**，必须按章号从小到大连续发布；补发只能排到书末、通常需删后重传。因此请先在**空书**上一次性按顺序发完。

### 5.4 预览与二次确认提交

面板流程：设置本次发布数量（默认 10）→ 点「批量发布」先看预览清单（不联网、不提交）→ 弹窗二次确认 → 逐章按真实 `status` 显示结果（只有明确 `submitted` 才算成功；额度/HTTP/网络暂停整批；审核提示只记日志不阻塞）。

等价命令行：

```bash
# ---- 番茄 ----
# 默认 / --dry-run：零联网、零写文件，输出发布清单 JSON（含标题映射、分卷、字数）
node publish.mjs --dry-run
# 离线模拟写进度（验证断点续传，不联网）
node publish.mjs --simulate --stop-after 3 --progress-file ./prog-test.json
# 人工确认后真正提交，支持区间发布
node publish.mjs --confirm
node publish.mjs --confirm --from 13 --count 10

# ---- 起点（默认单卷模式） ----
node qidian-publish.mjs --dry-run
node qidian-publish.mjs --confirm
node qidian-publish.mjs --confirm --from 50 --count 10
```

> `--dry-run` 优先级最高：即使同时带 `--confirm` 也强制走预览，**绝不创建/修改任何进度文件**。

### 5.5 断点续传、进度与日志

| 平台 | 进度文件 | 日志文件 |
|---|---|---|
| 番茄 | `publish-progress.json` | `publish.log` |
| 起点 | `qidian-progress.json` | `qidian-publish.log` |

每成功一章把章号写入 `completed[]`；重跑自动跳过已完成与 `auditPending[]` 中的章号。`failed[]` / `paused` 记录暂停原因；修正后重跑同一命令从暂停处续传。番茄 HTTP/网络错误最多重试 3 次，每次重试前先只读核对线上章数，避免重复提交；额度错误不重试。

---

## 6. 标题映射与分卷配置（可选）

仓库提供结构完整、内容为空的 `title-overrides.json` 与 `volume-map.json` 模板；不填也能直接发布（按预检中的原始标题、不分卷）。

### 6.1 重复标题后缀映射 `title-overrides.json`

当多章标题后缀重复（如第 28、48 章都叫 `对号`）时，**只改发布时标题，不动源稿**。规则：每组按章号升序，第一次保留原名，后续加数字 `2`、`3`…。

```json
{
  "version": 1,
  "groups": [{ "suffix": "对号", "chapters": [28, 48] }],
  "overrides": [
    { "chapterNo": 28, "filename": "CH-028.md", "group": "对号",
      "originalTitle": "第28章 对号", "newTitle": "第28章 对号", "changed": false },
    { "chapterNo": 48, "filename": "CH-048.md", "group": "对号",
      "originalTitle": "第48章 对号", "newTitle": "第48章 对号2", "changed": true }
  ]
}
```

发布脚本读取 `overrides[].chapterNo` 与 `newTitle`；`groups` / `rule` 仅供人工核对来源。

### 6.2 分卷配置 `volume-map.json`

```json
{
  "version": 1,
  "nameFormat": "第{N}幕 {NAME}",
  "volumes": [
    { "act": 1, "start": 1, "end": 12, "name": "接单与启程", "volumeName": "第1幕 接单与启程" },
    { "act": 2, "start": 13, "end": 30, "name": "驿道上的账", "volumeName": "第2幕 驿道上的账" }
  ]
}
```

范围须连续、无遗漏、无重叠。番茄按 `volumeName` 分卷；起点默认单卷模式忽略分卷并使用全局章号，只有把 `single_volume_mode` 改为 `false` 才启用五幕分卷与卷内相对编号（不推荐）。

### 6.3 可选：注册 MCP 片段

`publish.mjs --confirm` 通过项目依赖 `fanqie-autopub-mcp` 驱动真实浏览器。若要在 WorkBuddy 客户端里单独调用该 MCP，可把 `mcp-config-snippet.json` **合并**进 `~/.workbuddy/mcp.json` 的 `mcpServers`（保留其他 server，不要整文件覆盖），改完后在连接器页点「信任」并重启会话。工具**不会自动修改全局 mcp.json**。

---

## 7. 安全红线与平台规则

**必须遵守（不可通过配置绕过）：**

1. `use_ai` 永远为 `false`——人工原创在平台「是否使用 AI」必须选「否 / 本人原创」。
2. 写操作默认 `confirm=false`；只填表不提交，必须人工核对后再明确 `--confirm` 或面板二次确认。
3. 只走扫码登录；不破解、不绕过验证码、滑块或实名/人脸验证，命中即停止。
4. 源章节目录只读；不把真实小说正文、登录 Cookie、会话文件提交到公开仓库。会话文件（`publish-session.json` / `qidian-session.json`）以明文保存有效登录凭据，24 小时内可直接使用：仅放在本机，切勿打包、外传或随截图分享，用完或过期后手动删除。
5. 中文路径只写在 UTF-8 JSON 配置，源码与命令行保持 ASCII。

**平台规则与风控：**

| 平台 | 规则 |
|---|---|
| 番茄 | 每日字数额度：Lv0-1 < 2 万、Lv2-3 < 3 万、Lv4+ < 5 万；一次性排队不等于不超额，必须分批；标题 `第N章 标题`，后缀 ≥2 字且不重复；提交成功不等于已上线（审核卡队） |
| 起点 | 新书正文分卷**首章 ≥1000 字**；**公众章节 20 秒只允许发 1 章**（默认 60s±10s，勿调小，否则 `returnCode=30019`）；平台风控建议新人每天 ≤10 章（7 章约 14000 字为安全值）；签约入 V 后单日 VIP 章节 ≤15000 字；**先审后发**；现有分卷未发布章节前禁止新建分卷（单卷模式默认规避） |

---

## 8. 自检、回归测试与故障排查

### 8.1 一键自检

```bash
# 番茄面板回归（预期 ALL PASS）
node server.test.mjs
# 面板只读 mock
node server.mjs --mock
# 合成 fixture 预检（预期 6 章、224 字、缺口 [4]、重复标题 ["第2章 云涌"]、短后缀 ["第3章 雨"]、退出码 1）
node preflight.mjs --chapter-dir ./test-fixtures
# 校验核心脚本源码为纯 ASCII（每行输出 0）
python -c "import glob;[print(f,len([c for c in open(f,encoding='utf-8').read() if ord(c)>127])) for f in ['preflight.mjs','extract.mjs','publish.mjs','qidian-publish.mjs','server.mjs','server.test.mjs','qidian.test.mjs','start.bat','start.sh']]"
# 校验 JSON 可解析
node -e "const fs=require('fs');for(const f of ['config.example.json','qidian-config.example.json','i18n.zh.json','title-overrides.json','volume-map.json','package.json']){JSON.parse(fs.readFileSync(f,'utf8'));console.log('OK',f)}"
```

> `qidian.test.mjs` 是原作者针对自有 90 章真实稿件与分卷配置编写的项目专属验收脚本，依赖未随仓库发布的 `extracted/report.json`、真实 `qidian-config.json` 与五幕 `volume-map.json`；**新克隆环境请不要运行它**，使用上述 `server.test.mjs` 与 `test-fixtures` 自检即可。

### 8.2 常见问题

| 现象 | 原因与处理 |
|---|---|
| 预检报 `gaps` / `duplicateTitle` / `shortSuffix` | 章号不连续、标题或后缀重复、后缀不足 2 字；按第 2 节修正源文件，或用 `title-overrides.json` 映射重复后缀 |
| 提取正文里残留元信息 / 正文为空 | 缺少独立一行的 `【第N章 完】`，或标记写成中文数字/附带了其他文字；严格按 `【第N章 完】` 补上 |
| 扫码登录报 `Cannot find package 'puppeteer-core'` | v1.0.1 及以前 `puppeteer-core` 只是 MCP 的可选依赖，Node/npm 可能跳过安装；升级到 v1.0.2（已列为直接依赖），在项目目录执行 `npm install` 后重启面板；Node 需 >= 22.12 |
| 切到起点后下拉框弹回番茄、提示 `undefined` 或请求仍打番茄登录页 | v1.0.1 及以前缺少 `qidian-config.json` 时 `/api/status` 报错导致回退；v1.0.2 已自动回退到示例模板，且切换失败不再伪装回番茄。若仍报错，按日志提示执行 `npm install` 并重启面板 |
| 面板报 `ENOENT ... extracted/report.json` 或无法切换平台（v1.0.0 旧问题） | 升级到 v1.0.1+；面板已自动按需生成报告。若仍失败，检查 `chapter_dir` 是否存在并含 `.md`/`.txt`，或手动执行 `node preflight.mjs > extracted/report.json` |
| 面板二次确认后一直卡在「进入提交…」 | v1.0.2 及以前缺少 `extracted/*.txt` 正文文件会触发 60 秒 ×3 重试；v1.0.3 已自动补齐正文文件，且浏览器启动失败立即暂停并显示原因 |
| 起点点「批量发布到起点」很快显示「成功 0 章，失败/未确认 0 章」且没有打开浏览器 | v1.0.2 及以前缺少 `qidian-config.json` 或未探测到 Chrome；v1.0.3 会自动落盘起点配置并探测本机 Chrome，且把子进程真实错误显示在日志中 |
| 改了「章节目录」后上传的还是示例章节（v1.0.3 及以前） | 旧版 `extracted/*.txt` 只在不存在时才补齐，切换目录后仍读示例正文；v1.0.4 会在保存设置/检测时按当前目录强制覆盖并清理旧 `.txt`。若仍异常，点「保存设置」看日志里的「本地 N 章」，或删除 `extracted/` 后重启面板 |
| 「选择目录」进入文件夹后看不到任何文件 | 这是 Windows 文件夹选择器的正常表现（只选文件夹不列文件）；选中后面板会自动按文件夹名与章节文件匹配完整绝对路径并保存。若要查看文件，请点「浏览文件」；若页面仍是旧版提示，按 `Ctrl+F5` 强制刷新，或直接粘贴绝对路径（如 `D:\Desktop\chapters`） |
| 保存设置报 `chapterDirMissing` 或「已保存：本地 0 章」 | 填写了不存在的相对路径；请点「选择目录」进入真实章节目录后点「选用此目录」，或粘贴完整绝对路径（v1.0.5 起不会再把无效目录当作保存成功） |
| `node publish.mjs` 报找不到 `extracted/report.json` | 命令行发布前先执行 `node extract.mjs CH-001.md` 与 `node preflight.mjs > extracted/report.json`（面板无需此步） |
| 中文目录乱码或找不到目录 | 中文路径不要放命令行，写进 UTF-8 的 `config.json` 的 `chapter_dir`；命令行只传 ASCII 文件名 |
| 扫码后提示「未获取 CSRF Token」 | 未完成扫码或未触发带 token 的请求；等页面完全加载后重新扫码，不要改为验证码登录 |
| 起点提示「会话已失效」 | `qidian-session.json` 超过 24 小时或缺少 `pubtoken`，重新用 QQ/微信扫码 |
| 起点提示 `volume-mismatch` / `page-not-ready` | 核对 `qidian-config.json` 的 `expected_volume_name` 与后台实际卷名；页面未渲染完请重试；推荐保持 `single_volume_mode=true` |
| 发布暂停（`paused`） | 查看对应 `publish.log` / `qidian-publish.log` 的 `kind`（quota/http/network/audit/volume-create-blocked）；按提示处理后再重跑同一命令续传 |
| 提示额度超额 / `returnCode=30019` | 降低每批数量，番茄按每日字数分批；起点勿调小 `per_chapter_interval_ms`（公众章节 ≥20 秒） |

---

## 9. 附录：文件清单与版本交接

| 文件 | 作用 |
|---|---|
| `README.md` / `MANUAL.md` | 快速入口 / 本完整操作手册与约束规范 |
| `preflight.mjs` / `extract.mjs` | 章节预检与纯正文提取核心（纯 ASCII 源码） |
| `publish.mjs` / `qidian-publish.mjs` | 番茄 / 起点批量发布 CLI |
| `server.mjs` / `panel.html` / `start.bat` / `start.sh` | 双平台图形面板与启动脚本 |
| `i18n.zh.json` | 全部中文提示文案（源码保持纯 ASCII） |
| `config.example.json` / `qidian-config.example.json` | 两平台配置模板，复制为 `config.json` / `qidian-config.json` 后填真实值 |
| `title-overrides.json` / `volume-map.json` | 标题映射与分卷模板（空结构，可直接用） |
| `mcp-config-snippet.json` | 可选 MCP 注册片段 |
| `test-fixtures/` | 6 个合成测试章节，用于回归验证 |
| `AGENTS.md` / `CLAUDE.md` / `HANDOFF.md` / `.handoff/` | 跨 Agent 交接协议（可选，不影响业务使用） |

**版本与冻结**：当前基线为 `v1.0.0`（tag `v1.0.0`，冻结 commit `85839ac`）。核心运行时代码与回归测试列入 `.handoff/freeze.json`，文档与示例配置可继续演进。跨工具/账号接续时，先读 `HANDOFF.md`，开工运行交接脚本的 `resume.py`，收工运行 `checkpoint.py`。
