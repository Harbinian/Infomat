# 存货主数据供数试点

**本轮交付为隔离全链路。** 已按用户确认的技术范围，以 3000 授予存货的永久平台代码作为标准标识。真实的账套映射、计量单位许可清单、增量发放通道、消费应用及正式验收另行办理。U8、勤哲及中间库的只读比对用于核实范围。禁止把设计稿中的建议号、订单属性或同名字段直接当作已生效平台代码。

## 一次复验

在仓库根目录使用 Node.js 24 和已安装的 Python 3、jsonschema 4.18 及以上、referencing。无需数据库、生产凭据或外部服务。

```powershell
node apps/data-platform/inventory/verify.mjs
```

命令在 `artifacts/data-platform/qualification/inventory-*/` 创建独立结果目录。它核对锁版文件，启动临时回环服务，联测采集、查询、订阅、异常恢复及定时对账。随后验证实际 HTTP 响应、错误和消息，运行有日志的读模型基准、车间事件重放和覆盖率测试。失败返回非零。服务和定时器随联测退出关闭。每次核验保留独立结果，旧批次不会被替换。

- `result.json` 汇总检查范围，`production=false` 和 `sla=unmeasured` 明确生产状态。`inventory.json` 记录查询 P95、吞吐、同步时间、审计数量和日志尾部摘要。
- `contracts.json` 是受控合成联测样例，`validation.json` 记录三个 REST 操作、变更订阅及错误反例。`lineage.json` 将一条消息定位至 3000 版本、输入摘要、批次、字段规则和消费契约。
- `reconciliation.json` 记录定时对账的差异和恢复。`projections.json`、`workshop.json` 包含读模型时效、订单状态、工序、设备工装和双向追溯的合成结果。审计和事件留存在本机。
- `coverage.txt` 保存实际执行的用例及覆盖率。完整检查要求本机专用测试集，按仓库规则该测试集不随 Git 分发。仅有分发源码时可运行 `node apps/data-platform/inventory/verify.mjs --contracts`，验证契约、合成联测和读模型基准，结果不含完整测试覆盖率。

## 供需双方怎么使用

[技术评审](contracts/REVIEW.md)已限定八个字段。`code` 为平台代码，`name` 为名称，`category` 为分类，`specification` 为规格，`unit` 为单位，`status` 为状态，`version` 为单档版本，`updatedAt` 为中台可见时间。代码按文本精确处理。公开接口不提供源字段名、账套原码、建议新号、原始状态枚举、部门或人员资料。

| 使用需求 | 稳定契约 | 注意事项 |
|---|---|---|
| 查一项 | `GET /api/inventory/v1/item?code=0001` | 保留前导零。无记录和范围外记录均不返回内容 |
| 组合筛选 | `GET /api/inventory/v1/items` | 支持名称包含，分类、单位和状态精确匹配。默认每页 30 条，最多 100 条 |
| 增量领取 | `GET /api/inventory/v1/changes?since=2026-12-12T00:00:00.000Z` | 起点包含，同毫秒可重复。只在整轮同版且为 current 时推进水位。409 重取，不能拼接跨版本结果 |
| 订阅变更 | `inventory.v1.changed` | 本机持久消息队列按授权至少一次投递，返回原 eventId 确认。未确认时以原标识重投。不能据此认定外部消息平台已开通 |

[OpenAPI](contracts/openapi-v1.json)和[JSON Schema](contracts/inventory-v1.schema.json)先于服务实现锁定。每次加载网关或执行检查都验证原件和锁清单。口径、类型、枚举和路径变更遵循[版本控制及双版本过渡](contracts/VERSIONING.md)。[客户端](CLIENT.md)由消费应用服务端持有，浏览器不保管密钥。

## 可复用的工程模板

```text
获授权的增量来源 → 变更位置 → 来源转换和质量检查 → 单档版本及编码映射
                               ↘ 异常隔离与告警      ↓ 同批提交
独立来源汇总 → 定时对账 ← 只读快照与变更历史 ← 只追加日志与待投递事件
                            ↓                    ↓
                        统一只读网关          授权订阅与回执
```

[试点宿主](pilot.mjs)把组件组合在受信任的单机进程内。其入口为 `createPilot({root,units,pull,summary,report,syncMs,checkMs,expectedHead})`。每个实例使用独立本地目录和单写入者。调用方提供以下边界。

