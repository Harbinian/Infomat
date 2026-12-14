# 存货与核心汇总对账

[对账模块](reconcile.mjs)独立比较同一范围、同一时点的两份汇总，可由调用方单次执行，也可在本机进程内按间隔运行。试点宿主使用合成汇总联测。经授权取得的只读统计可在本机单独比较，采集窗口不同须保留说明。没有配置生产数据库常驻连接、系统计划任务、真实通知或自动更正。

## 输入与判定

`reconcile(expected, actual)` 的第一份输入是来源汇总，第二份是待核对的读取结果。两边都需要非负安全整数 `rows` 和非空对象 `totals`。存货按 `enabled` 与 `disabled` 分列计数，不允许负数或小数。订单等场景可以使用其他命名数值，如 `totals.planned`、`totals.completed`，也可增加顶层数值。文本、日期和版本信息不属于本函数的数值输入。

供数方负责事先对齐批次、水位、时间窗口、账套、单位、筛选范围和汇总定义。两份结果若无法对齐，读取函数应明确失败，不能用零或旧值代替。对账函数逐项核对双方字段的并集，不以总行数相等替代分项核对，也不自动推定各汇总项应相加。

- 来源非零时，差异率为两边差值的绝对值除以来源绝对值。**每一项均须小于或等于 0.01%。** 程序按输入数值的十进制表示对齐小数位，以整数比较绝对差乘 10,000 和来源绝对值，判定前不舍入显示比例。输入须为有限 JavaScript 数值，整数不得超过安全范围。需要精确财务金额时，应先在上游以合适的最小单位形成安全整数。
- 来源为零时，`ratio` 返回 `null`。两边都是零时按绝对相等通过。读取结果非零时触发 `ZERO_SOURCE`，不会把分母为零的比率强行写成零。
- 数值缺失、无效或结构不全时，返回 `MISSING_FIELD`、`INVALID_VALUE` 或 `INVALID_SUMMARY`。字段超限时返回 `THRESHOLD_EXCEEDED`。结果中的 `difference` 为读取值减来源值，`ratio` 是比例，`0.0001` 对应 `0.01%`。
- `status` 为 `passed`、`alert` 或 `inconclusive`。有确定超限项时优先显示 `alert`，不完整的字段仍可在 `alerts` 中查看。仅 `passed` 对应 `pass: true`。

例如，来源 10,000 行，读取 10,001 行，正好在允许范围内。交换来源和读取位置后分母会改变。来源 9,999 行、读取 10,000 行，差异率略高于 0.01%，应告警。

## 单次和定时执行

以下代码适用于从仓库根目录执行的 Node.js 24 ES 模块。该示例只运行一次，审计保存在本次进程的数组中。

```js
import { scheduleReconciliation } from './apps/data-platform/inventory/reconcile.mjs';

const audit = [];
const task = scheduleReconciliation({
  intervalMs: 60000,
  source: () => ({ rows: 10000, totals: { enabled: 9900, disabled: 100 } }),
  read: () => ({ rows: 10000, totals: { enabled: 9899, disabled: 101 } }),
  report: event => { audit.push(event); },
});
const result = await task.run();
console.log(result.status, result.alerts);
```

两边总行数相同，示例中启用数和停用数各差一行。两个分项均超过各自的 0.01% 门槛。示例间隔只供演练，未设置正式执行频率。

1. `run()` 立即启动一轮，返回 Promise。`start()` 才会创建进程内定时器，首次定时触发在一个间隔之后。重复启动不会叠加。`intervalMs` 为 1 至 2,147,483,647 的整数。`await stop()` 停止后续定时触发并等待在途调用结束。
2. 手动和定时触发共用同一执行位置。前一轮未结束时，新触发复用前一轮 Promise，不并行读取、不堆积待执行轮次。`state()` 返回定时与忙碌状态、尝试次数、合并次数、连续未通过次数和待补报标识。每个实例只在本进程内防重。
3. `source(context)` 和 `read(context)` 顺序执行，共用冻结的 `id`、`startedAt` 和 `trigger`。来源失败时不继续读取另一侧。读取异常记为 `SOURCE_FAILED` 或 `READ_FAILED`，状态为 `failed`，不回显原始异常正文。调用方应为外部读取实现明确的超时和取消策略。
4. `report(event)` 接收每轮结果、开始和结束时间、上轮状态及 `recovered`。上轮异常或对账未通过后，首次成功的轮次标明恢复。回调只应向已授权的审计或通知入口投递，并按事件 `id` 去重。
5. 审计回调抛错或返回 `false` 时，调用结果标记 `REPORT_FAILED`，原记录与原标识保留在内存。下一轮先补报，补报失败时不启动新的读取。待补报记录和定时器均不跨进程恢复，使用方须自行持久化审计与恢复位置。

在仓库根目录执行 `node --test apps/data-platform/test/inventory-reconcile.test.mjs`，可复核精确门槛、零分母、分项差异、并发合并、来源或读取失败、补报与恢复、定时启停。定时测试采用模拟时钟。
