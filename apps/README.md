# apps 说明

本目录维护应用源码和应用内脚本。局域网业务访问统一经 8080，3000 保持独立登录。文中的端口号用于标识应用，实际访问方式见[门户访问与维护](infomat-portal/PRIVATE-ACCESS.md)。开发目录为 `apps/infomat-portal/portal-catalog.json`。8080 按角色展示的目录查 `/api/catalog`，兼容清单查 `/api/services`。实际生效状态按[门户说明](infomat-portal/README.md)核对目标返回与目录摘要。

下表同时列出服务和本机工具。门户内置页、PMO、部门职能参考和代码地图的入口以门户目录为准。各应用说明中的 `docs/` 技术合同、`artifacts/` 验证记录及本机接入材料按实际工作区查阅。缺少对应版本时，回到应用维护入口核对来源和适用范围。

本机配套文件齐全时，按 `apps/WORKSPACES.md` 核对 `apps/workspaces.json` 中的维护位置和消费关系。仓库根的 `npm run check:workspaces` 检查登记，`npm run map:workspaces` 在 `artifacts/` 新建离线关系图。新检出先核对目录文件、根包命令和脚本是否同版。开发目录缺失时向维护方核对原件，不能从 `services.json` 反推角色和动作。

## 应用入口

| 应用 | 用途与边界 | 维护入口 |
|---|---|---|
| `infomat-portal/` | 8080 桌面工作门户，提供应用导航、搜索、收藏、网页响应检查及内置字段有值分析。更正模块默认关闭，隔离联测使用合成数据 | [运行与维护说明](infomat-portal/README.md)、本机 `infomat-portal/changes/README.md` |
| `process-review-service/` | 3090 独立流程联合评审。使用隔离身份查阅材料、会议走查、记录意见和跟进问题；批次评审结论依据线下会议确认 | [应用入口](process-review-service/AGENTS.md)、[运行说明](process-review-service/README.md) |
| `data-lineage-review-service/` | 9992 字段 CRUD × RACI 职责评审，原评审卷保存历史、岗位矩阵和独立职责修订 | [应用入口](data-lineage-review-service/AGENTS.md)、[运行说明](data-lineage-review-service/README.md) |
| `data-map-service/` | 9997 三维数据地图。查看 MDM、PLM、ERP、MES 的对象、字段和关系，办理血缘查询、主键核对及治理记录；原三系统专题保留独立入口 | [地图与治理说明](data-map-service/README.md)、[部署说明](data-map-service/DEPLOYMENT.md) |
| `data-platform/` | 共享数据中台。本机从数据地图与字段血缘建立版本目录，按批次加工离线输入。只读供数和更正接口分别验证，质量编号调整仍由原应用办理 | 本机 `data-platform/README.md`、`data-platform/PLAN.md` 和 `data-platform/corrections/README.md` |
| `sql-in-tool/` | Excel 单列转 SQL `IN (...)`、JSON 转 Excel 单列。仅在当前页面处理输入 | [使用说明](sql-in-tool/README.md)、双击 `index.html` |
| `mdm-platform/` | 3000 企业主数据平台。办理盘点、目录认定、标准、质量记录、使用登记和按类别发放 | [应用入口](mdm-platform/AGENTS.md)、[README](mdm-platform/README.md) |
| `organization-directory-service/` | 3130 组织与员工目录。行政人事维护部门和员工资料，3000 读取生效目录 | [目录与权限说明](organization-directory-service/README.md) |
| `structured-output-service/` | 3001 独立、无状态的单流程编制工具。用户下载未审核的 JSON 草稿后人工交接 | [应用入口](structured-output-service/AGENTS.md)、[README](structured-output-service/README.md) |
| `u8-stock-order-query/` | 3088 U8 出入库订单归属及销售质量编号核查，只读查询；整个目录仅在本机保留，不随 Git 分发 | 本机目录下的 `README.md` |
| `order-reconciliation-service/` | 9998 独立订单链路全量盘点；Docker全IP发布，三源只读，独立数据卷保存批次快照和差异结果 | [运行与数据边界](order-reconciliation-service/README.md) |
| `quality-sync-service/` | 子件质量编号调整。Windows 账号入口 3009 转发至本机容器 3010。按业务库身份查询、预览、确认和回读，专用 MySQL 保存目录和调整台账 | [办理与隔离说明](quality-sync-service/README.md) |
| `information-collection-service/` | 4000 管理端与 4001 填报端；当前暂缓开发和正式启用，业务数据使用独立 `collection_*` 表 | [应用入口](information-collection-service/AGENTS.md)、[README](information-collection-service/README.md) |
| `slack-bot/` | Slack 问答机器人；读取和写入范围按提问者授权控制 | [应用入口](slack-bot/AGENTS.md)、[README](slack-bot/README.md) |

## 职责分工

业务人员说明并确认实际做法，MDM 工作组组织结构核验，PMO 跟踪行动项，有权主体作决定。依据[全仓规则](../AGENTS.md#当前阶段)核对来源，分别记录流程事实、治理结论、改进建议和待定事项。主数据认定还需核对有权主体的确认和平台治理记录。花名册 Markdown 仅作副本。不得根据系统实现、数据库、页面或模型输出推定职责、主数据结论或系统选型。

| 事项 | 办理与交接 |
|---|---|
| 企业主数据 | 按 2026-12-09 确认的范围，3000 办理盘点、目录认定、标准、质量记录、使用登记和按类别发放。制度明确前，治理仅设台账。指定技术员在 3000 确认存货建档及更正。既有账号逐个保留状态，新平台职责与旧 MDM 角色脱钩。 |
| 员工资料 | 行政人事在 3130 维护。3000 读取生效目录，按授权发放工号、姓名、所属部门和在职状态。 |
| 单流程编制 | 3001 独立、无状态，一次只编制一个流程。用户主动下载 JSON 是唯一持久化动作，下载后人工交接。与 3000 不自动互写或共库。切换、重绘、下载、替换或离页时，不得静默应用或丢失任何可见输入。 |
| 流程联合评审 | 3090 独立办理，3000 不受理流程评审。旧版资料按历史兼容要求保留，承接归属待定。 |

3000 或 3001 的结构、字段、状态、枚举、标识、引用、权限或导入导出格式变化时，同版处理受支持旧数据。不能自动迁移的内容须保留并明确说明，不得静默删除、清空、猜测或用默认值掩盖。演练、验证和恢复见 [CODEX.md 的兼容升级](../CODEX.md#兼容升级)。

## 开发边界

- 先进入主责应用，按其局部入口、README 和 `package.json` 选择实现、配置及验证。格式版本、权限、功能开关和恢复条件由应用维护。新增服务、监听或跨服务调用时另核对本机 `architecture/README.md`、`architecture/domains.json` 和配套契约。
- `docs/` 保存技术合同、资料副本及历史记录，不作为业务真源或治理依据。历史消费链只在明确兼容任务中维护，不自动同步数据库。
- 跨应用、跨 PMO 或跨资料的脚本放在根 `scripts/`。新增应用须有独立 README，写清运行命令、数据边界、验证方式和本地状态的保留规则。
- 源码能力不证明应用正在运行、功能已经开启或业务已经验收；目标状态按实际实例核对。
