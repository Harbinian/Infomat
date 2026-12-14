# 存货主数据消费端接入说明

[客户端](client.mjs)供受信任的应用服务端在 Node.js 24 本机隔离环境使用。适用[锁版契约 1.0.0](contracts/REVIEW.md)。仅处理授权分类内的平台标准编码，不接收 ERP 原码，也不调用业务库。消费方仍须核实前台用户可见范围。禁止把应用密钥、完整接口响应或未授权副本交给浏览器。

## 初始化

在应用服务端为每个应用、授权范围和授权代次分别创建一个实例。`origin` 只接受 `http://127.0.0.1:端口` 的本机入口。`key` 是由调用方提供的同步或异步函数，每次请求时取当前密钥。不得把密钥写入代码、日志或 URL。

```js
import { createInventoryClient } from './client.mjs';

export function connectInventory(origin, readKey) {
  return createInventoryClient({ origin, key: readKey, limit: 30, timeoutMs: 5000 });
}
```

参数错误会在构造实例时抛出异常。请求默认超时为 5 秒，包括等待密钥及 HTTP 请求。客户端按请求生成 `Trace-ID`，通过请求头 `X-API-Key` 传递密钥，不跟随重定向。调用方可按操作、时间、状态、追踪标识和版本定位问题，无需记录业务行。

## 查询与同步

除 `invalidate()` 外，所有方法均返回 Promise。成功响应保留 `meta` 或消息追踪信息，并增加 `state` 和 `status`。单条档案只含 `code`、`name`、`category`、`specification`、`unit`、`status`、`version`、`updatedAt`。无规格时取 `null`。编码区分大小写并保留前导零。

| 方法 | 使用条件与返回内容 |
|---|---|
| `item(code)` | 以平台标准编码精确查询，返回 `item`。响应编码须与请求完全一致。 |
| `items({category,status,unit,name,limit,cursor} = {})` | 查询一页，返回 `items` 和 `next`。分类、状态、单位精确匹配，名称按包含匹配，全部条件同时成立。 |
| `changes({since,limit,cursor})` | 查询一页逐版事件，返回 `changes` 和 `next`。`since` 取 UTC 毫秒时间，包含起点。 |
| `sync()` | 首次全量读取授权范围。随后从上次完成的时间开始读增量。成功返回合并后的 `items`、批次 `meta` 和 `watermark`。 |
| `consume(notification)` | 接收本机订阅方传入的 `inventory.v1.changed` 消息。每次按原码重新核查可见性。返回经核对的 `item` 和处理结果，不自行连接消息系统。 |
| `invalidate()` | 同步终止该实例，打断在途请求并清空内存副本和同步进度。 |

单页默认 30 条，最多 100 条。续页使用上页 `next`，保留原条件。收到 `null` 时停止。手工翻页须核对 `revision`、`asOf`、`mode` 一致。只需消费完整副本时直接调用 `sync()`，单页方法不推进同步进度。

`sync()` 与 `consume()` 串行提交。只有完整读完同一个 `current` 版本，`sync()` 才把进度推进到该版本的 `meta.asOf`。增量查询若返回 `snapshot`，客户端会重新读取完整列表并按这次响应的模式处理。进程退出后不保留副本，重启须重新全量同步。

## 消息和故障处理

事件按 `eventId` 和单档案版本去重。客户端保留当前同步边界的事件标识。跨同步轮次再比较档案版本。同版同值为 `duplicate`，迟到的旧版为 `older`。连续的新版本为 `applied`，断档或同版异值会回查精确接口，修复后为 `reloaded`。消息结果在 `state` 为 `current` 时提供 `action`。消息不能代替完整增量同步，消费方须在处理成功后再确认投递。

| 返回状态 | 前台处理 |
|---|---|
| `current` | 展示当前授权结果。单档案 `enabled`、`disabled` 分别表示启用、停用。 |
| `snapshot` | 只读展示，标明 `meta.asOf` 所示时间。不得推进同步进度、自动选用或办理交易。 |
| `not_found` | 404 表示当前范围查不到该编码。此前已同步的编码失去可见性时，该实例同步失效。 |
| `unauthorized` | 收到 401、403，或检测到密钥缺失、更换时，实例停止工作。撤权或分类授权变化时主动调用 `invalidate()`，清除前台结果、外部副本及待处理通知。重新核对权限后创建新实例并全量同步。 |
| `stale` | 游标失效、版本混用或时间倒退。`sync()` 在遇到 409 或跨页版本不一致时从本轮起点再试一次。仅取一页时，调用方须自行从头获取。 |
| `limited`、`unavailable` | 限流、超时或服务不可用。展示失败状态，稍后重试。禁止回查交易库或把旧副本当作当前档案。 |
| `invalid` | 核对请求及返回结构。拒收额外字段、非法状态、重复游标、缺失字段或错码响应。 |

失败时返回 `status`、`error` 和可取得的 `traceId`，不携带业务行。未取得有效 HTTP 结果或本地校验未通过时，`status` 可为 0。客户端不能撤回已经交给调用方的副本，应用必须同步执行权限变化后的清除操作。

## 本机验证

在仓库根目录运行 `node --test apps/data-platform/test/inventory-client.test.mjs`。本机专用测试通过一次性回环服务和合成样例验证行为。

使用已安装的 Python、`jsonschema` 和 `referencing` 校验联测证据。运行 `python apps/data-platform/inventory/contracts/validate.py <证据文件路径>`。证据为 JSON 数组，每项包含 `path`、`status`、`traceId`、`body`。HTTP 路径不含查询串，消息使用主题名及状态 200。三类接口成功响应、订阅消息和八种错误状态均须覆盖。校验器先核对锁版摘要，再按操作和状态选择结构，核查追踪标识及错误码，最后构造反例验证拒绝。输出只含统计、检查名称或脱敏错误，失败退出码为 1。
