# fanqie-publish

番茄小说 + 起点中文网章节批量发布工具。通过本机真实 Chrome / Edge 驱动填表，支持扫码登录、章节预检、纯正文提取、线上续发核对、断点续传与本地图形面板。

> **合规声明**：本工具仅供**个人自有原创作品**省去手工填表。番茄 / 起点用户协议禁止自动化操作，合规与账号风险由使用者自行承担。工具不伪造签名、不破解验证码或滑块；人工原创声明请选「否 / 本人原创」，`use_ai` 恒为 `false`。所有写操作默认只预览不提交，必须经人工二次确认。

## 功能特性

- **双平台**：番茄小说（fanqienovel.com）与起点中文网（write.qq.com）独立配置、独立登录态与进度，互不干扰。
- **不重复发、不发旧稿**：先联机核对线上已发布章数，再按章号续发；源稿目录改动或保存设置时自动重建报告与正文缓存。
- **预览零联网**：预览计划只读取本地源稿与配置，不发起任何平台请求。
- **防误发**：线上检测失败（网络 / HTTP / 业务错误码）时拒绝确认发布；确认后单次提交，不因超时自动补点第二次。
- **起点适配**：单卷模式直接提交到当前 / 默认卷（不校验卷名）；新书首章自动处理「阅文集团作家创作须知」；确认弹窗等按钮真正可点后再提交。
- **目录友好**：系统文件夹选择器选中后自动解析并补全绝对路径；另提供可选的本机文件浏览器，无效路径不会空白。

## 环境要求

| 依赖 | 要求 | 说明 |
|---|---|---|
| Node.js | >= 22.12（推荐 22 LTS） | `puppeteer-core@25` 要求 >= 22.12 |
| npm | 随 Node 安装 | 安装 `fanqie-autopub-mcp` 与 `puppeteer-core` |
| 浏览器 | 本机 Chrome 或 Edge | 用于扫码登录与真实页面填表；留空 `chrome_path` 时自动探测 |
| 平台账号 | 番茄 / 起点作者账号 | 需要已在平台创建好目标书籍，本工具不负责建书 |
| 网络 | 可访问对应作家后台 | 检测与发布时需要；预览、预检与 mock 模式完全离线 |

## 安装

```bash
git clone https://github.com/starsh0ne/fanqie-publish.git
cd fanqie-publish
npm install
cp config.example.json config.json
cp qidian-config.example.json qidian-config.json
```

Windows PowerShell 中把 `cp` 换成 `Copy-Item`。`config.json`（番茄）与 `qidian-config.json`（起点）互相独立，只用一个平台时也可以只复制对应模板；这两个文件及所有登录态均已被 `.gitignore` 排除，只留在你本机。模板默认指向自带的 `./sample-chapters` 示例章节，`chrome_path` 留空以自动探测浏览器。

## 章节文件规范

把 `.md` / `.txt` 章节放进一个专用目录（**源目录只读，工具绝不修改**），按 `第1章 标题.md` 或 `CH-001.md` 等命名，章号须连续；正文中章号建议用阿拉伯数字或中文数字，末尾带 `【第N章 完】` 标记：

```text
my-chapters/
├── CH-001.md     # 内容首行：# 第1章 雨夜来客
├── CH-002.md     # 内容首行：# 第2章 旧案卷宗
└── CH-003.md     # 末尾：  【第3章 完】
```

仓库自带的 `sample-chapters/` 是 3 章合规示例；`test-fixtures/` 是 6 个故意含问题的预检反例。完整命名、标题重复、正文提取与分卷规则见 [MANUAL.md](./MANUAL.md) 第 2 节。

## 启动面板

```bash
# Windows 双击 start.bat，或：
bash start.sh

# 也可以直接运行：
node server.mjs
```

面板只绑定本机 `127.0.0.1`，默认端口 `31415`（被占用时自动顺延）。想先离线体验界面，可运行 `node server.mjs --mock`：使用临时目录与模拟数据，不弹浏览器、不联网、不碰你的真实配置。

## 图形界面操作流程

1. **选择平台**：顶部切换「番茄」或「起点」，两边配置与登录态各自独立。
2. **扫码登录**：点「扫码登录」后用对应 App / 网页扫码；已登录时点击会先确认，不会重复开浏览器，等待期间可「取消扫码」。
3. **选择章节目录**：点「选择目录」进入你的章节文件夹，工具会自动解析完整绝对路径；若系统选择器看不到文件，可改用可选「浏览文件」定位目录后点选。
4. **填写书本信息并保存**：粘贴你的作家后台书本链接（番茄 `book_id`、起点 `CBID` 会自动解析并补齐 URL 中的 `REPLACE_WITH_BOOK_ID` / `REPLACE_WITH_CBID` 占位符），点「保存配置」。
5. **检测线上章节**：点「检测」，联机读取线上已发布章数并显示续发起始章号；检测失败会明确报错并禁止确认发布，不会误判为「线上 0 章」重发。
6. **预览发布计划**：点「预览」，查看待发章号、标题与字数，此步零联网。
7. **确认发布**：核对后点「确认发布」并再次确认。工具按配置间隔逐章提交，遇到审核中、须知弹窗或异常会暂停并显示原因，绝不盲目二次提交。

