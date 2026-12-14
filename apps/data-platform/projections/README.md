# 内部预计算读模型

本目录用[统一事件约定](CDM.md)在本机演练订单状态、计划实际对比、齐套性、生产执行和质量追溯。入口为 [index.mjs](index.mjs)，使用 Node.js 24 内置模块。**仅接收受控合成输入。** 没有对外 API、后台常驻任务、正式供数或权限开通。源系统物料主数据必须先对齐到标准 `code`。

## 从仓库根目录复核

```powershell
node --test apps/data-platform/test/projections.test.mjs apps/data-platform/test/projections-workshop.test.mjs
node --input-type=module -e "import {exercise} from './apps/data-platform/projections/index.mjs'; console.log(exercise())"
node --input-type=module -e "import {exerciseWorkshop} from './apps/data-platform/projections/index.mjs'; console.log(exerciseWorkshop())"
node apps/data-platform/projections/benchmark.mjs
```

`exercise()` 用逆序到达及重复事件演练，预期 `replayed` 为真、`ready` 为 `ready`、`qualityNodes` 为 4。测试的文件日志仅写在 `artifacts/data-platform/inventory-20261212/projections/` 下的新批次中。基准默认只用内存，向标准输出报告结果。

[车间演练](workshop.mjs)通过 `exerciseWorkshop()` 将 424 条合成事件逆序入队，同时重送两条，按每批最多 31 条处理。预期设备和工装共 400 条状态，成品、工序、物料批、供应商四种入口均可定位样例中的四个节点，初检和更正各一条。单批有序重放的结果与分批处理相符时，`replayed` 为真。

以下代码适用于从仓库根目录运行的 ES 模块。应用按自身节拍调用 `drain()`，每次处理数量受 `batchSize` 限制。若仍有等待中的事件且本次 `applied` 为零，先补齐 `watermark().next` 所指的事件，避免空转。

```js
import { createProjections, sampleEvents } from './apps/data-platform/projections/index.mjs';

const model = createProjections({ capacity: 256, batchSize: 8 });
model.enqueue(sampleEvents().toReversed());
while (model.watermark().pending > 0) {
  if (!model.drain().applied) break;
}
const point = model.watermark();
const order = model.order('O0', { seq: point.seq });
const parts = model.readiness(['O0', 'O1'], { minSeq: point.seq });
const quality = model.trace('Q3', { direction: 'upstream' });
```

## 第二阶段　订单状态与时点快照

[订单模型](orders.mjs)为每笔订单维护按序号和时点排列的快照。`material(code)` 读取最新名称。`order(orderId, {at,seq})` 返回同时不晚于已给定时点和序号的最后一版，不传条件时返回当前版。订单尚未建立时返回 `null`。计划变更不会改写原快照。`variance` 是实际合格量减计划量，`remaining` 为未完成量，最低为零。

[配置](cdm.mjs)的默认起点是 `planned`，可转 `released` 或 `cancelled`。`released` 可转 `running`、`closed` 或 `cancelled`，`running` 可转 `closed` 或 `cancelled`。只有 `released` 和 `running` 接收执行上报。终态禁止修改计划。计划、完成工序与状态都是演练口径。可用 `policy` 提供 `version`、`initial`、`transitions`、`reporting`、`inactive`、`completionStep` 和 `includeTransit`；改变配置时另建日志并独立重放，不能沿用原配置摘要。

### 独立的七节点演练

使用 `replay(workshopEvents(), {policy: workshopPolicy()})` 可加载完整车间样例。起点为计划，演练顺序为下达、领料、执行、挂起、恢复、完工、关闭。以下映射只适用于 `workshop-demo-v1` 演练，旧的 `demo-v1` 日志仍用原配置读取。

