# 离线变更接入与恢复

[接入模块](ingest.mjs)接收已授权、已转换为标准消息的变更数据，在内存中重建每个输入的最新源记录。这个按源行保存的集合称为操作数据存储（ODS）。示例采用合成行，目录仅提供物理字段身份。模块没有后台账号，不查询源表、不订阅消息服务，也不回写业务系统。实际采集方式、授权列和源行标识仍需由接入方核实。

## 接入方先核对三项

1. 按[加工任务说明](JOBS.md)提供同一版本的 `catalog` 和 `contract`。任务必须完整。每个输入只取同一来源、系统和表的物理列。全空排除列、重复身份和未经声明的字段会阻止接入。
2. 为每个任务输入指定一条 `feeds` 映射。接入方独立确认可供数的字段范围。模块检查声明是否一致，调用方仍须控制谁可以制定或更换映射。
3. 为每个输入提供稳定、唯一且不含敏感信息的源行 `id`，以及该输入自己的连续消息序号。不同输入的序号互不比较。任务 `key` 用于加工时检查唯一性。多条源记录即使具有相同业务键，也必须分别传入。

## 消息格式

| 对象 | 字段及要求 |
|---|---|
| `feeds[]` | `input` 对应任务输入 `id`。 `sourceId`、`system`、`table` 须与该输入的目录身份一致。 |
| `feeds[].columns[]` | `from` 是源消息列名，`fieldId` 是任务声明的物理字段标识。逐列一一映射，不能把同表其他物理列冒充已授权字段。 |
| `events[]` | 每条含 `input`、`seq`、`at`、`op` 和 `rows`。序号使用正的安全整数。源时间用 UTC，如 `2026-12-12T00:00:00.000Z`，也接受省略毫秒。 |
| `op = snapshot` | 每个输入从 `seq = 1` 的完整快照开始。已确认没有记录的输入也要提交 `rows: []`。 |
| `op = upsert` | 自序号 2 起，按源行标识新增或整行替换。每行只含 `id` 和 `values`。快照采用同样的行格式。 |
| `op = delete` | 自序号 2 起，每行仅含已存在的 `id`。只移出当前 ODS。 |

同一条消息内不可重复源行标识。增量必须至少有一行。快照及更新的 `values` 必须提供所有且仅提供已映射的源消息列。每个值遵循任务声明的类型，缺值用 `null` 或空白文本。空值、业务键重复及关联失败由 `runJob` 按任务规则隔离，接入层不会取第一条或补默认值。

## 用合成输入复核

在仓库根目录运行 `node --test apps/data-platform/test/ingest.test.mjs`。测试自带合成目录，不要求本机已有 ODS 或运行服务。

以下代码在本目录的 ES 模块中使用。调用方提供已核对的 `catalog`。演练辅助函数按输入名与原始行号生成临时行标识，不能用它给重排过的真实源表生成增量标识。

```js
import { applyChanges, exampleFeed } from './ingest.mjs';
import { examples, runJob } from './jobs.mjs';

export function rehearse(catalog) {
  const { contract, inputs } = examples(catalog).find(job => job.name === 'production-reference');
  const at = '2026-12-12T00:00:00.000Z';
  const { feeds, events } = exampleFeed({ catalog, contract, inputs, at });
  const first = applyChanges({ catalog, contract, feeds, events });
  const next = applyChanges({
    catalog, contract, feeds, previous: first.ods,
    events: [{ input: 'kfu', seq: 2, at: '2026-12-12T00:05:00Z',
      op: 'delete', rows: [{ id: 'kfu-4' }] }]
  });
  const product = runJob({ catalog, contract, inputs: next.inputs });
  return { quality: next.quality, watermarks: next.watermarks, summary: product.summary };
}
```

首批 `kfu` 保留 5 行，两个同键行仍有不同的源行标识。演练删除其中一行后，`kfu` 有 4 行，水位序号升至 2。其他输入仍停留在序号 1，整体时间仍为首批时间。

## 接收、重放与回退

