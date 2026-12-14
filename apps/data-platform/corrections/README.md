# 数据更正中台接口 · 隔离联测

本目录供 8080 门户验证跨服务契约。它使用合成记录，独立于数据中台的只读工作台。原工作台没有新增写入入口。正式业务系统的目录、身份、数据库和授权均未接入。

## 运行条件

在仓库根目录使用 Node.js 24 执行 `node --test apps/data-platform/test/corrections.test.mjs`。测试临时监听本机回环端口，使用内存数据库或系统临时目录中的独立数据库文件。测试结束后关闭监听并清理临时文件。

联测程序从 [server.mjs](server.mjs) 导入 `createCorrectionServer`，传入配置对象，调用返回值的 `.listen(0, '127.0.0.1')`。应用取实际端口组成请求地址，结束后调用 `.close()`。

- `token` 为必填服务凭据。联测时随机生成，由控制面和中台共用。浏览器不持有这份凭据。
- `webhookUrl` 仅接受本机 `http://127.0.0.1` 的固定回调地址。配置该地址时需单独提供 `webhookSecret`。未配置地址时，控制面按幂等键对账。
- `catalog` 和 `records` 默认使用 [fixtures.mjs](fixtures.mjs) 的合成目录和记录。样例部门、原因、敏感字段和风险标记仅供测试。发布新目录时同步更新 `version`。调用方可以在同一目录对象中增加表、字段和枚举，记录数据须由中台另行准备。
- `database` 默认为 `:memory:`，关闭后数据消失。传入独立的隔离 SQLite 文件路径可验证进程重启后的对账。只在首次建表时装载合成记录。传入 `DatabaseSync` 实例时，调用方负责关闭实例。禁止传入正式数据或业务库。
- `clock` 默认使用 `Date.now`，用于判断窗口、记录执行时间和签署回调。隔离测试可注入同一毫秒时钟，复现窗口边界。

## 接口约定

请求均须携带 `Authorization: Bearer <token>` 和 `X-Trace-Id`。响应回传同一追踪标识。检索标签只含目录中文名与业务主键，主键须允许展示。快照中的原值仅发给已认证的控制面。控制面按目录的 `sensitive` 标记管理回显和日志脱敏。

| 方法和路径 | 请求与结果 |
| --- | --- |
| `GET /v1/catalog` | 返回版本、表、归口部门、字段、枚举和原因。用响应的 `ETag` 发起 `If-None-Match` 条件请求。内容未变时返回 304。 |
| `GET /v1/records` | 必填 `table`，按主键片段 `q` 检索，`page` 从 1 起算，`size` 默认 20、上限 100。返回 `items` 和 `total`。 |
| `GET /v1/snapshot` | 按 `table` 和 `record_id` 读取 `row_version` 与目录允许的 `values`。版本号按字符串传递。 |
| `POST /v1/commands` | 提交单记录、单字段更正。请求头 `Idempotency-Key` 必须和正文一致。成功时返回 202 和 `EXECUTING` 受理信息，随后异步回调。冲突时直接返回 409 和 `FAILED_CONFLICT` 回执。执行窗口已关闭时返回 200 和 `FAILED_SYSTEM` 终局回执，影响行数为零。 |
| `GET /v1/commands/{key}` | 返回已提交的终局回执。未找到回执时返回 404，调用方不得据此推定业务执行结果。 |

JSON 命令限 64 KiB，含 `ticket_id`、`trace_id`、`operator_id`、`idempotency_key`、`catalog_version`、`table`、`field`、`record_id`、`row_version`、`before_value`、`after_value`、`window_end`。表名和字段名取自目录。金额等数值按 JSON 数字传递，日期使用有效的 `YYYY-MM-DD`，枚举和关联值使用目录中的字符串编码。

## 一致性与失败处理

[事务实现](store.mjs) 在同一写事务中检查幂等键、目录版本、字段约束、记录版本和原值。任一并发检查不符时保留冲突回执，影响行数为零。成功时更新一条合成记录并写入回执。回执写入失败时整笔回滚。相同命令重复下发只重放结果。同一键对应不同内容或新值不满足字段约束时返回 422。临时存储故障返回 503，控制面可按原键重试并对账。

授权窗口截止时间 `window_end` 必填，使用 Unix 毫秒时间戳。中台先查同一幂等键的历史回执。首次处理时，受理或写入前已到截止时间的命令不得更正数据。写入过程跨过截止时间时，中台撤销这次写入，只提交失败回执。重复命令沿用首次结果和时间，不能更换截止时间或在重放时再次写入。

终局回执包含 `idempotency_key`、`ticket_id`、`trace_id`、`status`、`affected_rows`、`row_version` 和 `executed_at`。其中 `executed_at` 为中台完成写入或判定失败时的 Unix 毫秒时间戳。成功回调使用 `COMPLETED`，只表示中台更正已执行。申请部门仍需按制度核验结果。

回调头 `X-Change-Timestamp` 为毫秒时间戳，`X-Change-Signature` 为用独立密钥对时间戳、英文句点和原始 JSON 正文计算的 HMAC-SHA256 十六进制值。回调单次超时 2 秒，失败后依次等待 100、200、400 毫秒再试。进程关闭后不继续发送回调，持久化回执可供控制面重启后对账。
