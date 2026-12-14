# 共享数据中台

[数据更正接口](corrections/README.md)供 8080 控制面在本机使用合成数据验证目录、快照、事务、冲突和回执。该接口独立运行。工作台只读查阅，存货试点独立联测。

当前可在本机从数据地图、物理字段和既有血缘建立版本目录，接收隔离文件，形成可追溯的分层批次。可以用两组合成数据演练部门授权、应用复用、质量告警和调用审计。业务数据接入、身份授权、门户发布和正式验收均未开启。建设目标、后续顺序和验收口径见[建设规划](PLAN.md)。

**首个供数试点为存货主数据。** 从[试点接入与复验](inventory/README.md)进入。执行 `node apps/data-platform/inventory/verify.mjs` 运行隔离链路、锁版检查及[生产订单、齐套、执行和追溯读模型](projections/README.md)的联测。试点使用 3000 的单档发放结构，标准接口为 `/api/inventory/v1/` 下的三项查询。下文的工作台、示例任务和 `/api/v1/` 保留原有合成演练范围。二者没有共享授权或正式业务数据。

## 五阶段贯通复验

[存货](inventory/README.md)、[生产订单](orders/README.md)、[物料齐套](kitting/README.md)、[生产执行](execution/README.md)和[质量追溯](traceability/README.md)均已完成本机隔离供数联测。复用只读网关，各自维护授权、契约和日志。后三个域的[公共操作说明](domains/README.md)包括队列、权限、降级和恢复。

从仓库根运行 `node apps/data-platform/verify-chain.mjs`。该[隔离联测](verify-chain.mjs)依次启动五个临时回环实例，使用合成发放件、独立账套和应用授权读取同一明细。先查缺料，再用补足后的余额重算。末道报工后仅把新增事实交还订单模型，复核历史数量未变、已关闭需求退出齐套，最后把执行日志交给追溯模型。服务在运行结束后关闭。结果存入 `artifacts/data-platform/qualification/chain-*/chain.json`。

使用 Node.js 24 和已安装 jsonschema、referencing 的 Python 3，运行 `node apps/data-platform/verify-chain.mjs --all` 追加各域完整契约、性能和本机覆盖率复验，输出同目录的 `results.json`。完整检查需要本地测试文件，源码单独分发时可运行上述贯通场景及各域的 `verify.mjs --contracts`。测试仅写独立本机目录，不连接正式数据库、操作设备、扣减库存或触发实际通知。

## 先打开工作台

在仓库根目录使用 Node.js 24。当前核验环境为 Windows、Node.js 24.22.1、Edge 100% 缩放、1699 × 828 CSS 像素内容区。命令行核对和静态检查不依赖浏览器。交互查阅使用已安装的 Microsoft Edge 和本机 Playwright，需支持 `routeWebSocket`。本机复验版本为 `1.60.0-alpha-2026-04-14`。可通过 `PLAYWRIGHT_MODULE` 指定受信任的本机模块入口绝对路径。缺少依赖时可继续使用 `verify` 和 `asset` 查阅。结构适配依赖本机已有快照，单独分发源码无法重建这些输入。

```powershell
$cli = 'apps/data-platform/cli.mjs'
node $cli build
node $cli versions
node $cli verify
node $cli serve
```

`serve` 直接打开独立的 Edge 窗口。命令输出 `mode` 和目录版本，关闭窗口或按 Ctrl+C 即退出。应用在进程内响应页面请求，无可供其他程序访问的 HTTP 地址。兼容参数 `--port 0` 可省略，指定其他值会在读取目录前被拒绝。曾使用 `origin` 探测状态的脚本请改用 `verify --version <目录摘要>`。自动化若需要外部 HTTP 地址，须另行申请独立服务。

已有多个版本时，为 `verify`、`serve`、`template` 和 `examples` 加上 `--version` 和需要的完整摘要。没有目标版本时先核对快照再构建，不能按文件时间猜测版本。

Windows 上，关闭窗口后若等待浏览器清理超过 5 秒，独立命令会提示当前状态并调用 Playwright 的退出清理。此时 Edge 连接若仍未断开，命令以失败状态退出。出现提示时请核对命令退出状态。