首次调用 `applyChanges({catalog, contract, feeds, events})`。后续调用把上次成功结果的 `ods` 作为 `previous` 传入。调用方先校验完整持久化包的摘要。接入模块另外核对版本、任务摘要、各输入的序号、回执数量和源行结构。任务摘要绑定任务声明及物理列身份，使用相同的声明内容与 JSON 属性顺序。

- 批内按序号整理。每个输入的序号必须连续，源时间不能倒退。同序号消息按转换为任务别名后的完整内容、源行顺序和时间计算摘要。完全相同的消息计为重放，不重复改动 ODS。相同序号内容不同则整批拒绝。
- 如果仅源消息列名变化，保持任务、物理标识和源行标识不变，更新 `columns[].from` 及相应消息列名即可。重放旧格式时采用当时的映射。同一调用内每个输入仅支持一种格式。物理身份或任务版本变化时，保留旧版并重新核对新版本的初始快照。
- 所有输入校验成功后才返回结果。调用方应将新版本、消息、映射和结果一起持久化并校验，再切换读取位置。发生异常时继续使用上一次成功结果。没有通过校验的批次不能单独推进某一个输入的水位。

| 返回项 | 含义 |
|---|---|
| `ods` | `version` 和 `contractDigest` 绑定版本及任务。各 `streams[input]` 保存当前源行、序号、时间及按序号排列的 SHA-256 回执。回执只供核对，恢复已删除或已覆盖的行需要旧版结果或原消息。 |
| `inputs` | 按任务别名组织的当前输入，可直接传给 `runJob`。 |
| `lineage[input]` | 每项以从 1 开始的 `row` 对应当前输入行号，记录源行 `id` 及最近一次变更的 `seq`、`at`。 |
| `watermarks[input]` | 每个输入最后接收的连续序号和源时间。 |
| `quality` | `received`、`applied` 和 `replayed` 按消息计数，`deleted` 按本批删除行数计，`rows` 为当前所有输入的总行数。`at` 取各输入水位中最早的源时间，可供外层判断时效。 |

## 异常处理

| 错误码 | 核对与恢复 |
|---|---|
| `INGEST_CONTRACT`、`INGEST_FEED` | 核实目录版本、任务声明、来源身份和逐列授权。不要靠改业务键绕过校验。 |
| `INGEST_VALUES`、`INGEST_EVENT` | 从原消息核对完整列、标量类型、操作、源行标识和时间格式。纠正后重送该批。 |
| `INGEST_GAP`、`INGEST_TIME` | 从最后有效水位补齐缺失消息，核对源序号与时间。不能通过跳号修复。 |
| `INGEST_CONFLICT`、`INGEST_DELETE` | 核对同序号原消息及源行身份。未查清前保留上一版。 |
| `INGEST_STATE` | 从已经校验的历史结果恢复上一版 ODS，核对绑定的任务后再重放。 |

模块为本机同步函数，未设置自动重试、超时、定期采集或日志保留周期。内存占用随当前源行和历史消息回执增长。实际接入前需另行确定来源认证、消息序号转换、容量、保留周期与时效要求。

## 追溯改名前的记录

[分层加工](pipeline.mjs)在每个输入接收新序号时启用本批列映射。若列名有变，`flow.feedHistory[input]` 保留旧映射及其最后适用序号 `through`。首次快照和未改名的输入沿用原结构。只重放旧消息或只修改配置，不会替换已经生效的映射。

调用 `explain(release, viewId, columnName, rowNumber)` 查询指定行时，用 `input` 和 `seq` 将 `origins[].events` 与 `fields` 对照。每条来源使用当时的列名和序号。汇总行来自多个序号时，按序号分别列出字段。若有来源早于最新水位，返回值另列 `watermarks`。省略行号时查看当前生效的映射和水位。

历史映射随完整分层批次保存。单独的 ODS 只保留任务别名和行身份。旧批次若已发生改名却没有保留当时的映射，需要取得原始声明和消息重新构建，不能仅凭当前列名还原。运行 `node --test apps/data-platform/test/history.test.mjs` 可复核部分更新、多次改名、混合序号汇总和历史重放。
