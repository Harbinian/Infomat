# 组织与员工目录

组织与员工目录是组织架构和人员资料的唯一维护入口。可从 Infomat 工作门户的「业务流程与数据治理」进入，也可使用 `http://<宿主机局域网 IPv4>:3130/`。门户链接沿用当前网卡地址。员工账号由 MDM 办理。经核对的目录变更保存即生效，在同一事务写入变更原因、操作人、时间及前后内容。

## 页面与权限

使用六位 MDM 工号和密码登录。账号首次激活或密码重置后，员工先在 MDM 完成改密。3130 通过回环访问配对的 MDM 验证账号，浏览器使用独立会话。每次读取受保护数据时，3130 重新核对 MDM 会话。目录维护和审计读取还在目录事务内检查当前权限。MDM 停用账号后，原会话的下一次业务请求即被拒绝，重新启用后须重新登录。

在重构版 3000 中，行政人事部指定账号从「组织与员工目录授权」选定员工，授予目录只读、目录维护或撤销权限。3130 在后续请求核对最新决定，目录写入还在事务内复核，已撤销的账号不能凭原有角色恢复访问。数字工程室主管另行办理 3000 的主数据领取权。详见[共用 MDM 账号的应用](../mdm-platform/README.md#共用-mdm-账号的应用)。

2026-12-09 切换时保留了下列原有资格。行政人事部首次调整某个账号前，3130 继续按原名单和有效角色核验该账号。

- 列入本机维护名单的人员具有当前有效的 `directory:maintain` 权限时，可维护部门、办公室、人员及成员关系，读取员工联系方式，办理批量导入并查看目录变更记录。
- 列入本机只读名单的人员持有当前有效的 MDM 工作组组长或治理经办人角色时，可查询组织架构、办公室成员和员工基础信息。联系方式、目录修改、批量导入和变更审计仅向具备维护资格的账号开放。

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

配对 MDM 进程需设置 `DIRECTORY_SPLIT_ISOLATED=1`、回环地址和专用 MySQL 目标。组织人员进程复用仓库中 MDM 的已安装 Node.js 依赖，运行 `node apps/organization-directory-service/server.cjs`。数据库使用 `MYSQL_HOST`、`MYSQL_PORT`、`MYSQL_DATABASE` 指明隔离配对实例，并用 `DIRECTORY_MYSQL_USER`、`DIRECTORY_MYSQL_PASSWORD` 提供独立运行凭据。`DIRECTORY_MDM_ORIGIN` 必须是对应的本地 MDM 地址。`DIRECTORY_PORT` 默认为 `0`，由系统分配临时回环端口。状态接口验证配对及目录库可达性。

在仓库根执行 `node .local-tests/organization-directory-service-isolated.cjs` 或 `node .local-tests/organization-directory-batch-isolated.cjs`，可用临时 MySQL 容器、合成账号及随机回环端口分别复验单条、批量维护与并发校验。执行 `node .local-tests/organization-directory-browser-isolated.cjs` 或 `node .local-tests/organization-directory-batch-browser.cjs`，可在 Edge 100% 缩放、1699×828 CSS 像素下复验相应页面。

本地候选使用 `prepareLocalDirectoryLayout` 建立显式隔离库。正式服务使用 `DIRECTORY_ACCESS_MODE=http-lan-all-ipv4` 接受私有 IPv4 和本机回环入口，写入请求须与实际访问的主机和端口同源。单地址模式 `http-lan` 和 HTTPS 模式继续使用 `DIRECTORY_PUBLIC_ORIGIN` 精确校验来源。端口发布和成组回退见 [MDM Docker 部署说明](../mdm-platform/DOCKER.md)。

在仓库根执行 `node .local-tests/organization-directory-personnel-isolated.cjs`，可用合成数据验证 Edge 端的部门查询、资料保存与审计，以及 Excel/CSV 导入、旧模板兼容和 MDM 在职资格。

在仓库根执行 `node .local-tests/organization-directory-transfer-isolated.cjs`，可验证调岗登记、历史查询、权限、审计失败回滚及重试。

在仓库根执行 `node .local-tests/organization-directory-transfer-batch-isolated.cjs`，可验证两个调岗导入入口和模板、历史补录、批次回滚、分页及导出再导入。
