# 组织与员工目录

组织与员工目录是组织架构和人员资料的唯一维护入口。局域网用户登录 8080 工作门户后，从「日常任务直达」进入「组织与员工目录」。员工账号由 MDM 办理。经核对的目录变更保存即生效，在同一事务写入变更原因、操作人、时间及前后内容。

## 页面与权限

本地前端候选保留原首页和员工详情入口。通过已接入统一登录的工作门户打开下列页面时，3130 直接核对当前账号的目录权限，无须再次输入密码。只有目录读取权的账号打开维护专用链接时，会返回员工列表并提示权限范围。

候选版在员工详情选择「登记调岗」后同步更新为调岗地址，返回人员资料时恢复员工地址。刷新保留操作视图，员工选择和未保存内容不写入地址。取消离开时保留当前输入和原地址。

| 路径 | 用途 |
|---|---|
| `/employees` | 按部门查阅员工。具有维护权的人员可登记调岗，查看或导出个人和全量调岗记录。 |
| `/org-tree` | 在同一棵树上查看部门和归口办公室。搜索匹配项时保留上级路径。找不到上级或存在循环引用的记录单列待核对。保留新增部门和新增办公室两个操作。 |
| `/employees/transfer` | 选择员工直接登记调岗。批量办理调岗与历史调岗补录分别使用原模板和确认方式。 |
| `/imports`、`/audit` | 分别进入批量导入和变更记录。导入前仍需核对差异，变更记录可查逐行内容。 |
| `/tools/rd-hours` | 进入「专项工作」中的研发工时统计。登录核验后转到原页面 `/research-attendance/`。 |

局域网用户从 8080 进入组织与员工目录。当前联网接口上的外部 TCP 3130 直连由 [Windows 防火墙规则](../infomat-portal/PRIVATE-ACCESS.md) 限制。宿主机本地直接打开 3130 时，仍使用 MDM 工号和密码登录，浏览器使用独立会话。账号首次激活或密码重置后，员工先在 MDM 完成改密。两种入口都通过回环访问配对的 MDM，每次读取受保护数据时重新核对会话。目录维护和审计读取还在目录事务内检查当前权限。MDM 停用账号后，原会话的下一次业务请求即被拒绝，重新启用后须重新登录。

### 工作门户接入

