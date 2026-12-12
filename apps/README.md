# apps 说明

本目录维护应用源码和应用内维护脚本。开发时从 [8080 门户目录](http://127.0.0.1:8080/api/services) 定位用户入口，按[目录配置](infomat-portal/services.json)核对名称、端口和路径。下表同时列出相关服务和本机工具。门户内置页、PMO、部门职能参考和代码地图的入口以门户目录为准。

## 应用入口

| 应用 | 用途与边界 | 维护入口 |
|---|---|---|
| `infomat-portal/` | 8080 桌面工作门户，提供应用导航、搜索、收藏、只读网页状态及内置的字段有值分析 | [运行与维护说明](infomat-portal/README.md) |
| `process-review-service/` | 3090 独立流程联合评审。使用隔离身份查阅材料、会议走查、记录意见和跟进问题；批次评审结论依据线下会议确认 | [应用入口](process-review-service/AGENTS.md)、[运行说明](process-review-service/README.md) |
| `data-lineage-review-service/` | 9992 字段 CRUD × RACI 职责评审，原评审卷保存历史、岗位矩阵和独立职责修订 | [应用入口](data-lineage-review-service/AGENTS.md)、[运行说明](data-lineage-review-service/README.md) |
| `data-map-service/` | 9997 三维数据地图。查看 MDM、PLM、ERP、MES 的对象、字段和关系，办理血缘查询、主键核对及治理记录；原三系统专题保留独立入口 | [地图与治理说明](data-map-service/README.md)、[部署说明](data-map-service/DEPLOYMENT.md) |
| `sql-in-tool/` | Excel 单列粘贴转 SQL `IN (...)`；单文件离线网页，仅在当前页面处理数据 | [使用说明](sql-in-tool/README.md)、双击 `index.html` |
| `mdm-platform/` | 3000 企业主数据平台。办理盘点、目录认定、标准、质量记录、使用登记和按类别发放 | [应用入口](mdm-platform/AGENTS.md)、[README](mdm-platform/README.md) |
| `organization-directory-service/` | 3130 组织与员工目录。行政人事维护部门和员工资料，3000 读取生效目录 | [目录与权限说明](organization-directory-service/README.md) |
| `structured-output-service/` | 3001 独立、无状态的单流程编制工具。用户下载未审核的 JSON 草稿后人工交接 | [应用入口](structured-output-service/AGENTS.md)、[README](structured-output-service/README.md) |
| `u8-stock-order-query/` | 3088 U8 出入库订单归属及销售质量编号核查，只读查询；整个目录仅在本机保留，不随 Git 分发 | 本机目录下的 `README.md` |
| `order-reconciliation-service/` | 9998 独立订单链路全量盘点；Docker全IP发布，三源只读，独立数据卷保存批次快照和差异结果 | [运行与数据边界](order-reconciliation-service/README.md) |
| `quality-sync-service/` | 质量编号数据中台。Docker 正式入口使用业务数据库身份登录，可查询三库、按预览确认改号和回读，调整台账与数据目录保存至专用 MySQL | [启动与办理说明](quality-sync-service/README.md) |
| `information-collection-service/` | 4000 管理端与 4001 填报端；当前暂缓开发和正式启用，业务数据使用独立 `collection_*` 表 | [应用入口](information-collection-service/AGENTS.md)、[README](information-collection-service/README.md) |
| `slack-bot/` | Slack 问答机器人；读取和写入范围按提问者授权控制 | [应用入口](slack-bot/AGENTS.md)、[README](slack-bot/README.md) |

## 开发边界

- 先进入主责应用，按其局部入口、README 和 `package.json` 选择实现、配置及验证。格式版本、权限、功能开关和恢复条件由应用维护，目录索引不重复保存。
- 行政人事在 3130 维护员工资料。3000 读取生效目录，按授权发放工号、姓名、所属部门和在职状态。存货建档和更正在 3000 由指定技术员确认。
- 单流程编制在 3001 办理。跨部门流程联合评审使用 3090 的独立环境。3000 已撤下流程评审入口，旧版评审资料按历史兼容要求保留。
- `docs/` 保存技术合同、资料副本及历史记录，不作为业务真源或治理依据。历史消费链只在明确兼容任务中维护，不自动同步数据库。
- 跨应用、跨 PMO 或跨资料的脚本放在根 `scripts/`。新增应用须有独立 README，写清运行命令、数据边界、验证方式和本地状态的保留规则。
- 源码能力不证明应用正在运行、功能已经开启或业务已经验收；目标状态按实际实例核对。