- **从资产查影响**　在“物理字段”中搜索“投产数量”。按系统、表和字段选定对象，核对证据并追踪上下游。候选关系要单独勾选，引用或对应关系不参与传值推导。默认深度 3，最大 8，单次最多返回 250 个节点，截断后可从边界节点继续查。
- **从指标找来源**　进入“共享服务”，选择“数量差异行数”及“生产核对汇总”，查看 `differenceCount` 的加工路径和来源列。点击“系统 · 表.列”定位物理字段。界面只展示演练口径。
- **查隔离原因**　打开“合成演练”，比较两组任务的输入、唯一键、关联条件、输出和异常。工作台永远从内置合成输入生成示例，不会显示本机另行导入的批次。每次启动按当时的模拟消息时间生成服务版本，目录版本可保持相同。
- **核验本机状态**　页面内的 `GET /api/health` 返回 `infomat-data-platform`、`ok`、`local-readonly` 及所选目录版本。`/api/summary`、`/api/assets`、`/api/asset`、`/api/trace` 提供元数据。`/api/product` 和 `/api/services` 只展示合成样例与模型。此工作台无企业登录能力，仅用于受控的单机环境，不得转发到网络。

### 离线页面复验

工作台从同源的 `/foundation/` 加载 `tokens.css`、`components.css` 和 `ui.js`。三份文件随工作台一起分发。修改公共组件时，按[公共基础库说明](../../packages/foundation/README.md)从源文件同步，保留工作台独立运行的能力。

在仓库根目录运行 `node apps/data-platform/verify-workbench.mjs --static`，核对副本、响应类型、只读限制和静态文件范围。去掉 `--static` 可用本机 Edge 和 Playwright 检查搜索、分层筛选、候选关系、三个弹窗和加载失败后的重试。静态验证在回环临时端口读取合成目录，结束后关闭。桌面检查通过浏览器进程管道运行，不启动 HTTP 服务或浏览器调试端口。两者均不读取本机快照。截图和结果保存在 `artifacts/data-platform/workbench-*/`。

## 复验一批数据从来源到使用方的路径

下面各条命令按顺序执行。使用已经构建并核验的目录。若本机有多个版本，先明确 `$version`。每一条都能单独重跑，首次示例不依赖工作台常驻。

```powershell
$cli = 'apps/data-platform/cli.mjs'
$version = (node $cli verify | ConvertFrom-Json).version
$sample = node $cli template --version $version | ConvertFrom-Json
$batch = node $cli process --version $version --input $sample.file | ConvertFrom-Json
$key = $batch.revision
node $cli inspect --release $key
node $cli lineage --release $key --view production-summary --column differenceCount --row 1
$run = node $cli exercise --release $key | ConvertFrom-Json
$run
node $cli usage --release $key --journal $run.journal --head $run.head
node $cli process --input $sample.file --base $key
```

| 步骤 | 应核对什么 |
|---|---|
| 生成与加工 | `template` 写入唯一命名的示例文件。`process` 按显式来源、全键及模型配置构建隔离批次，并自动保存一次质量结果。`releases` 列出已有批次。相同输入接续重放应返回同一 `revision` |
| 分层和质量 | 预期 5 个输入、2 个明细、2 个汇总、4 个视图、3 项指标、1 个标签。样例刻意保留缺失与冲突，17 条来源记录中有 6 条隔离，42 个必填位置有 1 处为空。关联后的 4 条明细与来源记录的粒度不同。`eligible=false` 表示本地检查未通过。即便为真，也不代表可以发布 |
| 回溯 | 省略 `--row` 得到列依赖，填写从 1 开始的视图行号可查该行的来源事件和主数据映射位置。`value` 标明直接参与列计算的字段，`dependency` 列出同任务内的其他输入，供检查连接、筛选和维度。按消息当时的映射查找旧列名 |
| 网关 | `exercise` 在本机临时端口运行两个独立应用身份的合成联测，结束即关闭。只接受能从内置合成输入完整重建的批次。联测允许观察隔离后保留的合成行，不能据此放行有异常的正式数据 |
| 影响和复用 | `usage` 核对审计链顺序、尾摘要和批次，按视图、列、应用列出成功查询、脱敏范围、行数、响应体字节和关联来源。鉴权失败和仅查询目录不计入取数。单次日志无权代表其他应用或全量使用率 |
| 断更检测 | 运行 `node $cli watch --release $key` 可每 5 秒复核固定版本，首轮及告警变化时保存结果，Ctrl+C 结束。它不会自动换批或发送通知。`inspect` 可随时重新计算 |

### 如何接续与恢复

