# 服务边界与增量准入

[模块归属登记](domains.json)记录维护边界、端口与门户入口标识。[门户目录](../apps/infomat-portal/portal-catalog.json)定义导航、检索和展示范围。业务职责和确认主体见[应用分工](../apps/README.md#职责分工)，办理权限及实际可用动作由目标应用核验。登记不授权接入、发布、跨库访问或删除。

## 先确定变更落点

1. 同一岗位、同一数据范围和同一操作权限下的筛选、排序、导出或展示，先复用现有视图。动作需要独立名称时登记检索词和可复现的落点，保留旧入口、历史批次和权限验证。
2. 需要独立状态、校验或业务规则时，在主责应用中建立内聚模块。先核对维护方、输入、输出、失败条件及回退方式。共用账号、基础组件和接口契约按授权复用。
3. 只有已经说明独立业务边界、独立责任主体、独立伸缩、异构技术栈或强故障隔离需要时，才可申请新增服务或监听端口。静态分析、单个查询和临时评审优先沿用当前入口。填写 [RFC](rfc/README.md)，由独立评审人核验，附同一变更的 [ADR](decisions/TEMPLATE.md)。审批通过后仍需另行取得实际发布和数据访问授权。

| 对象 | 维护和验收边界 |
| --- | --- |
| 3130 与 3000 | 员工资料维护和按类别发放分开办理。候选配对存储的约束与回退见 [配对方案](decisions/paired-directory.md)。 |
| 3001 与 3090 | 个人编制和跨部门走查分开。编制工具只在主动下载时保留草稿。评审记录与隔离身份单独核对。 |
| 9997、9992 与字段有值分析 | 血缘依据、字段职责修订、静态快照分别核对。跨页定位传递已知字段身份，缺证据时保留待核查。 |
| 9998 与 3088 | 保留批次快照、指定编号的即时出库核对、出入库明细反查三种口径。9998 维护入口单独校验角色、票据和恢复副本。 |
| 其他目录 | 工程资产在 packages、scripts、architecture 和仓库级工具配置中维护。现有外部参考和本机专用页面只能按登记范围使用。 |

新增服务间业务调用先明确提供者和消费者。通过受控网关及已声明的 OpenAPI 或 JSON Schema 传递数据，核对调用身份、资源范围、错误响应、兼容和重试。禁止导入其他服务的存储实现、创建跨库外键或视图，以及通过拼接库名绕开接口。对历史直连先记录来源、只读限制、替代契约和切换证据，获准前保留既有数据与历史程序。静态扫描不能作为正式断开连接或数据库已完成整改的证据。

## 提交与集成检查

在仓库根使用 Node.js 24 执行 [架构门禁](../scripts/architecture-guard.mjs)。各模式只读，失败返回非零状态码。先核对本次目标中的领域登记、门户目录及配套脚本。`--staged` 从 Git 索引取文件，`--base` 比较提交，均看不到未纳入相应版本的工作区文件。完整暂存检查还依赖根 `tsconfig.json`，具体条件见[脚本说明](../scripts/README.md#门户与增量质量检查)。

| 命令 | 核对范围 |
| --- | --- |
| `node scripts/architecture-guard.mjs` | 核对工作区的领域登记、门户入口归属、ADR 结构及 npm 清单和锁。 |
| `node scripts/architecture-guard.mjs --working` | 只读预演当前工作区相对 HEAD 的差异，包括未忽略的新文件。这个范围可能同时包含其他任务。 |
| `node scripts/architecture-guard.mjs --preview-stdin` | 从标准输入读取候选文件清单，只在内存中把列出的工作区变动叠加到 HEAD。未列出的文件保持 HEAD 版本。 |
| `node scripts/architecture-guard.mjs --staged` | 比较 HEAD 和 Git 索引。只使用暂存版本匹配同次变更的 ADR 和 RFC。 |
| `node scripts/architecture-guard.mjs --base <ref>` | 比较给定提交与 HEAD。CI 应先取得真实基线及提交历史。基线无效时直接失败。 |
| `node scripts/architecture-guard.mjs --self-test` | 使用合成变更和临时公私钥检查拒绝、签名、自批、篡改和通过路径。 |
| `node scripts/architecture-guard.mjs --inventory` | 输出兼容资产、废弃操作、开关期限、待核实的接口引用、重复直接依赖、锁文件和模块归属。 |

预演清单使用 UTF-8，每行一个相对仓库根的 Git 路径，分隔符用正斜线。也可直接传入 NUL 分隔的路径。仅接受相对 HEAD 发生变化或未被忽略的新文件，拒绝空清单、通配符和重复路径。改名须同时列出原路径和新路径。首次接入时须包括领域登记、门户目录、实际改动和对应的 ADR、锁与适用的 RFC。PowerShell 可用 `Get-Content -LiteralPath <已核对的清单文件> | node scripts/architecture-guard.mjs --preview-stdin`。预演只按整文件取值，无法代表人工选取的局部改动。它不修改索引、不自动暂存，也不能替代真正的 `--staged` 与 `--base` 检查。

新增应用、独立服务、监听端口、门户入口、动作视图、跨服务调用、核心模型或第三方依赖时，随改动提交对应领域的 ADR。领域归属或模块类型调整须写明迁移影响。已有服务增加监听也须核验新增范围。首次接入保留门户旧标识与现有端口的对应关系，后续改名或更换归属须说明旧客户端如何继续使用。新服务或端口须由独立评审人核对并签署[变更摘要](rfc/README.md)。工程自动化中的隔离契约测试如需创建临时存储，须提供集成 ADR。业务应用仍禁止直接导入其他应用的存储实现。

新增 npm 直接依赖及版本调整采用确切版本，按包更新相邻 package-lock.json，记录名称和版本，检查目标平台是否可以用 npm ci 复现。单独改变锁内直接依赖的解析版本同样需要核验。根目录锁统一公共工具，独立发布单元保留自身构建锁。

差异检查以受支持的源码、清单、常用监听写法、SQL、模块引用和可识别的请求为依据，无法穷尽动态生成的查询、混淆代码、外部部署配置和实际授权。静态检查阶段仍须审查依赖方向、测试替代实现和部署清单。独立审批信任配置及门禁工作流本身须由受保护的 CI 环境维护。仓库内脚本无法替代平台分支保护。

## 定期复核

本机[工作流定义](../.github/workflows/quality.yml)在每月和手工触发时执行 `npm run inventory`。先核对目标分支是否包含该工作流与根包命令，再查远端运行记录。发布评审前也可在仓库根运行以下 PowerShell 命令。第一条执行合成正反例，第二条将本地清单保存在当前会话内存中。

```powershell
node scripts/architecture-guard.mjs --self-test
$inventory = node scripts/architecture-guard.mjs --inventory | ConvertFrom-Json
$inventory.summary
$inventory.deprecated | Select-Object method,route,file,pathLine
$inventory.switches | Select-Object module,name,status,locations
$inventory.noClientReference | Select-Object file,pathLine,route
$inventory.dynamicReferences | Select-Object route,hints
$inventory.unavailable
$inventory.duplicateDirectDependencies | Where-Object status -eq 'version-split' | Select-Object name,uses
```

[清单脚本](../scripts/architecture-inventory.mjs)以北京时间标记检查日。只读结果中的 `automaticDeletion` 始终为 false。可按下表定位候选。

| 清单字段 | 证据和复核动作 |
| --- | --- |
| `reviews`、`deprecated` | 前者来自领域登记，按对象列出最多三处静态线索。后者只认应用及集中 OpenAPI 中的 `deprecated: true`，按操作列出方法、契约文件、路径行和 JSON 指针。客户端路径引用不区分 HTTP 方法。例如旧写入接口退出后，同一路径上的查询仍可能在用。 |
| `switches` | 按模块和开关名汇总公开源码中的环境变量标识及行号。临时开关有明确退役日期时，在同模块的受检源码中加独立注释 `// @flag-expires FEATURE_EXAMPLE YYYY-MM-DD`，填入已确认的实际日期。到期当日列为 `expired`，未来日期为 `not-due`。缺失日期、无效或冲突日期分别列为 `no-expiry-recorded`、`invalid-or-conflicting-expiry`。核验用途、启用范围和回退条件后再决定保留、延期或退役。不得据此关闭授权和保护开关。 |
| `noClientReference`、`dynamicReferences`、`unavailable` | 在主责应用和契约 `x-sources` 涉及的模块中检索页面路径、常见前缀拼接和参数模板。三项分别表示未识别到客户端路径、只找到可能匹配的动态路径、缺少提供方或客户端源码。健康探针单列计数。按操作编号核实旧客户端、脚本、通知回调和服务间调用。任何一项都不能独立证明接口无人使用。 |
| `duplicateDirectDependencies` | 对比多个 npm 清单直接声明的同名依赖。沿 `declaration` 和 `resolution` 指针定位声明和锁内实装版本。优先核对 `version-split` 的兼容范围。相同版本可由独立发布单元分别持有。未解析项先核对锁，不推定应合并。 |

清单只扫描当前检出中受 Git 管理或未被忽略的公开资产。开关检索覆盖应用根部和 server、frontend、src、public 下常见的 `env.NAME`、`env?.NAME` 写法，按 FEATURE、ENABLE、DISABLE 前缀及 ENABLED、DISABLED、ONLY、EXPERIMENTAL、LEGACY、PREVIEW 后缀定位。未穷尽动态拼接、外部客户端、私有部署配置和传递依赖。不会读取运行密钥、访问日志或业务库，也不会发送通知。

每次复核保留检查日期、候选路径、使用证据、兼容与恢复条件、处理结论和下次复核条件。缺少调用证据、替代路径或退役授权时保留原对象。获准调整时另行提交变更，更新契约或锁、验证旧客户端和历史可读性、运行相关回归及 `npm run quality`，再核对实际候选差异。保留必要的回退办法与历史记录。

## 集成与验收

[门户验收清单](portal-rollout.md)分别记录 8080 和 9998 的切换证据、其他应用的兼容路径、候选验证及未验收范围。后续状态按对应实例复核。[公共组件](../packages/foundation/README.md)和[业务接口](contracts/README.md)分别记录样式与契约范围。根命令和副作用见[脚本入口](../scripts/README.md#门户与增量质量检查)。

`npm run quality` 执行基线校验、编译和隔离测试。实际候选差异还须执行 `npm run check:changes -- --base REF`。拉取请求和合并队列使用各自的目标提交作为基准，推送到 `master` 时取本次推送前的提交。基准不存在、缺少必要证据或校验失败均阻断该次检查。对既有接口新增可选能力时更新契约版本并保留旧客户端定义。无法证明兼容时提供独立版本路径和旧版本回归。新增依赖的准确版本和锁必须匹配对应决策。

[工作流](../.github/workflows/quality.yml)中用于合入判断的检查名为 `Infomat quality`，只申请仓库内容读取权限。每月和手工触发时额外运行复核清单。以[目标配置](required-checks.json)核对实际主干，执行 `node scripts/verify-mainline.mjs` 读取远端状态。工作流文件、配置目标和本地钩子不能证明检查已在主干生效。

### 合入证据

执行 `node scripts/verify-mainline.mjs` 时，脚本只读取 GitHub 的分支规则和实际运行记录。默认核对当前分支末端。核对一段时期时，用 `--since BASE_SHA` 指定经确认的起始提交完整哈希，起点本身不计入。本机 Git 必须包含远端目标及其连续的第一父提交链。

检查每项合入对应的拉取请求、基准和来源提交、合入前成功完成的检查，以及合入后目标提交的推送检查。工作流路径、作业来源和四个步骤均须匹配。工作流未启用、记录缺失、检查跳过、身份不符或期间没有合入时，均不能计算为全部通过。分支规则还须将必过检查绑定到 GitHub Actions。

直接推送、重定基线、合并队列或历史过期可能无法按拉取请求与第一父提交一一对应。脚本把证据不足的项列为未证实，须核对平台原始记录后再判断。单次末端检查不能代替期间覆盖率，控制台输出也不证明分支规则在历史时点持续生效。
