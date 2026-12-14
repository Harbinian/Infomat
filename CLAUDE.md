# CLAUDE.md

Claude Code 从[根指令](AGENTS.md)进入主责目录，按局部入口和应用说明处理。业务依据限用户指定的外部原件、业务说明和明确确认，`docs/` 无业务治理效力。确认人、应用职责和交接见[职责分工](apps/README.md#职责分工)。

本轮限本地及隔离验证。修改前核对 Git 状态并保护已有工作，不擅自暂存、提交、推送或清理历史资产。私有配置只查路径、忽略状态和使用入口，不读取、输出或提交 Secret。正式库、权限、迁移、同步、通知和发布须有对应授权、明确目标和恢复条件。

## 开发基线

工作区用 `apps/infomat-portal/portal-catalog.json` 维护开发目录。按角色展示查 `/api/catalog`，兼容清单查 `/api/services`。以目标返回与目录摘要核对生效状态，见[门户说明](apps/infomat-portal/README.md)。缺少同版目录或脚本时按[应用入口](apps/README.md)定位，不手改兼容产物。

主责明确时直接查局部指令、README 和包命令。其他入口查[任务路由](AGENTS.md#任务路由)。排障、兼容、验证和交付查 [CODEX.md](CODEX.md) 对应章节。历史机器名称不代表文件版本，按文件内容和应用兼容策略核对。

## 常用本地命令

以下命令从仓库根目录执行。构建写入指定的全新 `artifacts/` 目录；目录名按本次任务选择，避免覆盖正在使用的构建。

```powershell
# MDM平台：独立候选前端构建，不覆盖 frontend/dist
$candidate = 'mdm-frontend-' + [guid]::NewGuid().ToString('N')
npm --prefix apps/mdm-platform/frontend run build -- --outDir "../../../artifacts/$candidate"

# PMO：只读核对现有来源、生成结果及消费副本
node scripts/check-pmo-task-data.mjs
```

[3001 工作台构建](apps/structured-output-service/README.md#react-工作台)会清空并重建 `public/workbench/`。在全新的隔离应用副本中执行，保留原目录和在用产物。只操作指定目标，数据库脚本先核对副作用。

## 验证与交付

按 [CODEX.md 的验证选择](CODEX.md#验证选择)核对实有命令。本机清单可能包含未注册的历史别名。纯说明核对事实、引用和差异，不启动应用或连接数据库。界面仅验证桌面 Edge 100%、1699×828 CSS 像素，禁止窄屏适配和测试。使用隔离候选地址，不指向正式 3000/3001。按[交付证据](CODEX.md#交付证据)区分已实现、已准备、已开启和已验收。

## Agent skills

### Issue tracker

工程问题和实施规格使用 GitHub Issues，目标仓库为 `Harbinian/Infomat`。本机可查 `docs/agents/issue-tracker.md`。附录缺失时仍按指定仓库和用户授权办理。外部写入缺少授权时只准备本地草稿。

### Domain docs

采用 `single-context`。技术术语先查 [CONTEXT.md](CONTEXT.md)，应用集成查本机 `architecture/README.md` 与 `architecture/decisions/`。术语及历史记录按需查本机 `docs/glossary.md`、`docs/adr/` 和 `docs/agents/domain.md`。资料缺失不猜业务定义，技术记录不替代业务确认。
