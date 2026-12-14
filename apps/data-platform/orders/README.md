# 生产订单隔离供数与历史还原

本机隔离服务通过账套、订单标识和明细标识查一条订单行。可指定历史时点，或从已确认的位置继续领取变化。只读取本地模型。输入使用合成事件和获准用于演练的存货映射，未连接正式业务系统。

## 从仓库根复验

使用 Node.js 24 和安装了 jsonschema、referencing 的 Python 3，运行 `node apps/data-platform/orders/verify.mjs`。输出位于新的 `artifacts/data-platform/qualification/orders-*/` 目录。按契约核对响应、审计、对账、故障演练及本地测试覆盖率。只分发源码时可加 `--contracts` 运行独立联测和报文校验，此时无本地测试覆盖结果。

| 想查的内容 | 调用 | 返回约定 |
|---|---|---|
| 当前明细 | `client.line({ledger,orderId,lineId})` | 当前读版本的最后一条有效快照 |
| 历史明细 | `client.history({ledger,orderId,lineId,at})` | 事件时点不晚于给定 UTC 毫秒的最后一版，同毫秒取位置最大者 |
| 增量变化 | `client.changes({ledger,after,limit})` | 本账套大于给定位置的变化，空页保持原位置，后续从 `next` 继续 |
| 处理多页 | `client.sync({ledger,after,receive})` | 按事件标识幂等处理并在回执确认后前进，失败保留 `error.after`。遇快照停领，展示时标出 `asOf` |

[隔离评审](contracts/REVIEW.md)列明三条路径、权限、精度与异常语义。见[OpenAPI](contracts/openapi-v1.json)、[JSON Schema](contracts/orders-v1.schema.json)和[模型说明](BOOK.md)。下例从仓库根使用 PowerShell 执行，仅写本机临时目录。

```powershell
@'
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createOrderPilot} from './apps/data-platform/orders/pilot.mjs';
import {scenario,sampleMaterials,identity} from './apps/data-platform/orders/sample.mjs';
const events=scenario();
const pilot=await createOrderPilot({
  root:mkdtempSync(join(tmpdir(),'order-demo-')),materials:sampleMaterials(),
  pull:after=>after===0?{seq:1,events}:null,
  summary:()=>({position:11,rows:1,unmatched:0,groups:[
    {ledger:'333',unit:'件',rows:1,planned:'11.125000',actual:'11.125000'}]})
});
try {
  await pilot.capture();
  const {client}=pilot.connect({app:'example',ledgers:['333']});
  const prior=await client.history({...identity,at:events[4].at});
  const latest=await client.line(identity);
  console.log(prior.item.variance,latest.item.variance,(await pilot.check()).status);
} finally { await pilot.close(); }
'@ | node --input-type=module
```

预期为 `-6.124999 0.000000 passed`。合成假设为末道合格量计入实际，差异按实际减计划。真实业务需确认计量单位、换算、报工、合格入库、冲销、计划版本及时间口径。

## 采集、追溯与恢复

1. [宿主](pilot.mjs)只绑定本机回环随机端口。`root` 使用独立受限单写目录。获授权的合成映射由 `resolveMaterials` 核验存货发放版本、单位和按账套授权的 ERP 映射。映射版本改变时拒绝沿用旧日志。
2. `pull(after)` 按连续封包序号返回 `{seq,events}`，确认来源在线且无变化时返回 null。故障应抛错。`capture()` 手工拉取，`start()` 开启本进程内采集和对账，默认分别为 10 秒、5 分钟。`close()` 停止调度、撤销授权和关闭监听。停止前应等待在途采集结束，保存可信日志尾部摘要供 `expectedHead` 复核。
3. [采集日志](feed.mjs)保留合成输入与乱序缓存。只按连续事件位置提交。缺口先读上版，补齐后按序处理。来源故障或 60 秒未收到有效心跳时进入快照模式，无初版返回 503。位置冲突拒收封包。无效明细保留位置、追踪号、摘要和隔离原因，其他有效行继续。`report` 接收本机告警，`deadLetters()` 定位待核记录。受控更正用新事件，不覆盖旧记录。
4. `evidence(eventId)` 定位原封包、事件批次和映射依据。`replay({batch})` 或 `replay({from,to})` 提取已接收事件，时间区间含起点、不含终点。保留事件标识和位置，重送不会重复入账。恢复整本账由日志从头重建，单独一个窗口缺少期初状态。
5. `summary()` 必须提供与处理位置相同且独立计算的全范围汇总。见示例。`rows` 包含未匹配行，`unmatched` 单列。各组按账套与单位分开，数值先转为百万分之一单位的安全整数，超限停止对账。`scopeKey(ledger,unit)` 可还原对账字段后缀的来源。分母不符、未匹配、死信、位置错开、读到快照均不能宣布通过。[对账器](reconcile.mjs)使用存货试点的逐项差异率门槛与定时器。
6. `connect` 只授予指定账套。使用本机生成的应用密钥，凭据仅由受信任的应用服务端持有。`stop()` 撤销该应用授权。访问审计保留调用方、参数摘要、Trace-ID、状态、耗时。消费端不能通过接口读到登记依据、源表列名、应用密钥或跨账套明细。
