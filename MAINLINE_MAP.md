# Infomat 主线关系图

> 状态：当前关系说明
> 范围：已确认的工作方向、现有技术消费关系和维护入口；不表示服务已开启或业务已验收。

## 1. 门户入口与业务归属

[门户说明](apps/infomat-portal/README.md)维护 8080 的入口和目录更新方式。开发源 `apps/infomat-portal/portal-catalog.json` 定义分层、角色、路径与动作。同目录的 `services.json` 和 `ACTIONS.md` 是生成结果。运行目录查 `/api/catalog`，兼容清单查 `/api/services`。以目标响应与摘要核对实际版本。应用自行校验身份和办理权限。

| 事项 | 来源、办理和结果 |
|---|---|
| 组织与员工 | 行政人事在 [3130](apps/organization-directory-service/README.md) 维护。3000 读取生效目录，获权账号可领取工号、姓名、所属部门及在职状态。 |
| 企业主数据 | 在 [3000](apps/mdm-platform/README.md) 盘点、认定目录、登记标准和质量问题、记录业务使用，再按类别授权发放。指定技术员在平台确认存货建档及更正。 |
| 单流程文件 | [3001](apps/structured-output-service/README.md) 独立编制，草稿仅在页面内存，用户主动下载后手工交接。旧 3000 流程受理和评审入口已退出，历史资料的保管与查阅归属待定。 |
| 流程联合评审 | [3090](apps/process-review-service/README.md) 独立维护评审材料、意见及办理记录。角色和使用条件依该应用说明。 |
| 数据架构、查询与参考 | 各地图、字段评审、订单核对、齐套性检查、U8 查询和静态参考页采用各自的数据源及授权，详见[门户说明](apps/infomat-portal/README.md)。 |

维护位置和消费关系查[应用入口](apps/README.md#应用入口)及本机 `apps/workspaces.json`、`apps/WORKSPACES.md`。构建依赖、跳转和数据传递分开核对。3000 镜像含 3001 兼容代码，两个服务不自动交换流程文件。3130 挂载研发工时统计，5173 挂载里程碑奖励演练。

### 共享数据中台的本机链路

本机 `apps/data-platform/sources.mjs` 读取 9997 地图快照和字段评审加载模块，生成版本目录。隔离输入按字段契约验证，依次形成贴源记录、共享明细、公共汇总和应用视图。生产核对明细和存货分类目录直接读取共享明细层，两个汇总视图读取公共汇总层。模型、批次、审计与恢复查 `apps/data-platform/README.md`。

在该目录下，`inventory/` 对照 3000 单档版本 JSON 验证存货映射授权，`orders/` 按账套和明细保留时点版本，`kitting/` 读取剩余需求，`execution/` 处理报工与资源变更，`traceability/` 读取执行记录和检验更正。各域的 README 说明合成场景与校验条件。`projections/` 的预计算结果不直接向前台开放。

只读供数与更正分开验证。`apps/infomat-portal/changes/` 控制面与 `apps/data-platform/corrections/` 接口仅以合成数据验证事务、冲突和回执。门户更正默认关闭。质量编号调整及回读仍由[原应用](apps/quality-sync-service/README.md)办理。ERP、勤哲及中间库的只读核对不能证明接管运行数据、开启正式通道或通过业务验收。

来源资格见[根规则](AGENTS.md#当前阶段)，确认主体和交接见[职责分工](apps/README.md#职责分工)。

## 2. 历史资料消费与展示

```text
显式选定的历史 norms、组织及角色副本 + 部门域 JSON
  → 历史兼容解析或快照生成器
  → 显式指定的 JSON 快照
  → 可选更新驾驶舱内嵌数据
  → 历史流程地图展示
```

`docs/norms/`、`docs/organization/`、`docs/work-role-data.json`、`docs/company-sankey-data.json` 及旧驾驶舱保留兼容关系，均不作为当前治理依据。3001 对目录副本的只读消费只提供录入提示，不赋予副本业务权威。

获准维护旧展示链时，`scripts/parse-sankey-data.mjs` 使用显式 `--legacy-display --domain-map <JSON> --out <JSON>`；只有指定 `--dashboard <HTML>` 才注入页面。工作角色快照生成同样须显式选择兼容输入及输出。完整参数、校验和副作用见 [脚本 README](scripts/README.md)，展示消费见 [驾驶舱 README](pmo/procedure-management/README.md)。

`node scripts/sync-process-governance-mainline.mjs --legacy-display --snapshot <JSON>` 校验指定历史快照并输出计划，不重建资料或刷新驾驶舱。此链写入 MySQL 还需 `--apply` 和相应授权，先核对目标、配置与可恢复备份。历史迁移或隔离测试中的 SQLite 不作为该链的正式写入目标。3090 的独立演练按本应用说明办理。

字段台账中的对象和黄金源线索仍需由有权主体确认，不能直接认定主数据、权威系统或维护责任。历史结构块、文档结构化 v2 和旧映射说明技术兼容现状。

原周会行动项独立服务、MDM-AI 助手和 DSH 的材料仅供历史追溯。保留旧台账及私有配置。3000 旧入口及文件承接范围查[平台说明](apps/mdm-platform/README.md)。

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

获准调整输入后，在仓库根运行 `npm run build:pmo-task-data`，再用 `node scripts/check-pmo-task-data.mjs` 核对六份派生文件与来源摘要。生成器读取计划任务和增补批次，来源清单登记八份输入。任务或人员字段的改动须核对对应维护文件，不手改输出。详见 [PMO 说明](pmo/README.md)。

5173 周会事项单独维护，服务端台账、浏览器旧记录和本地降级记录的使用条件见[周会说明](pmo/weekly-issues/README.md)。交付物按[交付物说明](pmo/deliverables/README.md)核对编号、正本及写回范围。两者均不随六份任务数据的生成自动更新。

## 4. 门户以外的兼容资产：信息表收集

4000/4001 暂缓开发和正式启用。下图说明既有实现的数据边界，用户明确恢复后才按授权范围办理。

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
- 历史设计及整理记录按需查本机 `docs/archives/README.md` 和 `docs/archives/archive-index.md`。
