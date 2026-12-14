# 独立服务与监听端口申请

先在 [领域登记](../domains.json) 和同次变更的 [ADR](../decisions/TEMPLATE.md) 中明确受影响的应用、责任边界、替代方案及恢复路径。新增服务使用 service 事件，新增端口使用 port 事件。新增模块登记还需 infrastructure 事件。新增门户入口另登记 entry 事件。

从 [申请模板](TEMPLATE.json) 复制为本目录下与 id 同名的小写 JSON 文件。module、domain、ports 和 decision 分别对应模块根、领域、端口及 ADR 文件名。提议人填写 proposer，责任主体填写 owner，独立评审人填写 reviewer。说明 justification、boundary、alternatives 和 rollback，列出核验过的替代办法、外部契约和可核对的退回条件。

reason 选择 independent-domain、independent-owner、independent-scale、heterogeneous-stack 或 isolated-failure。评审人应检查独立业务边界、责任主体或强技术约束的实际证据，并确认不能由现有视图或模块合理承接。需要多个新端口时逐项列明。

先用 `node scripts/architecture-guard.mjs --preview-stdin` 预演候选文件，或用 `--staged` 核对已有索引。缺少审批时检查会失败。登记和 ADR 均匹配后，错误信息中的 `Review targetSha256` 给出决策编号、模块根和待审摘要。提议人将对应的 64 位十六进制摘要填入 `targetSha256`。独立评审人须针对同一基线、同一组文件重新生成摘要，并查看相关变更和 ADR 后再签名。

摘要绑定模块登记、对应门户入口、决策正文和门禁覆盖的该模块变更文件。文件按 Git 相对路径排序，文本换行统一为 LF，记录变更前后 SHA-256，缺失的一侧记为 null。申请文件本身不参与目标摘要。更换目标代码、模块登记、对应入口或 ADR 后必须重新核验和签名。复用原审批文件改空格、补填状态或只修改审批范围均无法通过。未纳入扫描的外部部署、动态参数和运行时数据仍须单独核验。

审批完成后，独立评审人在受控签名环境将 status 改为 approved，以本人的 Ed25519 私钥对下述字节签名。去掉顶层 signature，按 JavaScript 默认排序对各层对象键递归升序排列，保留数组顺序，使用不缩进的 JSON.stringify 编码为 UTF-8。signature 填标准 Base64 签名。私钥不进入仓库、流水线日志或浏览器。修改申请后须重新签名。

受保护 CI 通过 ARCHITECTURE_APPROVERS_JSON 提供评审人标识到 Ed25519 PEM 公钥的 JSON 映射。使用组织统一的身份标识，与提议人、责任人、提交作者和流水线执行人核对。无可信公钥、签名不符、身份重合、申请对象与增量不一致时，门禁拒绝相应变更。保护分支、身份别名归并和签名密钥生命周期由实际管理平台控制，仓库不提供默认审批身份。

在同一次变更中提交申请、审批、决策及相应代码。评审记录只授权该项架构变更，实际部署、切换和数据写入仍需相应授权。
