<!-- architecture: {"id":"portal-change-control","domains":["portal","metadata"],"modules":["apps/infomat-portal","apps/data-platform"],"events":["view","entry","integration","model","dependency"],"dependencies":["mysql2@3.22.5"]} -->

# 8080 可选数据更正模块的办理、控制库和下发边界

状态为 `Proposed`。提议人、控制库维护责任人、数据面责任人和独立评审人待确认。范围限于 8080 中的 [更正模块](../../apps/infomat-portal/changes/README.md)、对应页面、接入接口和[隔离模拟数据面](../../apps/data-platform/corrections/README.md)。[本轮范围](../../apps/infomat-portal/changes/SCOPE.md)限模拟演练与样表，不选择真实单据。未批准建立正式控制库、启用办理或写入业务数据。

## 方案与待决事项

更正申请需要记录原值依据、工单版本、审批意见、执行窗口和回执。单个查阅视图无法承载这些状态。候选方案沿用 8080 同源路径 `/changes/` 和 `/api/changes/`，独立管理更正模块的权限、工单和审计。当前实现没有为此增加门户监听端口。另设独立应用可隔离数据库故障和调度资源，同时需要新的身份接入、发布及值守安排。当前仅有模拟范围，不为这一备选方案申请新服务。

[领域登记](../domains.json)现将门户职责限定于导航、网关和受控展示。更正办理及后台调度增加了持久状态和写入风险。独立评审须先确认是否允许门户承载这些职责、由谁维护控制库和处理异常，以及如何隔离对普通入口的影响。如需独立进程或端口，另办领域登记与签署申请。本记录不授权门户接管 3000 的主数据建档和更正、3130 的员工资料维护或其他既有业务写入。

## 责任和技术契约

- [浏览器接口](../contracts/portal-changes.openapi.json)由 [同源处理器](../../apps/infomat-portal/changes/api.mjs)接收。受信身份、表范围、人员分离和可办动作由服务端核验。申请人提交，数字工程室审核，总经理终审。当前[流程实现](../../apps/infomat-portal/changes/policy.mjs)按 `APPLICANT_DIGITAL_GM_V1` 识别在审单。缺少对应版本的历史在审单保留查阅，禁止补造审批。
- [控制库结构](../../apps/infomat-portal/changes/schema.sql)定义独立 MySQL 8.4 库 `change_control`。工单和待执行时间写入 `tickets`，审计事件和凭证分别追加到 `audit_events`、`evidence_objects`。运行账号没有建库、迁移、删除或改写历史审计的职责。驱动版本由[门户依赖锁](../../apps/infomat-portal/package-lock.json)固定为 `mysql2@3.22.5`。普通门户保持更正模块默认关闭，关闭时不连接控制库。
- 页面不持有业务库连接。控制面只消费[中台服务契约](../../apps/infomat-portal/changes/daas.openapi.json)规定的目录、记录、快照、命令和按键查回执接口。后台按执行窗口和原幂等键发送单条记录、单个字段的指令。数据面核对行版本和原值。冲突时终止覆盖，结果不明时先按原键核查。收到执行成功回执后仍须办理业务验证。
- 为演练提交后回执丢失、重复下发和重启恢复，[模拟存储](../../apps/data-platform/corrections/store.mjs)在独立的 SQLite 事务中更新合成记录 `correction_records` 和幂等回执 `correction_receipts`。控制面不能直接读写这两张表。[模拟接口](../../apps/data-platform/corrections/server.mjs)由隔离测试启动和关闭，签名回调限本机回环地址。该范围不包括中台工作台的独立监听、固定端口或正式数据源。
- [凭证过滤](../../apps/infomat-portal/changes/evidence.mjs)结合材料用途、岗位和工单范围控制下载，敏感内容按提交时和当前目录中较严的限制展示。独立评审应核对各岗位查阅范围、审计留存、凭证安全、密钥保管与备份恢复责任。

## 模式、核验与回退

按[接入与回退说明](../../apps/infomat-portal/changes/ROLLOUT.md)分别核对关闭、只读预览、停发对账和正常办理。关闭时接口应提示未启用。`preview` 暂停办理、下载和回调。`drain` 保留签名回调与执行中工单核对，不下发或重发，排队单据保留。`active` 仍须逐单核验身份、权限、工单版本和执行窗口。身份、来源或权限不足时不得切换到正常办理。

在隔离环境按[验证说明](../../apps/infomat-portal/changes/README.md)核对重复提交、材料缺失、越权下载、审批期间目录变化、回执丢失及重启对账。在 `artifacts/change-simulation-*/`、`artifacts/change-departments-*/` 核对本次演练证据，另查接口契约中的必填字段、错误状态和各模式返回值。部分测试仅本机保留，须列明无法复验的项目。本机合成联测见[验收清单](../portal-rollout.md)，不构成发布、身份赋权或业务验收。

需要退出时先停发，逐单核对已排队、执行中、死信和冲突记录。落实回调及补偿承接后，方可按获准方案关闭模块或恢复匹配的门户镜像和配置。保留控制库、凭证、密钥及中台回执，恢复前核对原单可读、状态一致、无重复下发。门户回退不能撤销已经生效的数据面事务。涉及真实数据的纠正措施需另行授权。