2026 年 12 月 16 日上线的 8080 使用[配对登录](../infomat-portal/README.md#本地接入与验证)。在用 3130 未更新，也未启用下述请求头。门户在同一次登录请求内向 3130 申请独立会话，服务端保管目录 Cookie，退出时调用 3130 原退出接口。3130 仍按当前 MDM 账号和授权判定是否允许访问。

另一种本地候选由 `DIRECTORY_PORTAL_SESSION=1` 显式启用，默认关闭。仅支持受控回环转发，前置网关须移除浏览器传入的同名头和 Cookie，只向固定的 3130 上游传入 `X-Infomat-Directory-Session`。该头携带门户后端保管的 MDM 会话凭据，禁止记录或发给浏览器。3130 的同名响应头固定为 `portal`，供网关核对接入版本。网关仍须传递经过校验的来源及 `X-CSRF-Token`。不能将此入口直接暴露到外部网络。

带头的请求单独核对 MDM 会话、改密状态及目录权限。网页不提供登录和退出按钮，统一在门户办理。写入需通过来源校验与绑定该会话的 CSRF 校验。授权不足或会话失效时不回退到直连账号。没有该头的原直连模式保持独立。关闭接入前先停止门户转发，再撤下开关并重启目录候选。

#### 3130 门户模式接口合同

以下约定仅适用于启用开关并收到有效回环请求头的 3130。原直连接口继续遵循[组织与员工目录 OpenAPI](../../architecture/contracts/org-directory.openapi.json)。

| 接口 | 门户模式下的响应与限制 |
|---|---|
| `GET /api/session` | 200 仅返回 `user.name`、`user.canMaintain` 与 `csrfToken`。不创建 3130 浏览器会话。 |
| `GET /api/session` 与 `GET /api/research-attendance/directory` | 会话失效或须改密返回 401。已登录但没有目录访问资格时另返回 403，错误码为 `DIRECTORY_ACCESS_DENIED`。 |
| `POST /api/session/login` 与 `POST /api/session/logout` | 网关拦截，3130 收到带头的请求也返回 403。 |
| 目录业务读取、导出与写入 | 沿用现有职责与权限检查。写请求同时校验回环来源和当前会话的 `X-CSRF-Token`。会话服务不可用时返回 503，不改用浏览器身份。 |

3130 向配对的 3000 请求 `GET /api/org/session`，确认当前人员账号有效，再通过 `GET /api/org/me/password-status` 核对 `is_default_password` 为 `false`。独立系统管理员没有人员标识，不能取得目录权限。与直连共用的判定优先读取 `directoryAccess`，明确的 `none` 覆盖旧资格。只有尚无决定时才沿用下文的过渡名单和角色条件。

从仓库根运行 `node architecture/contracts/verify-directory-session.cjs`，通过临时回环服务、合成账号和内存库检查直连隔离、权限、撤权、改密与写入校验。加 `--edge` 另验 1699×828、100% 缩放的 Microsoft Edge 页面，需可加载 Playwright 或通过 `PLAYWRIGHT_MODULE` 指定入口。该检查不连接正式账号库，不验证正式网络和 MySQL 行锁。另运行 `node apps/organization-directory-service/check-workspace.cjs --mysql --portal`，在临时 MySQL 上用两种合成账号检查门户账号客户端、配对目录的读写资格、退出失效和 MDM 独立会话。

在重构版 3000 中，行政人事部指定账号从「组织与员工目录授权」选定员工，授予目录只读、目录维护或撤销权限。3130 在后续请求核对最新决定，目录写入还在事务内复核，已撤销的账号不能凭原有角色恢复访问。数字工程室主管另行办理 3000 的主数据领取权。详见[共用 MDM 账号的应用](../mdm-platform/README.md#共用-mdm-账号的应用)。

正式环境由行政人事部账号 `100142` 在 3000 办理目录授权。2026-12-09 切换时保留了下列原有资格。行政人事部首次调整某个账号前，3130 继续按原名单和有效角色核验该账号。[正式权限对照](../../artifacts/enterprise-mdm-cutover-20261209/verification.json)

- `100122`、`150849`、`100142` 列入正式维护名单。具有当前有效的 `directory:maintain` 权限时，可维护部门、办公室、人员及成员关系，读取员工联系方式，办理批量导入并查看目录变更记录。
- `100016`、`100186` 列入正式只读名单。持有当前有效的 MDM 工作组组长或治理经办人角色时，可查询组织架构、办公室成员和员工基础信息。联系方式、目录修改、批量导入和变更审计仅向具备维护资格的账号开放。

选择记录或新增对象，填写变更原因后核对前后内容，再保存。并发冲突时保留输入，读取最新目录后重新核对。保存结果不明时，以原请求重新核对结果。变更记录显示保存时的操作人、原因及差异。旧记录缺失这些字段时显示未记录。

「员工」页按所属部门分组，可选择一个部门并结合搜索查看。员工详情可填写人员职务、性别、入职时间、人员类别和 OA 号。人员类别可选「职员」「工人」。在职状态支持「在职」「在职已转正」「在职试用期」「在职实习期」以及原有的离职、停职和停用状态。「在职」保留未细分的在职信息，历史记录不补填转正阶段。各在职阶段沿用 MDM 的在职资格校验。

## 研发工时统计

登录后从导航进入「研发工时统计」。页面通过本服务读取部门、办公室及匹配所需的员工归属，沿用目录读取权限。考勤文件和工时仅在浏览器处理，可按部门或办公室筛选后下载。导入格式、计时规则和匹配依据见[研发工时统计说明](../research-attendance-tool/README.md)。

该入口已于 2026-11-24 在 3130 启用。发布仅切换组织人员容器，原容器 `infomat-organization-directory-3130-before-attendance-20261124` 停止保留，可使用当前数据库恢复原入口。[正式发布复核](../../artifacts/research-attendance-3130-release-20261124/live-verification.json)

## 人员调岗记录

在「员工」详情选择「登记调岗」。目录维护人员可修改调入部门、调岗后职务或两者，填写调岗原因并核对后保存。保存即生效，沿用目录的部门职责和授权校验。

同一员工的「调岗记录」按办理时间从新到旧显示调岗前后的部门和职务、原因及操作人。记录按人员标识关联，保存当时的部门名称和编码。人员资料和调岗记录随同一条变更审计保存。普通维护及批量导入的变动可在「变更记录」查阅。调岗登记和记录查询均使用目录维护权限。

调岗功能已于 2026-11-20 在正式入口启用。上线前完成两个正式库的独立恢复及调岗回退演练。回退使用原组织人员容器 `infomat-organization-directory-3130-before-transfer-20261120` 和当前数据库，可保留调岗资料及审计。[正式发布复核](../../artifacts/organization-directory-transfer-release-20261120/live-verification.json) · [独立恢复回执](../../artifacts/organization-directory-transfer-release-20261120/restore-receipt.json) · [回退演练](../../artifacts/organization-directory-transfer-release-20261120/rollback-rehearsal.json)。

「批量办理调岗」和「历史调岗补录」各有独立入口和 Excel 模板，均接收 Excel 和 UTF-8 CSV。批量办理核对保存后更新当前部门或职务。历史补录保存原生效日期、原调岗内容和本次登记信息。单条、批量及补录的记录可按员工或全量导出 Excel。[调岗导入与导出数据契约](TRANSFER_DATA.md)

调岗导入与导出已于 2026-11-20 发布。回退使用发布前的组织人员容器 `infomat-organization-directory-3130-before-transfer-batch-20261120` 和当前数据库。恢复副本已验证两种导入、导出再导入查重和旧版回读审计。[正式发布复核](../../artifacts/organization-directory-transfer-batch-release-20261120/live-verification.json) · [独立恢复回执](../../artifacts/organization-directory-transfer-batch-release-20261120/restore-receipt.json) · [回退演练](../../artifacts/organization-directory-transfer-batch-release-20261120/rollback-rehearsal.json)

## Excel 和 CSV 批量导入

行政人事从「批量导入」选择员工或部门与办公室，可下载对应 Excel 模板。上传 `.xlsx` 或 UTF-8 `.csv`，单文件最多 5 MB、5,000 个数据行及 64 列。Excel 有多个工作表时选定本次使用的工作表。员工按工号定位，部门和办公室按组织编码定位。填写导入名称和变更原因，核对列对应关系、原文件行号和逐行差异后，确认「保存整批并生效」。按照 MDM 现有目录口径，离职与停用分别处理。

员工模板包含新增字段。入职时间使用 Excel 日期或 `YYYY-MM-DD` 文本，OA 号按文本保留前导零。新字段未映射时保留原值。已映射的新字段为空时，核对会显示该字段清空。批量调整在职状态时，空白状态保留原值。

保存以文件内容、工作表、列对应关系、变更原因和核对时目录为依据。核对后目录、账号或相关授权变化时，整批停止并保留页面输入，重新核对后再提交。保存结果不明时可以用原请求核对结果。同一次请求只生成一个发布版本和一条批次审计，记录原文件名、工作表、行号、操作人、时间、原因及逐行差异。在「变更记录」可查看批次详情。数据、成员关系、发布版本和审计一起提交，提交前失败时一起回滚。

## 数据库与并发验证

在仓库根执行 `npm run test:http`。[目录接口回归](../../architecture/contracts/verify-organization.mjs)使用隔离身份对端和内存库，验证 18 个操作。组织改名、单人调岗和调岗历史补录均检查审计失败后的回滚、重试和幂等。MySQL 并发与配对投影另按下文复验。

正式服务和 MDM 使用同一个 MySQL 8.4 实例内的两个库。部门、员工、办公室和办公室成员表位于 `directory_infomat`，原外键继续引用移动后的物理表。MDM 通过兼容视图读取目录，并按原规则维护部门负责人登记列。目录服务经受限视图追加发布和审计，与切换前历史共用原编号序列。回退时可把目录表移回 MDM 库，期间产生的目录记录、发布和审计随原数据保留。

目录写入与 MDM 账号、授权变更先锁定同一个事务控制行，再读取当前人员和资格。调部时复核部门授权及责任关系。离职时复核有效账号和责任关系。开户、启用账号和新增角色时复核当前在职状态及适用的部门范围。新账号与已存在账号的状态转换沿用原业务条件。候选的事务锁串行处理资格变更。合成压测中，300 行保存竞争下开户和授权均成功，5,000 行保存竞争下两类 MDM 请求均触发操作时限。运行规模、锁等待与大批次回滚证据见[本地压测报告](../../artifacts/organization-directory-batch-load-20261118/README.md)。

正式切换使用控制行核对配对部署编号和 MySQL 实例 UUID。切换前停写 MDM，完成该实例的备份和独立恢复，再建立目录库和兼容视图。切换及恢复凭证见[部署回执](../../artifacts/organization-directory-cutover-20261118-2c28b889-4044-4f05-a17c-8a729aa569b6/cutover-receipt.json)和[备份恢复回执](../../artifacts/organization-directory-cutover-20261118-2c28b889-4044-4f05-a17c-8a729aa569b6/restore-receipt.json)。

正式容器通过 `DIRECTORY_MAINTAINER_EMPLOYEE_NOS` 和 `DIRECTORY_READER_EMPLOYEE_NOS` 指定维护和只读工号，均使用逗号分隔。两份名单中的工号须唯一。只读入口复用 MDM 的 `mdm_lead` 和 `mdm_steward` 角色校验，授权范围限本服务。当前配置及验证见[只读权限部署回执](../../artifacts/organization-directory-readers-20261118/verification.json)。

人员资料扩展已于 2026-11-20 在正式入口启用。发布时备份 MDM 库和目录库，在独立 MySQL 实例恢复并比对表数据、视图和跨库引用。目录 `person` 表新增六个可空列，目录服务账号获得六列的新增和更新权限。原有人员字段、标识和 MDM 兼容视图在切换前后核对一致。[备份回执](../../artifacts/organization-directory-personnel-release-20261120/backup.json)、[恢复回执](../../artifacts/organization-directory-personnel-release-20261120/restore-receipt.json)、[正式发布复核](../../artifacts/organization-directory-personnel-release-20261120/live-verification.json)。

该版本可通过组织人员容器回退。原容器 `infomat-organization-directory-3130-before-personnel-20261120` 保持停止。在需要回退时，停止新组织人员容器，恢复原容器名和原重启策略，使用当前目录数据库启动原容器，复核门户入口及目录读取。数据库保留新增列、变更记录及上线后增量。独立恢复环境已验证新版保存和审计，以及原容器版本重新启动后保留新增资料和审计。[回退演练回执](../../artifacts/organization-directory-personnel-release-20261120/rollback-rehearsal.json)。

## 系统间只读接口

3130 提供 `GET /api/integration/v1/directory`，读取部门、办公室、人员及成员关系。供 3000 使用的 `GET /api/integration/v1/directory/employees` 另需在该系统客户端配置中设置 `employee_changes: true`。首次请求返回四项员工信息及同步位置，后续请求携带位置，按保存顺序返回受影响员工。单条维护及批量导入在同一保存事务内记录发放字段的变化。见[目录接口契约](../mdm-platform/DIRECTORY_API.md#系统间只读接口-v1)。

接口默认关闭。部署人员应在 3130 目录进程设置 `DIRECTORY_INTEGRATION_ENABLED=1` 和 `DIRECTORY_API_CLIENTS_JSON`，每个接入系统使用单独的凭证摘要。明文凭证经受保护的渠道交给接入方。会议室系统同机部署时通过 `http://127.0.0.1:3130` 访问，跨机部署使用受保护的 HTTPS 地址。退出接入时停用该接入方凭证。关闭整个接口时撤下启用开关。

正式 3130 为会议室系统保留原有目录只读凭证。3000 通过单独的员工读取凭证取得四项名录字段和生效变更，凭证有效至北京时间 2027-12-09 16:00。续期时核对对应客户端的到期时间及 3000 挂载的凭据。两个服务须成组回退。[本次切换与恢复方式](../mdm-platform/DOCKER.md#正式环境的-3000-和-3130) · [会议室系统首次接入记录](../../artifacts/directory-meeting-release-20261130/source-deployment.json)

## 本地运行

### 配对候选与回归

该候选只接受本地隔离测试配置。它在同一个 Node 进程中保留两个 HTTP 应用。目录和主数据分别使用自己的会话、数据库账号和仓储方法。主数据账号通过两项只读投影核验员工身份和部门，不取得联系方式或人员专属列。目录账号通过七项只读投影核验资格与待办约束，不能读取密码摘要、更新账号或修改主数据授权。两个账号均不能直接查询对方的实体表。目录事务持锁后再核验 MDM 会话及当前目录权限。旧分库运行方式不自动切换。

隔离配对启动时必须提供与测试客户端配置相符的临时员工变更凭据 `PAIRED_EMPLOYEE_TOKEN`。脚本自动生成该凭据。配对入口仅根据本次实际分配的回环端口构造 3130 员工变更地址，拒绝外部同步地址及正式配置。首轮读取通过后，主数据模块按增量位置定时读取，经授权发放四项员工信息。测试不会启动正式同步任务。

在仓库根执行 `node apps/organization-directory-service/check-workspace.cjs`，检查原路由兼容、权限分流、组织树搜索和异常关联。带 `--mysql` 时使用本机已安装的 3000 隔离测试工具、Docker 和本机 `mysql:8.4` 镜像。脚本创建仅属于本轮的临时内存卷和随机回环端口，只用合成账号、人员与调岗记录。完成后按容器标识和归属标签移除本轮临时实例。带 `--mysql --edge` 时另需可加载的 Playwright、Microsoft Edge 和已安装依赖的 MDM 前端。该检查从独立目录提供本次构建，业务请求仍经过隔离实例。桌面检查使用 1699×828 CSS 像素与 100% 缩放，截图和尺寸核对记录位于 `artifacts/paired-workspace-*/`。

按[配对决策提案](../../architecture/decisions/paired-directory.md)先核对来源清单，再复制到新隔离库。迁移模块为 [paired-layout.cjs](paired-layout.cjs)，入口为 [pairedDirectory.js](../mdm-platform/server/pairedDirectory.js)。仅在候选的物理表、事务锁、[存储交接契约](../mdm-platform/shared/paired-storage.schema.json)、权限和迁移摘要均通过核对后启动。原分库始终保留。候选产生新记录后，回退检查会从候选再次复制到另一套隔离库，重建旧版视图并核对最新数据、撤权、审计和员工发放位置。该工具不接受正式数据库，不能用于线上切换。

### 本地交叉回归覆盖范围

桌面检查默认自动生成临时密码。需要人工输入时，在 `--mysql --edge` 后加 `--fixture-login=<数字工号>`，将占位符替换为 1 至 16 位数字。Windows 本机弹窗为临时维护账号设置 8 至 18 位一次性测试密码。请勿使用正式密码。只读账号仍使用独立随机密码。脚本只验证隔离库中的测试授权，同号不代表继承已有人员身份或权限。关闭弹窗会中止这次验证。

桌面检查在同一会话中核对个人与全量调岗表、当前名录和历史版本。下载文件按单元格与对应接口结果比对。撤权后原会话再次请求调岗记录和导出应返回 401，当前名录下载返回 403，按版本下载返回 404。目录只读权限单独保留。刷新版本页后不再显示领取按钮和历史示例数据。

[接口与存储检查](check-workspace.cjs)只使用隔离数据。[桌面检查](workspace-edge.cjs)复用同一隔离实例。表中的角色均为测试授权组合，不作为真实人员的授权决定。

| 环节 | 受检数据和操作 | 权限、历史及导出断言 |
|---|---|---|
| 3000 工作台 | 打开工作台和旧权限地址，核对本人权限、职责矩阵、版本入口与存货入口 | 旧地址进入同一视图。未获存货权限的账号不显示相应入口，直接打开存货地址也不能办理。 |
| 3130 组织与员工 | 部门和办公室树、上级路径、断链和循环引用，检查未保存内容保护 | 只读账号可以查目录，不能取得联系方式或调用写入、审计、模板、调岗记录及导出接口。撤销维护权后原会话不能继续访问。 |
| 3130 调岗记录 | 对同一工号执行单条、批量和历史补录。使用两种 Excel 模板依次解析、核对和确认 | 过期快照、改变确认依据和重复记录受到拦截。重复提交同一请求不增加记录。历史补录不改当前岗位。另一工号单独补录一条历史。核对四条审计，个人 Excel 仅三条，全量 Excel 四条，并核对登记方式、原因和原生效日期。 |
| 3000 员工发放 | 首次同步、增量同步、重复读取、按版本领取与撤销领取权 | 只发工号、姓名、所属部门和在职状态。逐格比较当前名录及两次生效变更的 Excel 和 JSON。历史补录不新增生效变更。撤销领取权后不能下载，独立目录读取权仍有效。 |
| 3130 研发工时 | 检查专项入口、登录跳转与目录接口 | 核对接口返回的人员字段。未核验工时算法、真实工时及业务结果。 |
| 配对与回退 | 验证来源摘要、权限分离、复制结果、旧分库重建和回环增量读取位置 | 对双方九项接口逐项验证同列的实体表直读被拒绝。分别验证身份与目录的投影共享锁会阻止竞争写锁。核对回退后的岗位、历史、撤权与读取位置，来源摘要保持不变。 |

本组检查覆盖工作台、目录与员工发放的变更范围，不包含正式凭据、全量生产数据、人工操作体验或业务验收。原系统的其他业务模块按各自检查入口验证。

### 原分库运行方式

配对 MDM 进程需设置 `DIRECTORY_SPLIT_ISOLATED=1`、回环地址和专用 MySQL 目标。组织人员进程复用仓库中 MDM 的已安装 Node.js 依赖，运行 `node apps/organization-directory-service/server.cjs`。数据库使用 `MYSQL_HOST`、`MYSQL_PORT`、`MYSQL_DATABASE` 指明隔离配对实例，并用 `DIRECTORY_MYSQL_USER`、`DIRECTORY_MYSQL_PASSWORD` 提供独立运行凭据。`DIRECTORY_MDM_ORIGIN` 必须是对应的本地 MDM 地址。`DIRECTORY_PORT` 默认为 `0`，由系统分配临时回环端口。状态接口验证配对及目录库可达性。

在仓库根执行 `node .local-tests/organization-directory-service-isolated.cjs` 或 `node .local-tests/organization-directory-batch-isolated.cjs`，可用临时 MySQL 容器、合成账号及随机回环端口分别复验单条、批量维护与并发校验。执行 `node .local-tests/organization-directory-browser-isolated.cjs` 或 `node .local-tests/organization-directory-batch-browser.cjs`，可在 Edge 100% 缩放、1699×828 CSS 像素下复验相应页面。

本地候选使用 `prepareLocalDirectoryLayout` 建立显式隔离库。正式服务使用 `DIRECTORY_ACCESS_MODE=http-lan-all-ipv4` 接受私有 IPv4 和本机回环入口，写入请求须与实际访问的主机和端口同源。单地址模式 `http-lan` 和 HTTPS 模式继续使用 `DIRECTORY_PUBLIC_ORIGIN` 精确校验来源。端口发布和成组回退见 [MDM Docker 部署说明](../mdm-platform/DOCKER.md)。

在仓库根执行 `node .local-tests/organization-directory-personnel-isolated.cjs`，可用合成数据验证 Edge 端的部门查询、资料保存与审计，以及 Excel/CSV 导入、旧模板兼容和 MDM 在职资格。

在仓库根执行 `node .local-tests/organization-directory-transfer-isolated.cjs`，可验证调岗登记、历史查询、权限、审计失败回滚及重试。

在仓库根执行 `node .local-tests/organization-directory-transfer-batch-isolated.cjs`，可验证两个调岗导入入口和模板、历史补录、批次回滚、分页及导出再导入。
