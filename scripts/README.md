# scripts 目录说明

按[仓库级脚本入口](AGENTS.md)核对操作范围。命令从仓库根执行，先查当前 `package.json` 与实际脚本。本机专项和隔离夹具查 `.local-tests/commands.json`，历史别名不保证存在对应 npm 命令。

## 门户与增量质量检查

以下门户、质量检查及文末工作空间命令使用当前工作区的工具。新检出先核对根脚本及配套文件，未跟踪的入口不会随 Git 分发。本机工作流 `.github/workflows/quality.yml` 使用 Node.js 24.22.1，按仓库根、`apps/order-reconciliation-service`、`apps/mdm-platform`、`apps/mdm-platform/frontend`、`apps/process-review-service`、`pmo/gantt-react`、`apps/structured-output-service` 各自的锁文件安装依赖。已有开发环境先核对依赖，避免覆盖在用目录。

新检出在以上目录分别运行 `npm ci --ignore-scripts --no-audit --no-fund`，再从仓库根运行 `npm run hooks:install`。安装器只在独立检出的私有 Git 目录中写入转发器。空模板检出缺少默认 `hooks` 目录时，安装器会创建该目录。遇到关联工作树、其他钩子目录或不同内容的已有钩子时停止。相同内容可重复安装。在 POSIX 系统上，转发器不可执行时安装会报错，不会自动更改权限。Windows 检出由根目录 `.gitattributes` 保证 `.githooks/pre-commit` 使用 LF。安装不会修改 Git 配置或其他开发者的检出。

暂存检查比较 HEAD 与 Git 索引。非空暂存区依次执行架构、前端项目、契约兼容和应用接口契约检查，任一步失败即停止。架构检查从索引读取 `architecture/domains.json` 与 `apps/infomat-portal/portal-catalog.json`。TypeScript 从索引读取 `tsconfig.json` 和项目源码，从本机已安装的 `node_modules` 解析依赖。空暂存区直接退出。用 `git diff --cached --check` 和 `git hook run pre-commit` 复核选定的非空候选，另在干净检出核对依赖及提交比较模式。工作树预演、单项检查与完整钩子的结果分别报告。

