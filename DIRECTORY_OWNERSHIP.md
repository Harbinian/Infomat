# Infomat 目录职责与修改规则

Git 分发、本机测试及历史副本的保留规则见 [REPOSITORY_BOUNDARY.md](REPOSITORY_BOUNDARY.md)。本文件只维护目录责任和局部入口注册。

> 状态：目录维护规则
> 目的：明确每个目录的责任、维护入口、可修改规则和禁止事项。

## 1. 根目录

业务依据查[根规则](AGENTS.md#当前阶段)，确认主体及应用交接查[职责分工](apps/README.md#职责分工)。以下表格定位目录责任和技术维护入口，不根据旧文件确定业务、任命或审批规则。

| 路径 | 责任 | 可修改规则 | 禁止事项 |
|---|---|---|---|
| `README.md` | 仓库入口说明 | 只放导航、当前基线/真源入口、常用命令入口 | 不写长篇方案，不放生成数据 |
| `AGENTS.md` | Codex 根指令 | 维护全仓边界和任务路由。客户端按工作目录加载相应的局部入口 | 应用规格、操作命令和详细目录清单由主责文件维护 |
| `CODEX.md`、`CLAUDE.md` | 执行手册与 Claude 工程入口 | 前者说明变更、迁移、验证和交付，后者维护客户端命令、问题跟踪和领域资料配置 | 不要求普通问答通读手册，不复制各应用规格 |
| `MEMORY.md` | 历史项目上下文 | 按关键词追溯；内容更新须有明确授权 | 旧“当前运行基线”不代表当前状态，不覆盖当前规则、实现及实时证据 |
| `CONTEXT.md` | 仓库术语和目录规范 | 新增长期有效的仓库域语言 | 不记录临时计划 |
| `REPOSITORY_BOUNDARY.md` | 仓库职责边界 | 定义仓库放什么、不放什么 | 不替代目录级 README |
| `DIRECTORY_OWNERSHIP.md` | 目录责任矩阵 | 定义每个目录怎么改 | 不记录具体迁移日志 |
| `MAINLINE_MAP.md` | 主线数据流关系 | 定义资料、PMO、MDM、脚本的链路 | 不写平台实现细节 |
| `.codex/config.toml` | 仓库内 Codex 展示与推理偏好 | 只保存非敏感的仓库级偏好，并继承根目录执行规则 | 不保存 Secret、主机连接、个人路径、运行状态或业务事实 |

根目录不新增临时 YAML、截图、压缩包、解包目录或一次性调查文本。历史页面快照按需从 `pmo/archive/page-snapshots/` 查找；基础设施调查资料进入 `docs/HardwareResearch/`。迁移经过保留在历史记录中，不作为当前目录说明的正文。

目录级 `AGENTS.md` 只放在有独立真源、生成副作用、运行命令、验证口径或禁止事项的关键目录。纯报告、归档、样例和说明性架构目录默认使用 README。以下机器可读注册块是全部局部入口的唯一清单；检查脚本、根入口和其他说明文档不得另建清单。

<!-- codex-context-registry:start -->
```text
apps/mdm-platform/AGENTS.md
apps/structured-output-service/AGENTS.md
apps/information-collection-service/AGENTS.md
apps/process-review-service/AGENTS.md
apps/data-lineage-review-service/AGENTS.md
apps/slack-bot/AGENTS.md
pmo/AGENTS.md
pmo/procedure-management/AGENTS.md
pmo/gantt-react/AGENTS.md
pmo/deliverables/AGENTS.md
pmo/organization-dynamics/AGENTS.md
docs/norms/AGENTS.md
docs/organization/AGENTS.md
docs/contracts/AGENTS.md
docs/Demo/AGENTS.md
scripts/AGENTS.md
```
<!-- codex-context-registry:end -->

## 2. 可运行系统

| 路径 | 责任 | 维护入口 | 可修改规则 | 禁止事项 |
|---|---|---|---|---|
| `apps/` | 应用目录与跨应用交接 | [职责分工](apps/README.md#职责分工)、各应用 README | 新应用说明运行方式、数据边界和验证方法。工作空间与门户入口按应用说明分别登记 | 门户可见性不授予业务权限，不放业务原件 |
| `apps/infomat-portal/` | 8080 工作门户，收录开发基线内的用户入口 | `README.md`、`portal-catalog.json`、`server.mjs`、`public/`、`changes/`、`compose.yaml` | 维护应用导航、搜索、收藏和网页响应检查。更正模块默认关闭，仅通过中台接口验证隔离数据。目录维护及恢复见门户说明 | 不挂载Docker socket、不连接业务库、不操作其他容器、不扩展既有应用访问权限 |
| `apps/organization-directory-service/` | 3130 组织与员工目录 | `README.md`、`server.cjs`、`batch-import.cjs`、`mdm-session.cjs`、`mysql-layout.cjs`、`public/` | 行政人事维护员工资料，办理单条、批量更改及变更审计；3000 读取生效目录 | 目录授权按 3000 和 3130 的现行合同核对 |
| `apps/process-review-service/` | 独立跨部门流程评审的本地隔离版本 | `AGENTS.md`、`README.md`、`API.md`、`server.mjs`、`domain.mjs`、`store.mjs`、`mysql-store.mjs`、`public/` | 维护主题批次、材料快照、意见问题、分层复核和系统性问题观察；隔离 SQLite 演练与回环 MySQL 候选分别验证，均采用合成身份 | 不调用或修改MDM平台/3001，不连接正式库，不把演练身份和确认当作真实任命或业务验收 |
| `apps/data-lineage-review-service/` | 9992 字段 CRUD × RACI 职责评审 | `AGENTS.md`、`README.md`、`compose.responsibility.yaml` | 只读挂载评审清单，原卷保留既有修订并保存独立职责记录 | 区分宿主机 9992 和容器内 3093。19992 用于独立验证，扩大访问范围须获授权 |
| `apps/data-map-service/` | 9997 三维地图、字段血缘与治理工作台 | `README.md`、`DEPLOYMENT.md`、`compose.production.yaml` | 桌面原图及来源快照只读，地图专用卷保存治理修订 | 9997 为默认发布端口，19997 用于本机隔离验证。实际监听范围按目标配置核对 |
| `apps/data-platform/` | 共享数据中台的本机模块 | `README.md`、`PLAN.md`、`cli.mjs`、`models/definitions.json`、`corrections/` | 维护来源适配、目录、分层模型、血缘、质量和只读供数。更正接口与门户控制面仅在隔离环境联测合成事务 | 运行资料单独保存在 `artifacts/data-platform/`。只读核验不授权业务接管或正式写入 |
| `apps/research-attendance-tool/` | 3130 挂载的研发工时统计 | `README.md`、`index.html` | 核对目录读取权、浏览器内文件处理和下载范围 | 勤哲目标表对接暂缓，不将预览写回目录 |
| `apps/project-rewards-service/` | 5173 挂载的里程碑奖励演练 | `README.md`、`package.json` | 按 `/project-rewards/` 核对宿主路由、独立会话及合成数据 | 演练结果不作为正式审批、结算或支付依据 |
| `apps/sql-in-tool/` | Excel 单列转 SQL IN、JSON 转 Excel 单列的独立离线工具 | `README.md`、`index.html` | 维护单文件页面、转换及复制；双击打开，无需服务或依赖 | 不连接数据库、不上传输入、不持久化用户内容 |
| `apps/u8-stock-order-query/` | U8 出入库订单归属与销售质量编号核查服务；整个目录仅在本机保留，由 Git 忽略 | 本机 README、`server.mjs`、`public/`、`scripts/`、`compose.yaml` | 固定账套只读查询、销售质量编号唯一性独立页、中文字段说明、北京时间显示；Docker 3088 全 IPv4 监听，独立启动和停止 | 不写 U8 单据，不用管理员账号提供网页查询，不自动回填或修改归属，不操作其他服务 |
| `apps/order-reconciliation-service/` | 9998 订单核对与齐套性检查，独立结果卷 | `README.md`、`compose.yaml`、`Dockerfile`、`server.mjs`、`collector.mjs`、`source-node.mjs`、`reconcile.mjs`、`rules.json`、`sql/`、`public/`、`scripts/` | 维护只读采集、批次快照、核对与齐套页面。运维接口另验授权，发布及复核证据放在专属 `artifacts/` 目录 | 不写源业务库，不触发转单，不依赖MDM平台，不操作无关端口或服务，不删除结果卷 |
| `apps/quality-sync-service/` | 质量编号数据中台与隔离调整工作台 | `README.md`、`compose.yaml`、`platform-store.mjs`、`workflow.mjs`、`upstream.mjs`、`qinzhe.mjs`、`public/` | 完整零件编号定位、指定新值预览、按单执行与回读、字段目录及台账 | Docker 正式入口按登录的业务数据库身份办理，中台目录、预览和调整台账使用专用 MySQL。隔离办理台账独立保存 |
| `apps/mdm-platform/` | 企业主数据平台（3000） | `AGENTS.md`、`README.md`、`package.json`、`server/`、`frontend/`、`public/`、`scripts/` | 管理盘点、认定、标准、质量、使用及按类别发放；指定技术员办理存货建档和更正 | 3001 独立编制；原流程评审资产按历史兼容及恢复边界维护 |
| `apps/structured-output-service/` | 独立、无状态的单流程治理编制工具 | `AGENTS.md`、`README.md`、`package.json`、`server.js`、`frontend/`、`public/`、`scripts/` | `frontend/`维护React工作台，`public/`保留原首页、领域模块及工作台构建资源；维护单流程编制、输入保护及受支持历史文件兼容，只读目录副本仅作录入提示；版本、独立发布及恢复由应用入口维护 | 不持久化用户内容或图坐标，不写回资料副本，不调用MDM平台或共享数据库，不据目录提示确认组织及责任 |
| `apps/information-collection-service/` | 信息表收集服务，暂缓开发及正式启用 | `AGENTS.md`、`README.md`、`package.json`、`server/`、`public/`、`scripts/`、`docs/` | 经用户明确恢复后，4000 管理、4001 填报，分开会话。只读复用 `person`、`user_accounts`、`departments`，业务数据写入 `collection_*` 表，附件写入仓库外受控目录 | 不修改 MDM 身份、角色或治理业务表；不自动继承 MDM平台 权限；不向浏览器持久化答案或附件 |
| `apps/slack-bot/` | Slack 问答机器人（Claude Code CLI 无头模式的 Slack 入口） | `AGENTS.md`、`README.md`、`src/`、`compose.yaml`、`Dockerfile`、`sync.sh` | 只读档读 `repo-sync` 同步出的卷镜像（`:ro`），写入档仅对 `BOT_WRITE_USERS` 开放且直写宿主机仓库；凭据只存 `.env`，不进镜像；权限按提问者判定 | 不把 token 或密钥写入会被提交或被构建的文件；不绕过提问者粒度的权限判定；不让只读档拿到写工具或可写挂载；不把机器人输出当业务结论或治理决定 |
| `apps/mdm-platform/server/` | MDM 后端实现 | Express 路由、当前MySQL运行schema与历史/测试SQLite兼容实现 | 修改时同步平台测试 | 不直接依赖 PMO 页面内嵌数据 |
| `apps/mdm-platform/public/` | MDM 共享本地静态资产 | 本地图形资源、标识及模板 | 按服务端显式白名单提供；当前页面由 `frontend/` 维护，旧 `public/index.html` 已删除 | 不恢复旧前端入口，不放 PMO 驾驶舱截图 |
| `apps/mdm-platform/frontend/` | MDM React 前端 | React + Vite 源码、独立锁文件及构建配置 | 维护页面及同源访问；旧路径兼容范围按应用入口核对；dist为被忽略的公开构建产物 | 不共用 PMO 业务代码、配置或5173服务，不公开业务材料及服务端源码 |
| `apps/mdm-platform/scripts/` | 平台内脚本和测试 | 平台数据库、平台路由 | 脚本应说明是否写数据库，测试应使用隔离库 | 不放仓库级 parser |
| `apps/mdm-platform/data/` | 历史和测试用本地数据目录 | 历史/测试SQLite文件 | 只用于受控兼容验证或隔离测试，不作为正式运行入口 | 不作为仓库真源，不提交数据库，不替代当前MySQL运行配置 |

行为、接口、结构、命令或维护边界变化时，同步承载该信息的文档；文档仍准确时无需改写。具体选择见根 `AGENTS.md` 和 `CODEX.md`。

## 3. 信息化资料

| 路径 | 责任 | 入口/接口 | 可修改规则 | 禁止事项 |
|---|---|---|---|---|
| `docs/` | 本机技术说明、资料副本和历史记录 | 按子目录定位 | 归档报告和有固定消费方的历史生成物按原范围保留 | 普通临时输出放在 `artifacts/`，资料不提供业务授权 |
| `docs/Demo/` | 2026-05-14 说明会历史材料 | `AGENTS.md`、`README.md` 和说明会 HTML | 保留当时口径、未决事项、锚点及离线依赖，按桌面基线验证 | 不把历史方案写成当前决定或已开启的功能 |
| `docs/agents/` | 本机工程技能附录 | [工程技能配置](CLAUDE.md#agent-skills) | 补充问题跟踪、领域文档和术语维护方式。跨客户端通用入口保存在受跟踪文件 | 不作业务依据，不记录 Secret 或运行状态 |
| `docs/norms/` | 历史制度、表单、映射及部门桑基图资产 | 本目录AGENTS及README用于定位旧消费关系 | 仅维护获准的副本或历史兼容；生成命令须显式声明旧输入，不自动同步当前治理 | 不以旧资料决定业务事实、职责或审批，不放临时报告、截图、日志 |
| `docs/organization/` | 组织、人员、角色历史资料和转换副本；不再是真源 | `AGENTS.md`、README及原文件位置保留用于追溯 | 只维护明确授权的记录或副本，员工有效信息由行政人事在 3130 维护；外部Excel仅作明确导入材料，任命由有权主体确认 | 不以本目录旧职责、岗位或映射决定当前流程和授权，不自动据此生成或同步MDM平台业务数据 |
| `docs/contracts/` | 自动化结构和校验规则 | `AGENTS.md`、规则说明、JSON规则文件 | 修改前读取本目录 `AGENTS.md`；发布版本变化必须同时处理旧数据兼容和回归 | 不写业务流程正文，不替代流程输入基线或组织真源，不保存 Secret |
| `docs/integration/` | 集成和主数据治理方案 | 方案文档 | 可沉淀接口、主数据、系统协同方案 | 不作为当前流程输入基线 |
| `docs/samples/` | 最小样例 | 样例 README 或文件名 | 只保留可复现、可说明格式的样例 | 不堆放完整生成输出 |
| `docs/reports/` | 审计、测试、稳定化报告 | 报告日期和主题 | 新增仓库审计、稳定性检查、阶段总结 | 不放当前执行基线或真源 |
| `docs/architecture/` | 本机架构说明 | 架构主题文档 | 保存上下文管理等技术说明，应用集成另查 `architecture/` | 不替代集成契约或正式评审 |
| `docs/adr/` | 本机架构决策与历史提议 | ADR 编号和明确状态 | 状态变化须有评审依据。增量接入的 ADR 按 `architecture/decisions/` 的格式及范围办理 | 不把提议、技术核验或普通会议纪要当作已接受的决策 |
| `docs/superpowers/` | 历史设计和计划 | 历史计划、设计文档 | 只用于追溯，旧路径按当前结构解释 | 不作为当前执行真源 |
| `docs/archives/` | 历史归档 | 归档索引 | 后续迁移旧方案或废弃材料 | 不放仍在执行的基线或真源 |

## 4. PMO / 展示工具

| 路径 | 责任 | 入口/接口 | 可修改规则 | 禁止事项 |
|---|---|---|---|---|
| `pmo/` | 项目管理工作室 | `pmo/README.md` | PMO 计划、甘特图、流程地图驾驶舱放在此处 | 不放 MDM 后端代码 |
| `pmo/procedure-management/` | 历史流程地图驾驶舱 | `AGENTS.md`、`README.md`、`dashboard.html` 内嵌的 `#sankey-data` 和 `#cross-dept-data` | 维护展示与联动，按明确授权和指定输入更新内嵌数据 | 不手改快照，不据此认定当前流程或职责 |
| `pmo/gantt-react/` | React 甘特图与 PMO 看板 | `AGENTS.md`、`README.md`、`public/tasks.json`、`src/`、`plugins/` | 维护前端交互、看板展示和 PMO 插件 | 不手改受控任务副本，不放制度或流程输入基线 |
| `pmo/weekly-issues/` | 5173 周会事项文件台账 | [台账说明](pmo/weekly-issues/README.md)、`ledger.json` | 首次写入可创建文件。空台账打开时可能迁入浏览器旧记录，验证前隔离访问来源与写入目录 | 不把浏览器记录、Git 跟踪状态或空文件当作服务端办理结果 |
| `pmo/deliverables/` | PMO 交付物 | `README.md`、`AGENTS.md`、DLV 文档与表格 | 交付物按编号维护；状态、版本和 PMO 真源影响需同步 | 构建目录、临时导出和未脱敏附件不应长期提交 |
| `pmo/organization-dynamics/` | 组织数字化参与度模型和可视资产 | `AGENTS.md`、`README.md`、模型 Markdown、SVG、HTML | 按模型核对受影响画面。另存的演示原件可用时再核对同步，PNG 写入 `artifacts/` | `.pptx.md` 只说明原件另存。模型不作组织事实或绩效结论，不提交预览及调试输出 |
| `pmo/scripts/` | PMO 局部测试脚本 | PMO 页面和插件 | 只放服务 PMO 应用的 smoke 脚本 | 不放仓库级流程 parser |

## 5. 仓库级脚本与集成

| 路径 | 责任 | 输入 | 输出 | 修改规则 |
|---|---|---|---|---|
| `scripts/` | 跨 app / 跨资料的仓库级自动化 | 由脚本和 `scripts/README.md` 声明 | 由脚本和 `scripts/README.md` 声明 | 修改前读取 `scripts/AGENTS.md`; 脚本必须说明输入、输出、是否写文件、是否改数据库 |
| `scripts/parse-sankey-data.mjs` | 历史流程地图解析与可选注入 | 旧norms/工作角色副本及显式部门域JSON | 必须指定输出；仅指定dashboard才注入 | 使用`--legacy-display`；兼容检查不认定业务事实，不自动同步数据库 |
| `scripts/check-dashboard-data.mjs` | 驾驶舱数据检查 | PMO 驾驶舱 / JSON | 检查输出 | 只做校验，不改流程输入基线或组织真源 |
| `scripts/glossary.mjs` | 术语表查询 | `docs/glossary.md` | 查询输出 | 新术语仍应写入术语表 |

仓库级命令由 `scripts/README.md` 分组。共享校验与模板分别查 `scripts/process-governance/`、`scripts/process-governance-templates/`。新增分类目录或迁移既有脚本前，核对调用方、命令兼容与验证方案。

## 6. 派生文件、本地状态与历史资料

已有受控派生消费文件按 [仓库职责边界](REPOSITORY_BOUNDARY.md) 维护，不手工改写生成结果。本机 `docs/adr/0004-controlled-derived-consumer-files.md` 仍为 `Proposed`，不单独授权新增纳管、移动或删除历史文件。其他可再生成内容默认属于本地生成物。

| 路径 | 当前状态 | 规则 |
|---|---|---|
| `artifacts/` | 临时生成物和本地验证输出目录 | 默认不提交 |
| `output/` | 历史渲染输出 | 后续迁移到 `artifacts/` 或保留为样例前先审计 |
| `_tmp/` | PPTX 解包和临时脚本 | 不应作为仓库真源 |
| `.tmp/` | 历史调查、解包和预览中间文件 | 新生成物写入 `artifacts/`；已外置的 U8 帮助文档解包资料从本机 `docs/archives/README.md` 查找，其余已跟踪资产仍需逐项确认后处理 |
| `snapshots/` | 历史norms快照 | 已有README；保留历史内容，不作为当前治理或自动生成入口 |
| `ai_materials/` | 有来源的AI处理输入材料及历史索引 | 按README及本次用户指定范围使用；不自动赋予资料当前治理权威 |
| `.agents/` | Codex 可用的项目技能和提示材料 | 可保留，但不放生成物 |
| `.claude/skills/` | Claude Code 项目级技能入口 | 只放指向 `.agents/skills/` 的薄入口，技能正文、参考和脚本仍在 `.agents/skills/`；不放生成物、运行状态或业务事实 |
| `.codex/config.toml` | 仓库内 Codex 偏好 | 可提交非敏感偏好，不放 Secret、主机信息、运行状态或业务事实 |
| `.superpowers/` | Superpowers历史工作输出 | 插件已退出当前工作流；保留历史资产，未经迁移授权不移动或删除 |
| `node_modules/` | 本地依赖 | 不提交 |
| `test-results/` | 测试输出 | 不提交 |

## 7. 责任不清时的判断

结合上表确认主责资产、真源和生成副作用，再读取相关局部入口。只有迁移或跨资产影响尚不明确时，先完成针对性的只读检查；不把整张责任矩阵或固定自检清单设为每次任务的前置。