| 参数或步骤 | 输入与结果 |
|---|---|
| `root`、`units` | 运行目录及明确的许可单位数组。单位与原始值逐字核验。目录须限制访问，文件系统须支持同目录硬链接 |
| `pull(after)` | 只读取得已确认位置后的下一个封包 `{seq,editions,links?}`。序号从 1 连续增长。仅在确认来源在线且无变化时返回 null。错误应抛出，不能伪造空心跳。不得周期性全扫全部发放版本 |
| `editions`、`links` | 版本明细取自 3000 发放 JSON。每个存货从首版连续接入，跳版进入隔离。`links` 是独立获权的完整映射快照，省略时保留原表，坏表整体隔离并维持旧表。空数组表示显式空快照，传入前必须核实范围。详见[来源和映射](SOURCE.md) |
| `summary(context)` | 提供与当前批次同范围、同水位的独立汇总 `{rows,totals:{enabled,disabled}}`。对不齐时抛错，不按零值或副本推算。业务侧另需独立核对字段及编码 |
| `report(event)` | 接收采集水位、隔离、订阅及对账事件。已写本机审计。实际通知渠道须另行授权，外部回调按事件标识幂等处理 |
| `capture()`、`start()` | 首先接收一批，再由调用方明确启动进程内调度。采集默认 10 秒一次，对账默认 5 分钟一次，均属联测参数。处理能力取决于封包大小和积压，不能由轮询间隔推算达标 |
| `connect({app,categories,limit,receive})` | 每个受信任的消费程序只获授权分类。宿主分配内存随机应用密钥并返回独立客户端与 stop 方法。应用每分钟默认 120 次。需要订阅时传入 `receive(event)`，先持久处理再返回事件标识。超时和取消由适配器负责 |
| `check()`、`state()`、`close()` | 立即对账、查看版本与审计摘要、停采并撤销本实例的授权和监听。停止前应等待在途接收方完成并保存最后检查点。重启时先核对上次完整日志和授权 |

### 可直接运行的最小样例

从仓库根在 PowerShell 运行。示例使用临时目录、合成档案和本机随机回环端口，只输出版本与状态。

```powershell
@'
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPilot } from './apps/data-platform/inventory/pilot.mjs';
import { exampleEdition } from './apps/data-platform/inventory/source.mjs';
const source = exampleEdition();
const pilot = await createPilot({
  root: mkdtempSync(join(tmpdir(),'inventory-example-')),
  units: [source.rows[0][4]],
  pull: after => after === 0 ? {seq:1,editions:[source]} : null,
  summary: () => ({rows:1,totals:{enabled:1,disabled:0}})
});
try {
  await pilot.capture();
  const {client} = pilot.connect({app:'example',categories:[source.rows[0][2]]});
  const result = await client.item(source.objectKey);
  console.log(result.state, result.item.version, (await pilot.check()).status);
} finally { await pilot.close(); }
'@ | node --input-type=module
```

## 失败、追溯和恢复

- **单档异常**　按批次、位置、输入摘要、追踪号和原因形成死信记录。原始无效值不进入响应或审计。保留获准的原始发放件，供复核与再次投递。修复前序缺口后，用底层 `openInventory` 的 `accept({batch,editions:[original],retry:ticket})` 按同一原文重试。内容更正按新受控批次处理，不覆盖历史证据。其他正常存货继续入库。
- **重放**　`replay({batch})` 按批号提取已提交的变更，`replay({from,to})` 按中台可见时间取两端均包含的窗口。保留原事件、追踪号、标识和时间。窗口返回变化的档案，不能当作完整期初余额。投递端只接受已入账的事件，核对当前范围和回执后重试。`evidence(eventId)` 可回溯到原版本和入批位置。
- **中断**　来源失败或序号断档时只读上版，明确标记 snapshot。数据水位达到 60 秒也转为快照。收到过期变更时告警，重新取得在线水位后才恢复。没有快照时返回 503。过期结果不得推进消费水位。按[对账规则](RECONCILE.md)确定差异并恢复。
- **权限**　应用密钥在可信宿主中生成，不能在 URL、日志、浏览器或配置样例中出现。分类转出时原授权失效，撤销旧应用，清空旧范围，重新核定分类、轮换密钥并全量领取。故障时不越权读取源库。网关记录调用方、Trace-ID、请求参数的 HMAC 摘要、接口、响应状态与耗时。未认证请求无可信应用身份。审计失败时停止本次供数，不能将未写入日志的故障宣称为覆盖完整。
- **落盘**　`commits/` 保存校验后的标准记录、内部来源标识、映射与隔离回执，`positions/` 保存增量位置，`subscriptions/` 保存投递确认，`api/` 与 `operations/` 分别保存访问和操作记录。尾部摘要应独立留存。重启用 `expectedHead` 核对完整性，核对失败停止供数。日志摘要不能代替异地备份、独立认证或硬件防改写存储。
- **扩域**　复用契约、来源、队列、对账与受控读取的分工。[生产订单至质量追溯](../projections/README.md)使用独立可重放读模型，复杂查询只访问已计算结果。示例中的状态、数量、映射、单位及检验判定都要在正式使用前另行确认。