> 起点默认 `single_volume_mode: true`，直接发布到当前 / 默认卷，不匹配卷名；新书线上 0 章时首章会自动勾选并同意「阅文集团作家创作须知」，同一本书后续章节自动跳过。

## 命令行用法（可选）

```bash
# 章节预检（示例章节应输出顶层 allPass = true，summary.validChapters = 3）
node preflight.mjs
node preflight.mjs --chapter-dir "D:/my-chapters"

# 离线预览（不联网、不提交），支持指定起止范围；首次运行会自动离线生成章节报告
node publish.mjs --dry-run --from 1 --count 3
node qidian-publish.mjs --dry-run --from 1 --count 3

# 真实发布（需先完成扫码登录并确认配置；默认请优先用面板二次确认）
node publish.mjs --confirm
node qidian-publish.mjs --confirm

# 回归自检
node server.test.mjs
```

`qidian.test.mjs` 是开发者全量夹具测试，依赖本机 90 章测试样本与预生成报告，普通使用者只需运行 `node server.test.mjs`。

## 配置速查

- `config.example.json`：番茄配置；`qidian-config.example.json`：起点配置（番茄模板的 `qidian` 子节点也可用于切换平台）。
- 关键字段：`chapter_dir`（章节目录）、`book_url` / `book_id` / `cbid`（书本标识）、`chrome_path`（浏览器路径，留空自动探测，也可用环境变量 `FANQIE_CHROME_PATH` 覆盖）、`single_volume_mode`、`per_chapter_interval_ms`（发章间隔，起点默认 60 秒 + 10 秒抖动）、`confirm`（须为 `false` 才走人工二次确认）。
- 标题改名与分卷映射分别见 `title-overrides.json`、`volume-map.json`（模板均为空配置，不修改你的源稿）。

## 隐私与安全

- `.gitignore` 已排除 `config.json`、`qidian-config.json`、`*-session.json`、`*-progress.json`、`mcp-cookies.json`、`*.log`、`extracted/` 与 `.workbuddy/`。**请勿**把登录态、Cookie、进度文件或含作品正文的 `extracted/` 提交到仓库或发给他人。
- 登录态保存在本机会话文件，过期后重新扫码即可；工具不上传账号凭据。
- 面板仅监听 `127.0.0.1`，请勿将端口暴露到公网。

## 常见问题

| 现象 | 原因与处理 |
|---|---|
| 面板一直「检测中」、扫码无反应 | 多半是旧进程占用 31415 端口；关闭旧窗口或结束旧 `node` 进程后重启面板。已登录时点扫码会先弹确认，不是故障。 |
| 系统目录选择器里是空的 / 保存报 `chapterDirMissing` | 系统选择器是文件夹选择器（不列文件、不给绝对路径）；选中后工具会自动解析路径，若解析不到请粘贴完整绝对路径或改用「浏览文件」。 |
| 线上已发章数与进度矛盾 | 点「检测」以线上接口为准；若报业务码错误，检查 `book_id` / `CBID` 是否填对，检测失败时工具会拒绝确认发布。 |
| 起点提示 `a.volume-list` 或卷名不匹配 | 开启 `single_volume_mode: true`（默认）即可直接发到默认卷，无需匹配卷名。 |
| 起点卡在「创作须知」或「确认发布」无响应 | 首章会自动勾选并同意须知；「确认发布」按钮在站点异步校验完成前不可点，工具会等待其启用后再提交；若仍暂停，请查看日志中的弹窗诊断。 |
| 找不到 Chrome / Edge | 安装 Chrome 或 Edge，或在配置中填写 `chrome_path`（也可设环境变量 `FANQIE_CHROME_PATH`）。 |
| 端口被占用 | 面板会自动顺延端口；如要固定使用 31415，可结束占用该端口的旧进程。 |

## 文档与版本

- [MANUAL.md](./MANUAL.md)：完整安装、章节规范、平台链接规则、配置字段、操作流程与安全红线（首次使用建议通读）。
- [spec.md](./spec.md)：缺陷清单、根因与验收记录。
- `AGENTS.md` / `HANDOFF.md`：跨 AI Agent 交接协议，普通使用者无需关心。

当前版本：`v1.0.6`（`v1.0.5` 之后的登录、目录、起点单卷 / 业务码 / 首章须知 / 确认按钮就绪等实测修复；冻结清单见 `.handoff/freeze.json`）。

好用的话点个 star 吧，谢谢。
