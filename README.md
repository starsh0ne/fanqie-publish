# fanqie-publish

番茄小说 + 起点中文网章节批量发布工具（本机真实浏览器驱动填表，支持扫码登录、章节预检、纯正文提取、断点续传与图形面板）。

> 仅用于个人自有原创作品；用户协议禁止自动化操作，合规与账号风险自担。人工原创声明必须选「否 / 本人原创」，`use_ai` 恒为 `false`；所有写操作默认只预览不提交，须人工二次确认。

## 快速开始

```bash
npm install
cp config.example.json config.json
cp qidian-config.example.json qidian-config.json
node preflight.mjs --chapter-dir ./test-fixtures   # 回归自检
node server.mjs --mock                             # 面板只读演练
bash start.sh                                      # 或双击 start.bat 启动真实面板
```

## 必读文档

完整安装、章节文件名与 `【第N章 完】` 内容架构规范、番茄/起点书本链接与章节目录链接示例、配置字段、登录与发布流程、平台规则、故障排查，**全部在 [MANUAL.md](./MANUAL.md)**。首次使用请从该文档第 1 节按顺序操作。

## 版本

- 当前版本：`v1.0.4`（`v1.0.0` 冻结基线 + 开箱即用、登录/平台切换、发布链路与章节目录切换修复；冻结清单见 `.handoff/freeze.json`）
- 跨 Agent 交接：见 `AGENTS.md` 与 `HANDOFF.md`（业务使用无需关心）
好用的话点个star吧，谢谢