| 业务节点 | 来源与原始状态 | 统一状态 |
| --- | --- | --- |
| 下达 | `demo-erp` 的 `10` | `released` |
| 领料 | `demo-store` 的 `issued` | `issued` |
| 执行 | `demo-shop` 的 `30` | `running` |
| 挂起 | `demo-shop` 的 `PAUSE` | `suspended` |
| 恢复 | `demo-shop` 的 `RESUME` | `resumed` |
| 完工 | `demo-erp` 的 `30` | `completed` |
| 关闭 | `demo-erp` 的 `40` | `closed` |

两个来源中的 `30` 含义不同，不能脱离来源直接解释。未配置的组合与重复配置分别被拒绝。快照同时保留统一状态和 `sourceState`。演练允许执行时直接完工，也允许恢复后再次挂起，仅在执行或恢复状态接收工序流转和上报。这里没有核实真实来源状态字典。

## 第三阶段　齐套批量查询与失效

[齐套模型](readiness.mjs)在提交批次前处理新订单、计划、状态、完成量和单层用料变化。新旧用料都会触发重算。库存、预留及在途变更只重算受影响的物料和竞争该物料的订单。每个受影响物料在同一批次只分配一次，查询不重做分配。

- `readiness(ids, options)` 按输入顺序返回数组，未登记的订单对应 `null`。按剩余量乘单件用量计算需求，先扣除全部专属预留，再按交期、订单标识依次使用自由现存量和交期内可用在途量。在途以最近一次上游未结清单为准。只有收到新快照后才变更余额，不会自动把预计到货计为库存。
- `items` 分列 `required`、`reserved`、`stock`、`inbound` 和 `short`，同时保留来源序号。`ready` 表示演练分配后无缺口，`short` 表示仍有缺口。`inactive` 表示已关闭或取消，`fulfilled` 表示没有剩余需求。
- 必要快照缺失、作废或预留超过现存量时返回 `unknown`。只有空数组才明确表示无预留或无在途。`includeTransit: false` 会排除在途，也不要求在途快照。上游缺少资料时不能擅自补零。
- `minSeq` 约束提交位置。`now` 与 `maxAgeMs` 核对整个事件流的年龄，`now` 与 `maxSupplyAgeMs` 逐项核对库存、预留以及启用的在途三类证据中最旧的时点。到达上限即拒绝读取，分别报 `STALE`、`STALE_SUPPLY`。这两项检查均由调用方显式配置。未指定时读取最后已提交状态，不会因为其他新消息而自动补齐缺少的库存证据。

## 第四阶段　上报、队列与恢复

- `enqueue(events)` 整批接收或整批拒绝。默认容量为 1,024 条，为缺失的下一个序号预留一个槽位。`BACKPRESSURE` 表示调用者应保留原消息，先消费已有连续事件再重试。队列不自动丢弃或跳过消息。
- `drain()` 默认每次最多取 128 条连续事件。演算、校验和同步写日志全部成功才推进 `watermark`。缺口后的消息保留在队列中。同序号、同标识且内容相同的重送只计重复；异值或标识复用报 `CONFLICT`。任一状态迁移、时点、计算或图约束失败都不会发布该批部分结果。
- `executions(orderId, {from,to})` 返回工序记录，窗口含起点、不含终点。默认 `FINAL` 工序累计订单合格量和报废量。未提交的消息不计入可见结果。入队成功不能作为上游删除消息的依据。
- `discardPending()` 仅用于已保存原消息的隔离恢复，清空未提交的本机队列后从首个缺口重送。`replay(events,{policy})` 在独立内存中按序回放整批，允许逆序和完全相同的重送，缺口报 `GAP`。重放要求同一来源序号体系和相同配置。

工序、设备与工装共用上述有序队列。首次流转从空工序进入加工工序，此后起点必须与订单的当前工序相同。进入流转管理后，上报工序也必须匹配。车间演练依次进入 `CUT`、转至 `FINAL` 再退出。未提供流转事件的原演练保留原上报方式。

- `operationHistory(orderId, {from,to})` 返回该时间窗口内的工序流转。
- `resource(kind, resourceId, {at,seq})` 返回截至指定位置的设备或工装状态。省略位置则返回最近一次明确上报。同一资源的历史由 `resourceHistory(kind, resourceId, {from,to})` 读取。资源状态不会因为订单流转或关闭被自动推断，应由来源继续明确上报。

