# 内部预计算模型的事件约定

本目录接收**已统一编码、已排序的本机合成事件**。供数适配、源系统鉴权、源顺序合并、代码转换和审批在模型之外。这里没有源库连接、网络监听或对外查询接口。标准物料编码始终为 `code`，保留前导零。不同主体和原始编码须在接入本层前按有效主数据版本完成映射；不能靠名称代替。没有登记的编码不参与计算。

## 数据边界

同一条受控事件流使用 `{id, seq, at, type, data}`。`id` 是不可复用的事件标识，`seq` 从 1 起连续递增，`at` 为 `YYYY-MM-DDTHH:mm:ss.sssZ` 格式的有效 UTC 时点，依来源顺序非递减。到达顺序可以不同。模型不按到达时间猜测先后。本批数量为非负安全整数，使用上游已对齐的基础单位。编码、订单、工序、节点和关系标识使用非空标识符。事件使用严格列清单。

| 事件 | data 属性 | 演练处理方式 |
| --- | --- | --- |
| `material` | `code, label` | 与[存货适配](../inventory/source.mjs)的编码和名称边界一致，编码最长 128，名称最长 255，按 JavaScript 字符串长度核对。保留前导零、内部空格和特殊字符，不截断。空值、首尾空白和 U+0000 至 U+001F 控制字符拒绝。 |
| `order`、`plan` | 前者 `orderId, code, quantity, dueAt`，后者 `orderId, quantity, dueAt` | 登记订单、修订计划，计划数量为正。`dueAt` 使用同一 UTC 格式。 |
| `transition` | `orderId, state` | 按演练配置执行有限状态机的合法迁移。 |
| `source-state` | `orderId, source, status` | 使用该版配置中的来源和原始状态组合定位统一状态，再检查迁移。 |
| `operation-transfer` | `orderId, from, to` | 从当前工序移至新工序。首次进入的起点为空，退出时终点为空，空值用 JSON 的 `null`。 |
| `resource-state` | `kind, resourceId, status, orderId, operation` | `equipment` 表示设备，`tooling` 表示工装。同一标识在两类资源中独立。订单和工序须同时给出并与该时点订单匹配，未绑定时两者均为 `null`。 |
| `report` | `orderId, operation, good, scrap` | 分工序记录合格量与报废量，只有指定完成工序的合格量计入订单实际量。 |
| `bom` | `code, lines` | 以整份单层用料清单替换上版。行含 `code, units`，用量为正。 |
| `inventory` | `code, quantity` | 替换一个物料的现存量。 |
| `transit` | `code, inbound` | 整批替换在途明细，行含 `quantity, eta`。空数组明确表示没有在途。 |
| `reservation` | `code, allocations` | 整批替换预留，行含 `orderId, quantity`。空数组明确表示没有预留。 |
| `invalidate` | `code, kind` | 使 `bom`、`inventory`、`transit` 或 `reservation` 某一类快照作废。补齐前相关结果保持待核实。 |
| `quality-node` | `nodeId, code, kind`，可附 `details` | 登记可追溯节点。明细随节点保存，原简版节点仍可按节点标识检索。 |
| `quality-link` | `from, to, kind` | 追加有向关系。端点须存在，禁止自环、重复关系与成环。 |
| `quality-inspection` | `inspectionId, nodeId, characteristic, value, unit, personId, equipmentId, outcome, corrects, reason` | 追加检验原值或独立更正。 |

## 质量明细及来源约束

| 节点类别 | `details` 内容 | `traceBy` 的查询键 |
| --- | --- | --- |
| `supplier` | `supplierId` | 供应商标识 |
| `material-lot` | `batch` | 物料批号 |
| `operation` | `orderId, operation, personId, equipmentId, toolingId, parameters` | 订单标识及工序 |
| `finished` | `batch, serial` | 成品序列号 |

工序参数是非空数组，每项包含 `name, value, unit`，名称不可重复，保留数值零。登记工序明细前应已有对应流转历史和设备、工装与该订单工序的绑定记录。检验人和操作人标识由合成事件明确提供，模型没有接入员工目录。检验设备须已登记状态。这些校验不证明人员资格或设备资质。

合成检验结论可为 `pass`、`fail` 或 `unconfirmed`，不按数值自动定性。初次登记将 `corrects` 与 `reason` 设为 `null`。更正须另用新的检验标识，指向同节点、同检验项、同单位的尚未被更正记录并填写原因。原始值及每次更正都能回查。禁止重复标识、悬空引用和在已更正记录上分叉。

## 计算和交付约束

订单状态、完成工序、是否计入在途均为可替换演练配置。齐套按未完成数量与单层用料计算需求，先保留专属预留，再按交期和订单号分配可用量。对其他订单的预留不会挪用。预计到货晚于交期时不计入。预测不代表领用、到货或实际库存锁定。多层展开、跨仓替代、单位换算、真实排产优先级和真实状态转换均未获业务确认。

每个提交批次先在隔离状态中演算，全部通过且日志提交成功后才更新读取位置。未提交的消息可以重送。接入者负责保留可信头摘要、源序号和上游待确认消息。质量记录只允许追加，校验覆盖全部已提交事件。业务更正不能通过覆盖旧事件实现。

复核依据为有序重放、同批失败不前进、重复和乱序收敛、动态齐套失效、双向追溯与日志摘要。同步和查询耗时用本机单进程合成样例测量，不能替代实际环境时效验收。
