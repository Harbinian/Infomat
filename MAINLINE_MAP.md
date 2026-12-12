# Infomat 主线关系图

> 状态：当前关系说明
> 范围：已确认的工作方向、现有技术消费关系和维护入口；不表示服务已开启或业务已验收。

## 1. 门户入口与业务归属

8080 从 [services.json](apps/infomat-portal/services.json) 提供应用导航。端口、路径、同源页面和搜索词在门户维护。实际目录见门户的 `/api/services`，应用的权限、数据和操作条件由各应用维护。

| 事项 | 来源、办理和结果 |
|---|---|
| 组织与员工 | 行政人事在 [3130](apps/organization-directory-service/README.md) 维护。3000 读取生效目录，获权账号可领取工号、姓名、所属部门及在职状态。 |
| 企业主数据 | 在 [3000](apps/mdm-platform/README.md) 盘点、认定目录、登记标准和质量问题、记录业务使用，再按类别授权发放。指定技术员在平台确认存货建档及更正。 |
| 单流程文件 | [3001](apps/structured-output-service/README.md) 独立编制，草稿仅在页面内存，用户主动下载后手工交接。旧 3000 流程受理和评审入口已退出，历史资料的保管与查阅归属待定。 |
| 流程联合评审 | [3090](apps/process-review-service/README.md) 独立维护评审材料、意见及办理记录。角色和使用条件依该应用说明。 |
| 数据架构、查询与参考 | 各地图、字段评审、订单核对、齐套性检查、U8 查询和静态参考页采用各自的数据源及授权，详见[门户说明](apps/infomat-portal/README.md)。 |

目标实例准备、开启及业务验收须分别取证。业务真源和责任确认见 [AGENTS.md](AGENTS.md)。

## 2. 历史资料消费与展示

```text
显式选定的历史 norms、组织及角色副本 + 部门域 JSON
  → 历史兼容解析或快照生成器
  → 显式指定的 JSON 快照
  → 可选更新驾驶舱内嵌数据
  → 历史流程地图展示
```

`docs/norms/`、`docs/organization/`、`docs/work-role-data.json`、`docs/company-sankey-data.json` 及旧驾驶舱保留兼容关系，均不作为当前治理依据。3001 对目录副本的只读消费只提供录入提示，不赋予副本业务权威。

获准维护旧展示链时，`parse-sankey-data.mjs` 使用显式 `--legacy-display --domain-map <JSON> --out <JSON>`；只有指定 `--dashboard <HTML>` 才注入页面。工作角色快照生成同样须显式选择兼容输入及输出。完整参数、校验和副作用见 [脚本 README](scripts/README.md)，展示消费见 [驾驶舱 README](pmo/procedure-management/README.md)。

`sync-process-governance-mainline.mjs` 对显式历史快照默认只输出同步计划，不自动重造资料或刷新驾驶舱。MySQL 写入须另行核对 `--apply`、配置、目标、权限及恢复条件。正式数据库主线使用 MySQL；SQLite 仅用于明确隔离的历史迁移或测试。

字段台账中的对象和黄金源线索仍需由有权主体确认，不能直接认定主数据、权威系统或维护责任。历史结构块、文档结构化 v2 和旧映射说明技术兼容现状。

周会行动项独立应用、MDM-AI 助手和 DSH 已退出当前运行链；历史台账及私有配置保留。MDM平台 已退役入口及历史文件承接范围按应用 README 核对。

## 3. PMO 项目管理

```text
pmo/信息化项目_计划管控真源.md
pmo/信息化项目_WBS结构真源.md
pmo/信息化项目_执行标准真源.md
pmo/信息化项目_工作平衡.md
pmo/信息化项目_工作开展原则.md
pmo/信息化项目_协同工作规则.md
pmo/信息化项目_部门主备对接人名单.md
pmo/信息化项目_WBS增补记录.md
  → pmo/build_pmo_task_data.py
  → pmo/tasks.json + pmo/pmo-source-manifest.json + pmo/task-amendments.json
  → pmo/gantt-react/public/ 中的对应消费副本
  → PMO 甘特图与看板
```

PMO Markdown 是项目计划的维护入口。协同规则及主备岗人员分别由对应 Markdown 维护，群通知文本只用于发布。历史 XLSX、MPP 和 CSV 导入不作为当前输入。

两份任务数据、两份来源清单和两份增补数据由固定生成器维护，不手工修改。改变上述输入时运行 `npm run build:pmo-task-data`，再用 `node scripts/check-pmo-task-data.mjs` 核对六份输出及来源摘要。完整维护要求见 [PMO README](pmo/README.md)。

## 4. 门户以外的兼容资产：信息表收集

```text
MySQL: person、user_accounts、departments
  → 只读复用身份及部门
  → 信息表收集服务：4000 管理端 + 4001 填报端
  → MySQL: collection_*（独立权限和收集业务数据）
  → COLLECTION_FILE_ROOT（仓库外附件正文）
```

服务不写 MDM 身份、角色或治理业务表，不自动继承 MDM平台 权限；附件正文和数据库元数据分别保存。路由、会话、发布版本、草稿、提交和迁移规则见 [应用 README](apps/information-collection-service/README.md)。

## 5. 维护和追溯

- 数据关系变化时更新本图；应用内部实现、版本和操作变化由应用入口维护。
- 目录责任及局部入口注册由 [DIRECTORY_OWNERSHIP.md](DIRECTORY_OWNERSHIP.md) 维护，资料收纳和历史资产边界由 [REPOSITORY_BOUNDARY.md](REPOSITORY_BOUNDARY.md) 维护。
- 新增派生消费文件先核对直接消费关系、生成命令、来源及一致性检查；ADR 的 `Proposed` 状态不表示已评审接受。
- 历史输出在责任、敏感性、直接消费关系及恢复路径确认前，只登记分类，不移动、不删除。
- 历史设计和整理经过通过 [归档索引](docs/archives/README.md) 按需追溯，不与本图的当前关系混排。