1. 先读[来源变更协议](INGEST.md)、[加工契约](JOBS.md)和[共享模型](MODELS.md)。复制模板为输入区中的新文件，保留完整任务集合、字段身份及配置。每个输入用自己的连续序号。已有快照的增量用 `process --input change.json --base` 加原批次摘要，无变化的任务保留空事件数组。任一输入断档、错版或重放冲突时先检查该输入，保留原批次。
2. 变更消息携带的源列名可以按原字段身份重新绑定。物理列身份、目录版本、数据类型或键语义改变时，先以 `diff --from` 原目录摘要 `--to` 新目录摘要检查受影响对象，再按新契约独立全量重建、对账。不能用旧批次越过版本检查。`asset --id` 加字段标识可核对单个资产。
3. 在[模型配置](models/definitions.json)中按已有源和维度声明明细、汇总、指标、标签及应用视图。新增看板可在模板的 `definitions.ads` 中引用已有 `production-totals`，保留 `ownerDepartment` 和所需指标列。沿用同一批次链时，历次指标、标签与依赖定义均核对摘要，定义变化需要新版本。独立新链之间仍需人工比对口径。演练中的统一标识、部门与指标不能直接用于业务。
4. 只核对单个加工任务可运行 `examples`，或按加工说明使用 `run --contract contract.json --inputs inputs.json`。`batches` 和 `batch --id` 加摘要读取该类结果。它们与完整分层批次分开保存。
5. 目录版本和完整批次都按内容摘要存储，读取时重新核验。失败不自动推进，保留上次核验通过的版本及原输入。恢复时明确选择旧目录和旧批次，分别运行 `verify`、`inspect` 和 `lineage`。不要覆盖原件或删除并发写入留下的待查文件。目录工作台只按目录版本重建新的合成演练。

### 存储与权限

全部本机资料在 `artifacts/data-platform/runtime/`。`versions/` 保存目录，`inbox/` 为输入区，`batches/` 保存独立任务，`releases/` 保存四层结果及父批次摘要，`checks/` 保存质量观察，`audit/` 保存逐次调用。输入只允许目录内单个普通 JSON 文件，文件名由英文字母、数字、下划线、短横线及 `.json` 组成，最大 16 MiB。保留目录、原始消息、模型、批次、审计文件和单独保管的尾部摘要才能持续复核。

**完整批次在 ODS 保留来源值，包括未进入明细的行。** 仅允许隔离合成或已获准的脱敏输入。执行前确认本机目录访问范围。不可写入账号、密钥、正式业务行或个人明细。默认不随 Git 分发。摘要可校验改动，不能代替加密、签名、独立审计存储或备份。

质量检查在必填位缺失、无有效明细、接入断更、未来时间戳、源行数量异常、隔离或主键映射异常时返回告警。默认实时水位到 60 秒即告警，单源行数相比上一批变化超过 30% 提示波动，必填完整率低于 99.5% 报错。30% 是演练参数。首批没有变化基线，缺失项不会被填默认值。离线日批须另配截止时间。指标是否正确需要另行对账。

## 统一只读出口

[网关](gateway.mjs)接收独立的 ADS 快照、由服务端提供的身份验证函数、角色策略和审计函数。身份包括应用、主体、角色和部门。每次调用重新鉴权，先校验应用和列授权，再在所属部门内分页。敏感列只有单独准许读取明文时才解除掩码。缺配置或拒绝访问时不提供数据。演练策略及内存随机身份见[联测程序](exercise.mjs)，[客户端](consumer.mjs)只依赖 HTTP，限本机合成用途。

| 接口 | 约定 |
|---|---|
| `GET /api/v1/views` | 返回该身份可见的视图、列、脱敏标记、目录版本和供数版本 |
| `GET /api/v1/query` | 必填 `id`、`revision`、`columns`，列名用英文逗号分隔。`offset` 从 0 开始，`limit` 为 1 至 100，默认 30。版本不符返回 409，身份无效返回 401，越权返回 403，参数错返回 400，审计不可用返回 503 |

网关预先按部门划分内存行，最多缓存 256 个分页结果，版本、角色、应用、部门、授权列及分页参数共同决定缓存范围。网关不会调用采集器或执行后台 SQL。日志记录请求标识、获验证的身份、版本、路由、可核对的视图、列、脱敏、状态、行数、字节、缓存和处理耗时。未认证调用没有可信主体。日志不存口令、原始请求串或响应行。审计写入失败即停止本次供数。网关入口与元数据工作台分开，当前没有常驻数据网关。

## 本机验证

先构建目录，再从仓库根运行 `node --test --test-concurrency=1 apps/data-platform/test/*.test.mjs` 和 `npm.cmd run check:workspaces -- data-platform`。本机测试按仓库规则保留，不随 Git 分发。没有目录时部分集成用例会跳过，须核查跳过数。来源适配器读取 `artifacts/data-map-service/source/` 中的概念快照及 `artifacts/data-lineage-review-service/` 固定输入，按[适配器](sources.mjs)和[路径配置](../data-map-service/config.mjs)核对摘要。缺少原始快照时停止重建，不连接正式系统补取。