## 第五阶段　质量追溯与追加记录

[质量图](quality.mjs)显式登记节点和有向边，维护上下游索引与可达范围。拒绝节点覆盖、重复边、自环、缺少端点和成环关系。`trace(nodeId, {direction,from,to})` 的方向为 `upstream`、`downstream` 或 `both`。双向查询分别找祖先和后代，不经共同父节点横向推断兄弟关系。窗口按边发生时点筛选，保留窗口内由起点可连通的路径和端点。没有登记的起点返回 `null`。

有明细的节点可用 `traceBy(query, options)` 回查。返回值是数组，相同标识命中多个节点时逐个保留，不自动挑选。以下各查一次车间样例，返回项中的 `inspections` 逐项保留检验原值、更正关系、记录者和设备。时间窗口也会筛选检验记录。字段约束见[质量明细](CDM.md#质量明细及来源约束)。

```js
import { replay, workshopEvents, workshopPolicy } from './apps/data-platform/projections/index.mjs';

const model = replay(workshopEvents(), { policy: workshopPolicy() });
model.traceBy({ kind: 'finished', serial: 'SN-DEMO' }, { direction: 'upstream' });
model.traceBy({ kind: 'operation', orderId: 'SAMPLE-ORDER', operation: 'CUT' });
model.traceBy({ kind: 'material-lot', batch: 'LOT-DEMO' });
model.traceBy({ kind: 'supplier', supplierId: 'SUP-DEMO' }, { direction: 'downstream' });
```

[日志](journal.mjs)每条记录绑定事件、上条摘要和配置摘要。`journal()` 返回副本。`verifyJournal(records, expectedHead)` 校验 SHA-256 摘要链、连续序号、时点、标识和可选的可信尾摘要。**必须由调用方另行保管可信尾摘要，才能可靠发现截尾或整链替换。** 本地文件没有防删除权限、签名或不可改写介质保障。

- 默认日志只在内存中保存。`fileJournal(path)` 使用指定本机合成批次路径，目录必须已存在，按单写入者工作。每批使用一个完整 JSON 行，同步追加并请求落盘。写入前复核已有链，文件末行不完整或当前尾摘要与写入者不符时停止。
- 可向 `createProjections({log,expectedHead})` 注入受信任的同步日志。`log.read()` 返回按序排列的记录数组，`log.append(records, previousHead)` 必须按给定尾摘要原子追加，失败时抛错。不要传入异步实现。启动时先校验再重建。若写入后的确认结果不明，先核实实际日志及可信位置，不能盲目重复追加。
- 日志只保留提交成功的事件。队列没有独立持久化，上游须按最后确认位置重送。文件适配器每批回读全链，仅供小规模单机演练。当前模型保留全部快照，隔离演算会复制当前状态，图的可达集合在密集关系下可能按节点数平方增长。正式容量、并发写入、归档和容灾未验证。

## 时效基准的适用范围

[基准程序](benchmark.mjs)使用 1,000 张订单、8 种组件、128 个质量图节点及 800 条集中上报。共 3,089 条事件，分两次逆序入队，每次消费最多 128 条。物料登记、订单登记和执行上报分别从本组开始入队计时，包含队列等待、处理批次及结果回读，取最大值。严格要求物料、订单小于 60,000 毫秒，执行上报小于 10,000 毫秒。每次实际回读都检查对应名称、计划量或完成量。

批量齐套、质量追溯和时点快照各测 300 次，按升序第 285 条取 P95，严格要求小于 500 毫秒。齐套每次查 50 张订单，双向追溯每次覆盖 128 个节点。等于上限判为未通过。`benchmark({log})` 可用一份空的本机合成日志复核含写入的耗时。计时采用单机进程单调时钟，不用合成事件时点换算时延。结果不覆盖真实源系统变更捕获、网络、鉴权、页面、机器并发压力和正式业务验收。