| 命令 | 输入、产出和适用范围 |
| --- | --- |
| `npm run sync:catalog` | 从门户目录生成兼容清单和业务动作索引，不操作运行服务。只读核对用 `node apps/infomat-portal/scripts/catalog-sync.mjs` |
| `npm run release:catalog -- --plan` | 只读比对 8080 当前容器、挂载文件、三项 HTTP 响应和工作区目录。取得目录发布授权后才使用[门户说明](../apps/infomat-portal/README.md)中“正式目录同步与回退”的 `--apply`，只更新该实例的目录副本 |
| `npm run sync:foundation` | 按本机 `packages/foundation/README.md` 将组件、令牌和共用模块复制到相应部署目录。加 `-- --check` 只校验 |
| `npm run contracts:generate` | 根据门户、运维、业务 OpenAPI 和只读供数 JSON Schema 更新生成的类型、校验器及受控副本。其他应用客户端产出到 `artifacts/app-contracts/` |
| `npm run test:http` | [统一接口回归](verify-http-contracts.mjs)生成业务契约客户端，逐应用核对回环 HTTP 的操作与状态。合成存储位于内存、临时目录或 `artifacts/`，汇总写入 `artifacts/quality/http-*/coverage.json`。范围与可选源码规则见[接口说明](../architecture/contracts/README.md#办理请求与响应回归)。由 `test:core` 调用 |
| `npm run quality` | 按顺序检查领域、锁、契约和生成物，执行核心前端静态检查、严格类型检查、3000 与 5173 编译及隔离回归。构建及测试数据写到 `artifacts/` 和临时目录，部分测试使用合成 SQLite，不连接正式库 |
| `node scripts/verify-increment.mjs` | 在临时 Git 仓库生成合成页面与索引，核对已暂存差异、主干差异、未提交依赖、跨行样式变更、组件复用和项目类型检查。用不同的工作区、索引和提交内容核对应用契约的检查对象及新增路由。测试结束后清理自身临时夹具。已纳入 `npm run quality` |
| `npm run verify:portal-desktop` | 在 Windows 本机按桌面基线依次核对 8080 检索与快照，3130、3090、5173 的兼容和直达入口，3000 授权与历史，3001 V1 至 V9 合成文件导入、迁移和重新下载，3088 归属、告警和唯一性明细，9998 数量、逐单与齐套导出，9997 和 9992 的字段跳转与 JSON 下载。使用临时回环服务、合成身份与隔离数据，不运行正式应用或运维动作。结果见 `artifacts/infomat-portal/suite-*/result.json` 及同目录日志。需本机 Edge、Playwright、3088 本机源码、3001 兼容样例和各应用依赖，不在 Linux CI 中执行 |
| `npm run verify:portal-desktop -- --images` | 在上述检查后使用本机 Docker 镜像 `infomat-dcmm/functions:20261125` 和 `infomat-dcmm/code-map:20261125` 验证 9999 内部操作及 18080 源站、网关和隔离候选。断网、禁拉取、不映射端口，不挂载现有快照。镜像缺失时失败。查看 `reference.log` 区分原镜像风险与候选测试结果 |
| `node architecture/contracts/verify-reference-edge.mjs --code-map-only --require-source-denial` | 仅执行代码地图隔离测试。原镜像匿名或普通身份能直接读取时退出码为 1，候选成功也不抵消该阻断。该检查未连接正式源站 |
| `node --test scripts/verify-workbench-assets.mjs` | 对照组件源文件检查公共样式变量和可选页面资源。用临时回环验证 8080 更正页拒绝、允许和撤回，核对本机已分发的共享数据中台工作台静态响应和只读限制。已纳入 `npm run quality` |
| `node apps/infomat-portal/scripts/verify-gateway.mjs` | 工作流的镜像联测。仅在没有网络出口的临时容器中对空库执行维护，核对恢复副本和拒绝路径。需 Docker 及构建镜像所需的依赖 |
| `npm run check:changes -- --base REF` | 对比 Git 合并基准和 HEAD 的领域、ADR、RFC、增量前端与契约。未提交文件不纳入比较。无可用基准时失败 |
| `node scripts/check-app-contracts.mjs --base HEAD --generate` | 比对 HEAD 和本地工作区并生成应用契约客户端。核对已提交的版本用 `--committed --base REF`，其中 REF 为合并基准。三种模式分别见本机 `architecture/contracts/README.md` 的“检查和生成” |
| `npm run hooks:install` | 仅在本仓库私有 hooks 目录安装 pre-commit 转发器。已存在其他钩子时停止并保留。用 `git hook run pre-commit` 验证。手工检查暂存区用 `npm run check:changes -- --staged` |
| `node scripts/architecture-guard.mjs --working` 与 `node scripts/frontend-gate.mjs --working --details` | 附加诊断工作树，包含符合范围的未跟踪文件。不会暂存或改写文件。核心检查与全工作树预演分别报告 |
| `npm run inventory` | 输出复核日期、兼容路径、开关期限、废弃操作、未见静态调用的候选项、跨清单依赖版本分歧及定位依据。按月结合业务使用证据复查，无自动删除 |
| `node scripts/verify-mainline.mjs` | 使用 GitHub CLI 只读核对仓库、默认分支、保护规则、必过检查来源及最新提交的合入记录。加 `--since BASE_SHA` 按第一父提交链核对基准之后的每一项。无完整证据返回非零。加 `--self-test` 只用合成记录核对判断逻辑 |
| `node scripts/contract-compatibility.mjs --working --base REF` | 从指定历史版本到工作区，核对旧门户入口编号、目标地址与已存在的契约。只读取文件，不替代实际暂存或合并基准检查 |

## 编制与格式兼容

3001 使用 `process-governance/authoring-contracts.js` 和 `process-governance/v7-validator.js` 检查文档。V9 校验入口、记录模型、实例范围和存在条件，V8、V7 保留原有校验语义。纯校验不写文件，不访问数据库。本机可运行 `node scripts/process-governance/test-v9-validator.js`。

3000 的企业主数据职责见[应用说明](../apps/mdm-platform/README.md)。旧流程工具及历史快照供维护对应版本使用。

修改本目录脚本前先读 `AGENTS.md`。涉及命令、输入、输出、副作用、启动规则或验证口径变化时，必须同步更新本 README。

## 脚本入口与兼容用途

| 脚本 | 作用 | 输入 | 输出 / 副作用 |
|---|---|---|---|
| `update-mdm-platform-name.mjs` | 统一当前资料及界面中的「MDM平台」称谓 | Git 已跟踪或未忽略的维护中文本、术语表及指定的立项评审 Markdown | 默认 `--preview` 列出拟更新文件，`--check` 发现旧称时以非零状态退出。仅 `--apply` 写入，PMO 任务变化追加增补批次。执行后通过 `npm run build:pmo-task-data` 更新 PMO 派生数据，按应用构建入口刷新界面，Word 审议稿随 Markdown 单独同步 |
| `parse-sankey-data.mjs` | 历史展示/兼容解析；保留结构块 v1、hybrid 合并、证据及 `processMappings` 形状，不恢复旧副本的治理权威 | `--legacy-display --domain-map <json> --out <json>`；域输入须有非空 `departments` 对象；默认读取旧 `docs/norms/`，隔离输入可用 `--norms`、`--cross-report`、`--chain-report`、`--work-roles` | 仅写显式 `--out`；只有显式 `--dashboard <html>` 才注入该文件；写入前校验标签唯一性并拒绝覆盖所选输入 |
| `check-dashboard-data.mjs` | 校验保留历史快照形状、风险枚举、内嵌副本一致及页面消费结构 | `docs/company-sankey-data.json`、`pmo/procedure-management/dashboard.html`；`--legacy-source-comparison` 才比对旧来源正文和指纹 | 只读；结果不证明当前业务或正式实例状态 |
| `check-dept-domain-mapping.mjs` | 校验显式历史部门域 JSON，不解析组织 Markdown 首代码块，不推定现行组织事实 | 可指定 `--domain-map <json>`、`--snapshot <json>`；无参时只比对保留的技术合同 map 与历史快照 | 只读；部门/域须显式完整，缺少或无效时失败 |
| `check-engineering-source-manifest.mjs` | 比对保留工程技术部来源清单、canonical 缺口与外部待确认索引 | 历史 source manifest、外部参考待确认目录 | 只读历史兼容核验，不形成当前来源资格 |
| `check-norms-source-manifest.mjs` | 比对旧 DCM/BBM 合同与 `docs/norms/` 三件套及历史清单 | `docs/contracts/dcm-bbm-contract.json`、旧副本和报告 | 只读历史兼容核验，不证明现行治理基础 |
| `check-pmo-task-data.mjs` | 校验八份PMO Markdown来源、两份任务JSON、两份增补JSON和两份source manifest同源，并检查真源摘要、SHA-256短摘要、516条任务的43字段逐行规则、两份README、项目周期和关键排期节点 | 八份PMO来源、两份`tasks.json`、两份`task-amendments.json`、两份PMO source manifest、两份README | 只读校验 |
| `check-pmo-execution-standards.mjs` | 校验 PMO 执行标准真源、WBS 1.2 执行级样板、WBS 3 标准绑定和H5诊断规则 | `pmo/信息化项目_执行标准真源.md`、WBS/计划管控真源、PMO 前端源码 | 只读校验 |
| `check-pmo-standard-gap-operations.mjs` | 校验 PMO 执行标准缺口分桶、优先级队列、建议动作和标准治理 H5 入口 | PMO 任务数据、source manifest、执行标准真源、PMO 前端源码 | 只读校验 |
| `check-pmo-wbs-semantic-depth.mjs` | 校验 PMO WBS 语义补组后不再保留二级叶子任务，并确认父级日期覆盖子任务 | `pmo/tasks.json` | 只读校验 |
| `check-source-manifest-hashes.mjs` | 比对保留快照 `sourceManifest.files` 与历史输入副本大小及 SHA-256 | `docs/company-sankey-data.json`、登记路径 | 只读；副本变化可使旧指纹失败，不应生成新快照掩盖 |
| `build-project-governance-report.mjs` | 生成保留的双部门历史样板周报，不把旧待办、人员或角色工作台升为当前治理事实 | `--legacy-display`；旧输入基线待办、质量报告、可选角色工作台快照 | 仅写显式 `--out <md>` 和 `--json-out <json>`，不默认覆盖 PMO 公共快照 |
| `test-project-governance-report.mjs` | 校验项目治理周报 Markdown、JSON快照和PMO读取规则 | 周报脚本、PMO 周会页源码、临时角色工作台夹具 | 只读校验，临时输出写入系统临时目录 |
| `sync-process-governance-mainline.mjs` | 旧展示读模型兼容导入；不再自动解析 `docs/`、刷新驾驶舱或运行质量报告 | `--legacy-display --snapshot <json>`；应用写入另需 `--apply` 及五项显式 MySQL 环境配置 | 默认只读验证并输出计划；`--apply` 调用既有 MySQL 导入器，需目标、权限、备份和恢复授权；不使用 SQLite |
| `test-root-script-safety.mjs` | 验证旧输入执行门槛、只读规划、精确导入参数、目录归属、共享成果保留、失败不覆盖与统一包日期 | 合成 map/norms/roles/report、fake 导入器、新 profile 和伪文件存在夹具 | 新夹具写 `artifacts/repo-audit/{Asia-Shanghai日期}/root-script-safety-<随机值>/`，共享目录保留哨兵/审计批次写 `artifacts/customer-file-acceptance/`；不运行真实导入器或现有浏览器 |
| `test-parse-sankey-structure-block.mjs` | 校验流程治理结构块 v1 的 parser 优先读取、hybrid 合并、系统枚举、证据状态和 A1→L3 引用约束 | 内置临时夹具 | 只读校验 |
| `test-document-structured-output-schema.mjs` | 校验 v2 证据草稿/历史转换技术合同、保留表注释、枚举、待确认字段与结构块 parser | v2 Schema、历史 MySQL 表定义、parser；MDM平台当前行为由应用隔离测试另行验证 | 只读，不要求恢复已退役 UI/路由，也不赋予 v2 当前办理资格 |
| `build-work-role-data.mjs` | 按显式选定的历史角色/花名册兼容格式生成快照；完整校验角色及“部门 + 岗位”后才原子替换输出 | `--legacy-display --source <md> --roster <md> --out <json>`，可选 `--generated-at` | 只写显式输出；CLI 无默认覆写，不修改输入或数据库，不证明当前 HR 任命 |
| `test-work-role-contract.mjs` | 校验 v2 可选角色关系、历史空目录与快照形状，隔离验证岗位核验、反例和失败不覆盖 | 技术合同、保留副本/快照及合成夹具；`--legacy-source-comparison` 才逐字比对副本 sourceHash | 夹具写系统临时目录，不覆写保留快照，不证明当前岗位和责任 |
| `infomat-services.config.json` | Windows 版 MDM 服务管理器及显式旧版维护工具使用的本机固定参数 | 指定端口、MySQL 连接目标及读模型标识 | 保留既有调用者所需的配置；实际部署按相应应用的运行说明核对 |
| `information-collection.config.json` | 固定信息表收集服务的监听地址、端口、数据库目标和附件限制 | 非敏感固定配置；`mdm_user`密码通过`COLLECTION_MYSQL_PASSWORD`提供 | 不保存数据库密码、会话密钥或扫描命令 |
| `start-information-collection.ps1` | 校验端口、身份结构和信息收集表后启动 4000/4001 | 固定配置、被 Git 忽略的本机环境文件、现有 MySQL | 启动本机服务；不修改 MDM 身份和治理业务表 |
| `smoke-information-collection.mjs` | 检查两个端口健康状态、登录边界和独立 Cookie 名 | 运行中的 4000/4001 | 只读烟测，不输出凭据 |
| `invoke-information-collection-migration.ps1` | 执行信息表收集 schema 的 dry-run、apply 或 check | 固定配置、本机数据库凭据、现有身份表 | dry-run/check 只读；apply 仅创建或升级 `collection_*` 表 |

以下命令按任务单独选择。4000/4001 按[应用边界](../apps/information-collection-service/AGENTS.md#修改边界)暂缓开发与正式启用，用户明确恢复后再按授权范围办理。模式检查、迁移预演与启动均需核对数据库目标。应用迁移会写库，不能作为普通测试执行。

| 用途 | 命令与副作用 |
|---|---|
| 信息收集预演与检查 | `npm run migrate:information-collection:dry-run` 或 `npm run check:information-collection-schema`，读取指定库 |
| 信息收集迁移 | `npm run migrate:information-collection:apply`，写入前核实预演、目标授权和可恢复备份 |
| 信息收集启动 | `npm run start:information-collection` 同时操作 4000 与 4001 |
| 历史映射核验 | `npm run verify:norms-source-mapping` 写报告及中间文件。可用 `-- --report=<新文件> --out-dir=<新目录>` 指定本次输出位置 |
| PMO 任务生成 | `npm run build:pmo-task-data` 按[授权的数据更新流程](../pmo/AGENTS.md#数据更新流程)写入六份派生文件，仅读取核对时执行 `node scripts/check-pmo-task-data.mjs` |

`npm run sync:process-governance -- --check-env` 只输出五项 MySQL 配置的脱敏布尔状态，不读取快照、不连接数据库。缺失配置返回非零。旧展示读模型的兼容维护必须显式选定快照；仅规划时不需要数据库配置，也不会启动导入器：

```powershell
npm run sync:process-governance -- --legacy-display --snapshot artifacts/legacy-display/company-sankey-data.json
```

明确获得目标、权限、备份与恢复授权后，才在上述命令增加 `--apply`，并在进程环境配置 `MYSQL_HOST`、`MYSQL_PORT`、`MYSQL_USER`、`MYSQL_PASSWORD`、`MYSQL_DATABASE`。这只是历史展示读模型兼容导入，不替代 3001/MDM平台 当前办理。SQLite 历史工具只使用应用中明确的 `legacy-sqlite:` 名称和独立库；已撤销的四个初始化/同步/导入/检查命令不再恢复。

历史副本变化可使带 `--legacy-source-comparison` 的检查失败。该模式用于检查有明确兼容任务的旧消费链；失败需审查版本与输入选择，不应为了得到绿灯重生成保留快照。内嵌数据和消费结构可用相应兼容专项检查。

`parse-sankey-data.mjs` 支持部门渐进迁移：单个部门文件存在 `meta.parser_schema_version: 1` 且提供 `l3_catalog` 时优先解析结构块；若正文仍有旧 Markdown DCM/A1 表格，则同一 L3/A1 由结构块覆盖，legacy 中未覆盖的剩余项继续进入快照，部门记录为 `source: hybrid` 并输出覆盖 warning。未提供结构块的部门继续走旧 Markdown 表格/标题解析，并在 stderr 打印 `[WARN] {部门} 未提供结构块(schema v1)，回退旧 Markdown 解析，存在漂移风险。`。生成的 `docs/company-sankey-data.json` 保留既有 `nodes`、`links`、`stats`、`processMappings`、`evidenceRefs` 等字段，并新增 `meta.departments[]` 记录各部门 `source: structured|hybrid|legacy`。

## 历史工作角色快照兼容

`docs/organization/` 的工作角色、岗位与花名册均是历史副本；生成器不根据它们确定当前任命或责任。保留空目录、历史编码与原文角色别名，不为让页面出现选项生成角色。

在明确维护旧展示兼容时，显式选择输入和新输出：

```powershell
npm run build:work-role-data -- --legacy-display `
  --source docs/organization/工作角色目录与岗位映射.md `
  --roster docs/organization/花名册.md `
  --out artifacts/legacy-display/work-role-data.json
```

兼容快照仍保留 `schemaVersion=work-role-data-v1`、`generatedAt`、`sourceHash`、`workRoles`、`workRolePositionMappings`、`workRoleAliases`。三类记录只允许 `draft|active|retired`。生成器精确核对所选副本中的“部门 + 岗位”；不一致只能保留 `draft`，`active`/`retired` 失败。全部检查通过后才原子替换显式输出，失败保留该输出旧内容。程序调用 API 为历史消费者保留；当前治理仍需外部材料、业务说明与有权确认。

### 流程工作角色绑定输入

流程治理结构块中的 `work_role_bindings` 继续引用同一结构块的 `evidence_catalog`。旧 Markdown 基线若需独立录入，必须在同一个“工作角色绑定”章节内同时提供两张受控表：绑定表固定使用 `binding_ref`、`process_ref`、`step_ref`、`participant_department`、`source_role_text`、`work_role_code`、`participation_type`、`status`、`evidence_refs`、`confirmation_basis`；“工作角色绑定证据”表固定使用 `evidence_ref`、`source_file`、`locator`、`source_excerpt`、`locate_method`、`status`。绑定表的 `evidence_refs` 只能引用同章节证据表，不能借用结构块或其他章节的证据编号。

`confirmed` 关系必须填写原文角色文本、行政人事确认依据和证据引用；证据必须为 `verified`、能定位到源文件具体位置、包含原文摘录，且 `locate_method` 不能包含 OCR。`proposed` 只保留为候选并输出 warning。confirmed 关系若存在悬空证据、待确认/OCR 证据、无效流程或行为引用、无正式工作角色、无参与部门岗位映射、生效期不符或重复 L3 owner，解析器会聚合错误并在写入公司快照前退出非零；有效 retired 角色或岗位映射只作为历史关系保留并输出 warning。

## 3000 与 PMO 的运行入口

3000 的构建、启动、依赖核对和正式启用条件见[应用运行说明](../apps/mdm-platform/README.md#本地准备及正式启用条件)。Windows 本机维护工具 `service:start`、`service:check` 定位固定实例，使用前核对授权、端口和配置。PMO 按[看板说明](../pmo/gantt-react/README.md#快速开始)区分开发服务与 5173 容器，核对页面与任务清单。

旧联合启动器会初始化结构、调用旧账号测试并结束监听进程，已退出仓库命令。原脚本以文本保留在 [历史启动器](history/retired-development-start/scripts/start-infomat-services.ps1.txt)。

## 独立的输入基线问题复核

`review:mysql:init` 准备指定复核库的表。`review:mysql:import -- --review-run <批次目录>` 初始化所需表并将已有待确认问题及原文材料导入该库。`review:mysql:serve` 缺省监听 `127.0.0.1:8765`，供人工核对证据、保存判定。三条命令使用环境显式指定的 MySQL 目标，写入前核对授权与恢复条件。此工具仅维护既有输入基线复核批次。3000 企业主数据与 3090 联合评审分别使用各自的应用入口。

## 审计与质量脚本

| 脚本 | 作用 | 输入 | 输出 / 副作用 |
|---|---|---|---|
| `check-codex-context.mjs`、`test-codex-context.mjs` | 校验 Codex 根入口、局部入口注册、UTF-8 字节预算、指令链、应用细节泄漏和重复提示 | 根 `AGENTS.md`、`DIRECTORY_OWNERSHIP.md` 注册块和各局部 `AGENTS.md`；夹具测试使用系统临时目录 | 上下文检查只输出结果；不写仓库文件、不连接数据库、不启动服务 |
| `check-dcm-bbm.mjs` | 校验DCM/BBM规则、部门映射、跨部门证据和驾驶舱数据；已识别流程治理结构块v1的L3/A1计数 | `docs/contracts/dcm-bbm-contract.json`、`docs/norms/`、PMO驾驶舱 | 默认写 `docs/reports/dcm-bbm-quality-report.md`；`--report=...` 可覆盖，`--no-fail` 仅用于历史问题汇总，不是当前治理门禁通过 |
| `verify-norms-source-mapping.mjs` | 盘点 `docs/norms` 源文件和部门映射表，核验 DCM/BBM 证据字段能否回到源文件编号、制度或表单名称、条款/表格/摘录位置 | `docs/contracts/dcm-bbm-contract.json`、`docs/norms/` | 默认写 `docs/reports/{日期}-norms-source-mapping-verification.md` 和 `artifacts/norms-source-mapping-verify/<run-id>/`，不写数据库，不修改映射基线 |
| `audit-a1-transfer-evidence.mjs` | 审计 A1 跨部门输入 / 输出证据 | `docs/contracts/dcm-bbm-contract.json`、`docs/norms/` | 默认写 `docs/reports/{日期}-a1-transfer-evidence-audit.md`；`--no-write` 可只读运行 |
| `ocr-source.mjs` | 对扫描 PDF 和图片源文件生成 OCR 待确认证据中间件；PaddleOCR 不可用时登记待复核 | `docs/norms/` 或指定文件/目录下的 PDF/图片 | 默认写 `artifacts/ocr/<run-id>/`；可显式写 `build/ocr/`，但不生成流程结论 |
| `test-ocr-source.mjs` | 校验 OCR 包装脚本的输出边界、复核登记和非结论化规则 | 一个扫描 PDF 样例 | 每次写新的被忽略目录 `artifacts/ocr/test-ocr-source-<随机值>/`，不清理旧批次 |
| `.agents/skills/process-evidence-mapping/scripts/run-process-input-baseline-review-workflow.mjs` | 串联来源覆盖检查、证据切块、可选向量检索及降级、候选抽取、v2 编译、引用校验和问题视图；可读部分继续，未读取来源和未复核视觉转录进入草稿问题及 `source_coverage.json`，无可用内容时非零退出；退出码为 0 不表示完整通过 | 用户指定资料或目录、部门名、比较用映射；可选 `--visual-transcripts <json>` 复用 OCR 的 source/blocks 记录或 `process-visual-transcripts-v1`，核对原文件 SHA-256、路径及页码/块定位，不调用识别引擎；旧纯文本参数兼容 | 只写 `artifacts/process-input-baseline-review/<run-id>/`，不写回 `docs/norms/`，视觉转录保持待复核 |
| `.agents/skills/process-evidence-mapping/scripts/update-input-baseline-review-todo-md.mjs` | 从 v2 生成未解决问题视图；只有“不是问题”且有理由时移除，同名匹配或派生 Markdown 状态不能关闭问题 | v2 JSON；兼容旧问题数组，保留 `--mapping` 命令参数但不据此关闭问题 | 写指定的人工待办 Markdown，不修改输入 JSON |
| `build-input-baseline-review-sankey-preview.mjs` | 从仓库根运行 `node scripts/build-input-baseline-review-sankey-preview.mjs --review-run <输入批次目录>` | 读取该目录的 `mapping_diff_items.json`。省略 `--review-run` 时仍使用脚本指定的历史输入批次 | 每次默认新建 `artifacts/sankey-preview/run-<随机值>/preview.html`，引用根目录 `echarts.min.js`，不写输入批次。显式 `--out <文件>` 按指定路径写入或覆盖，渲染时需在该文件旁提供 `echarts.min.js`。不写数据库 |
| `test-input-baseline-review-sankey-preview.mjs`、`test-sankey-preview-status.mjs` | 校验预览页生成和旧状态标记脚本的安全边界 | 在本机运行 `node scripts/test-input-baseline-review-sankey-preview.mjs` 核对输出路径、保留输入和图表内容。旧状态测试另需已有部门页面 | 生成测试使用系统临时目录和合成输入，旧状态测试只读核对页面 |
| `mark-sankey-preview-status.mjs` | 旧批量预览标记脚本的安全兼容入口 | 无 | 不再批量修改正式部门桑基图，只输出 deprecated/no-op 提示 |
| `rebuild-department-sankey-page.mjs` | 从部门已确认流程映射 Markdown 重建单个部门桑基图 HTML | `docs/norms/{部门}部门-能力-流程-系统映射关系.md` | 写 `docs/norms/{部门}部门能力流程系统桑基图.html`，不读取待确认产物 |
| `init-input-baseline-review-mysql.mjs` | 初始化输入基线问题复核 MySQL 表结构 | MySQL 连接环境变量 | 写入 MySQL schema，不写仓库真源 |
| `import-input-baseline-review-mysql.mjs` | 将问题识别批次产物、原文摘录导入 MySQL | `artifacts/process-input-baseline-review/<run-id>/` | 写入 MySQL 待确认问题库和原文摘录 |
| `input-baseline-review-service.mjs` | 启动输入基线问题复核网页服务 | MySQL 待确认问题库 | 页面从接口读取题目和原文高亮，选择结果直接写 MySQL |
| `input-baseline-review-core.mjs` | 输入基线问题复核 MySQL schema、原文匹配、高亮和仓库方法 | 待确认 JSON、`chunks.jsonl`、MySQL pool | 供导入脚本、服务和测试复用 |
| `test-process-evidence-skill.mjs` | 检查技能名称、参考链接和现有合同枚举；不以关键词禁令、固定标题或固定措辞证明行为正确 | `.agents/skills/process-evidence-mapping/SKILL.md`、引用文件及技术合同 | 只读静态检查，来源覆盖与证据边界由隔离工作流验证 |
| `.agents/skills/process-evidence-mapping/scripts/test-input-baseline-review-workflow.mjs` | 用合成制度回归 v2 生成、错误引用拦截、问题关闭规则、混合来源部分草稿和全不可读停止；验证视觉记录路径/摘要/定位拒绝、低高置信度均待复核、现有 OCR 枚举兼容及编译器不得省略视觉来源清单 | 合成制度、图片、OCR记录和 JSON 反例；不连接向量服务或运行识别引擎 | 每次写新的 `artifacts/process-input-baseline-review/test-v2-<随机值>/`，不清理旧批次，不表示真实视觉识别或业务验收 |
| `.agents/skills/database-to-process-json/scripts/run-database-to-process-json.mjs` | 从指定的 CXSYSYS.dbo 结构快照生成一个未审核 V7 JSON 和逐项证据包；按业务名称交付，判断分叉从独立判断节点发出；旧稿人工内容保留，未匹配结构或冲突关系明确阻断；字段证据保留真实物理列名，只读摘要不升级为流程核验结论 | 明确主表或表单模板、`database-process-evidence-v1`快照、可选旧版3001 JSON及绑定快照的只读核验文件 | 只写新的 `artifacts/database-process-json/<run-id>/`，不连接数据库、不写数据库；本机数据库转JSON专项覆盖人工内容保留、冲突阻断、物理列名及核验文件反例 |
| `.agents/skills/database-to-process-json/scripts/export-cxsysys-readonly-snapshot.ps1` | 在明确授权后，用专用只读账号对快照允许的表和字段做限列、限行、无原值摘要核验 | 结构快照、主表、工作流、进程级只读连接环境变量和`-ConfirmReadOnly` | 只写指定的本地核验JSON，记录快照文件SHA-256、核验时间、权限摘要及逐列计数；旧核验文件缺少必填信息时须重新导出，不执行数据库写操作 |
| `test-input-baseline-review-mysql.mjs` | 校验MySQL表结构、原文高亮、对比色按钮和服务页面约定 | 测试问题识别批次夹具 | 每次写新的被忽略目录 `artifacts/process-input-baseline-review/test-input-baseline-review-mysql-<随机值>/`，不连接真实 MySQL，不清理旧批次 |
| `glossary.mjs` | 查询仓库术语表 | `docs/glossary.md` | 只读查询 |

## 局部或历史工具

| 脚本 | 作用 | 当前注意事项 |
|---|---|---|
| `analyze-layout.js` | 快速计算旧布局样例的行数、画布高度和列起始位置 | 只读输出，可通过 `npm run analyze:layout` 运行；不属于流程治理主线 |
| `build-feedback-sankey.mjs` | 给单个历史部门桑基图 HTML 注入反馈交互 | 会直接改 `docs/norms/{部门}部门能力流程系统桑基图.html`，仅在明确维护该历史展示页面时运行 |
| `generate_digital_project_gantt_8k.py` | 固定 2026 年旧图表的 8K 图片导出，必须提供现存 `--source <md>`；可用 `--output`、`--font` 或 `GANTT_FONT_PATHS` | 历史渲染工具；默认输出被忽略的 `artifacts/pmo/gantt8k/`，不是当前 PMO 生成链 |
| `render_gantt_h5_png.mjs` | 历史 H5 图片导出，必须提供现存 `--input <html>`；支持 `--output`、`--chrome`、`--port` | 默认输出 `artifacts/pmo/gantt8k/`；`--profile-dir` 指定新 profile 的父目录，仅清理本次创建的独立子目录；既有目录保留 |
| `merge_norms.py` | 合并 norms-formatter 产物，可用 `--src` 和 `--out` 指定目录 | 默认读取 `docs/norms/` 并写入 `docs/norms/merged/` |
| `audit-customer-file-acceptance.mjs`、`test-customer-file-acceptance-audit.mjs`、`test-customer-file-boundary.mjs`、`test-customer-file-sankey-labels.mjs` | 历史客供文件边界、标签和审计兼容工具 | 审计测试每次写新的 `artifacts/customer-file-acceptance/test-<随机值>/`，不删除共享目录或旧成果；结论不代替业务确认 |
| `convert-u8softhelp-chm-to-md.mjs` | 将 U8 帮助 CHM 转换为 Markdown 参考材料 | 原始 CHM 须恢复后运行；全量转换替换同名生成文件并更新索引，保留其他历史文件，不删除共享输出目录 |
| `harden-a1-cross-transfer-fields.mjs`、`normalize-norms-sankey-h5.mjs` | A1跨部门字段和部门桑基H5专项整改工具 | 写入必须使用脚本声明的显式开关；运行前确认目标文件并先执行只读检查 |
| `source-boundary-rules.mjs` | 为源文件边界检查提供共享规则 | 内部模块，不作为独立业务命令 |

## 修改规则

- 新增或修改仓库级脚本时，遵守 `scripts/AGENTS.md`，并在脚本头部或本 README 写清用法、输入、输出、是否写文件、是否写数据库和验证命令。
- 修改 `parse-sankey-data.mjs` 后，至少运行 `node scripts/check-dashboard-data.mjs` 及本机 `scripts/test-parse-sankey-structure-block.mjs` 的纯解析合同。
- 调整导入脚本时，按实际消费方验证。3000 检查企业主数据、账号授权或分类发放接口；3001 检查受影响的文件格式；旧快照导入仅运行该格式的兼容专项。
- 不在本目录新增一次性输出、截图、数据库、日志或缓存；这些应放入本地临时目录或按边界文件先写迁移提案。
## 跨流程离线校验

从仓库根目录运行。输入为[全局字典](process-governance/chain/master_registry.json)、[采购链绑定](process-governance/chain/chain_manifest.json)及绑定文件相对路径下的两份原生流程快照。使用 Node.js 及 3001 已安装的 Ajv 依赖。[CLI](process-governance/validate-chain.mjs) 直接调用共享校验函数，按各文件原生 V8/V9 校验，无需启动服务。所有输入只读，数据库和网络不参与。

```powershell
node scripts/process-governance/validate-chain.mjs --registry scripts/process-governance/chain/master_registry.json --manifest scripts/process-governance/chain/chain_manifest.json --out artifacts/process-chain-validation/20261207-purchase/chain_conflict_report.json
```

省略 `--out` 时向标准输出写完整 JSON。指定输出时，CLI 仅新建报告或原子替换同链报告。退出码 `0` 表示本次所有检查项通过，`1` 表示存在冲突，`2` 表示输入、原生校验或输出失败，`3` 表示无已证实冲突但有证据缺口。输入失败信息写入标准错误，调用方应先读取本次退出码，再消费报告。可用 `python .local-tests/test-process-chain.py` 在临时目录运行本机合成回归。

**文件合同。** `registry` 定义对象、字段语义类型及兼容的本地类型名、角色别名、系统、状态机和职责分离政策。行政人事在 3130 维护组织和员工资料，3000 读取生效目录并按授权发放。确认与交接见[职责分工](../apps/README.md#职责分工)。试点文件中的别名、类型及对象映射均为候选。已有经确认的治理记录可在 `basis.source` 或具体规则的 `source` 引用。外部业务政策的确认由有权主体提供。校验器只消费声明，不验证签批人身份。

`manifest` 固定 registry 的 ID、修订和文件 SHA-256，并固定每份流程的路径、原生版本、`process_ref` 与文件 SHA-256。修订输入后需重新核对绑定及摘要。对象、字段和节点按稳定标识绑定，同名文本只作提示。`bindings.*.complete` 表示对本次全局字段集合是否已完整盘点该局部对象。`role_catalog_complete` 表示岗位别名表是否封闭。候选字典或候选 manifest 下，依赖业务解释的结果进入 `insufficient`，同时保留可算出的 `candidate_result`。原始标识失效、原生枚举非法、重复绑定等输入错误直接拒绝本次校验。

| 规则 | 判定依据 |
|---|---|
| IF-01、IF-02 | 按交接对逐字段检查两端映射、全局类型与局部类型。`same_object` 对应同一全局对象和字段，`reference` 可表达采购订单号进入验收单订单引用。映射未盘全时，缺项列为待补。 |
| IF-03、IF-04 | `fields[].required` 声明该交接必需的字段。结合上游 `create/update`、具体更新字段、下游办理和存在条件核对。`guaranteed_fields:null` 表示未知，数组表示该交接完整的保证交付字段集。V8 缺少存在条件，字段保证需显式提供。V9 条件操作需有适用的交接 `condition` 才纳入覆盖。两端明确绑定不同系统时，核对 `transfer_method`。 |
| ST-01、ST-02 | `objects.*.state_field` 指定状态字段。`transitions[]` 绑定对象、节点、起止状态及依据，核对实际字段更新或显式映射的 `lifecycle_event_ref`，并检查 `state_machines[object].allowed`。生命周期保管状态或流程图连线本身均不足以确定单据状态。 |
| ST-03、ST-04 | 仅对 `complete_state_graphs` 中已声明完整且有证据的状态图检查从起点可达和能抵达终态。并发检查使用 `parallel_writes[]` 中有来源的并发场景。两端分别引用转换 ID 或 `{binding,node,state}`，结合 `same_instance` 和两端实际更新字段判断重叠。相同岗位、相似流程或两个静态更新节点本身不足以证明并发。 |
| RL-01、RL-04 | 按原始角色文本精确匹配岗位别名，输出未知项和多义别名。已确认的封闭目录可判定命名冲突。 |
| RL-02、RL-03 | 用 `sod_rules` 的互斥操作和 `sod_checks` 的两个作用端点核对角色级互斥，绑定须命中实际数据操作。人员级互斥需要同一办件的办理人，当前离线文件仅报证据不足。固定和动态执行主体分别检查，后者需按办件解析。 |

**报告证据。** `inputs` 给出原生版本、稳定标识、摘要与单流程校验结果。`handoffs` 展示节点系统声明、原生操作、字段取值来源及跨流程来源文字，V8 缺少的属性显示为 `null`。`findings[].evidence` 以 `manifest#`、`registry#` 或 `process_ref#` 加 JSON Pointer 定位。规则覆盖范围是 manifest 已声明的交接、并发场景与政策，报告不是实际交易审计。试点输入位于本地 `artifacts/`，独立检出需提供同摘要快照。

## 应用关系检查和离线图

在仓库根使用 Node.js 22 或更高版本。脚本读取公开的应用清单、门户目录、指定的部署文件、相关代码及可选本机参考路径。校验和生成均不启动应用、不访问数据库、不读取私有配置，不改写原始清单。

| 命令 | 作用和输出 |
|---|---|
| `npm run check:workspaces` | 只读核对入口归属、部署端口、应用维护文件、跨应用依赖和门户资源。可追加 `-- <id>` 查看某个工作空间或入口 |
| `npm run watch:workspaces` | Windows 前台检查。保存工作空间清单或门户目录后重跑，按 Ctrl+C 结束 |
| `npm run map:workspaces` | 校验通过后用 `workspace-map.html` 模板在 `artifacts/workspace-map/map-*/index.html` 创建独立离线图，既有批次保留 |

本机维护说明见 `apps/WORKSPACES.md`。本机有对应测试时，从仓库根执行 `node --test scripts/workspaces.test.mjs`。离线检查不替代运行证据。
