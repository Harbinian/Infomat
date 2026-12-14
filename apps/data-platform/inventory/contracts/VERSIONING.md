# 存货供数契约的版本控制

当前技术基线为 [1.0.0 隔离契约](REVIEW.md)。[版本检查模块](version.mjs)负责校验本机原件、比较候选契约并隔离 HTTP 路由。检查通过仅说明满足技术条件。正式业务口径、范围授权、切换时间和旧版退出仍须分别确认。

## 校验已锁版本

启动供数服务或执行本机验证时调用 `verifyLock()`。模块从自身所在目录读取 [锁清单](lock-v1.json)、[JSON Schema](inventory-v1.schema.json)、[OpenAPI](openapi-v1.json)和评审记录。先核对清单自身的固定 SHA-256，再逐份核对原始字节摘要。清单和原件一起替换也会失败。原件缺失、摘要变化、版本不一致或引用越界时抛错，调用方须停止挂载。

成功时返回深冻结的 `{version, scope, schema, openapi, review, lock}`。`scope` 当前固定为 `isolated`。需要在隔离测试中重放文件时，可传入同步的 `read(name)` 函数，返回对应文件的原始 Buffer。该参数不能改变固定摘要。

## 比较候选契约

调用 `assertEvolution(oldBundle, nextBundle, transition)`。旧版使用已核验的原件。候选包另行保存，包含 `version`、`scope`、`schema`、`openapi` 和 `review`。不要把旧版锁清单当成候选包的锁。当前模块固定核验首版原件，后续已发布基线须由调用方先核验其独立锁清单。

模块接受三个十进制数字组成的稳定版本号。主版本从 1 开始，不含前导零、预发布或构建后缀。候选版本必须递增。包版本、Schema 版本、标识末尾的版本和 OpenAPI 文档版本须一致。HTTP 路径使用 `/api/inventory/v{主版本}/`，事件主题使用 `inventory.v{主版本}.` 前缀。引用限于本文件或同主版本的 Schema。操作标识须唯一。

成功返回 `{from, to, level, breaking, changes}`。`level` 为实际提升的版本级别，`changes` 列出结构或语义差异的位置。失败抛出带 `code` 的异常。调用方必须将失败视为阻断条件。

| 变化 | 最低版本要求 |
|---|---|
| 只更新发布包版本及对应标识，结构与评审正文不变 | 补丁版本 |
| 仅新增独立 GET 路径，继承现有安全约束，不改原路径或既有消息 | 次版本 |
| 字段新增或删除、类型、必填项、枚举、约束、鉴权、已有路径、查询参数、事件范围或评审语义发生变化 | 主版本 |
| 无法证明兼容的其他变化 | 主版本 |

首版响应拒绝额外属性。即使新增可选字段，旧客户端仍可能拒收。响应和通知中的 `contract` 均为固定值。补丁或次版本须保留原值 `1.0.0`，不能随包版本一同改写。跨主版本时两处固定值必须一致，且与候选包主版本相同。

每次比较均要求 `transition.retainOld` 为 `true`，并在 `legacyCheck` 填写旧客户端重放证据。升主版本还须提供下列非空说明或证据路径。

| 字段 | 需要说明的内容 |
|---|---|
| `parallel` | 两套服务如何并行，以及各自的路径、授权和审计边界 |
| `comparison` | 以相同授权样本比较档案、状态、增量和差异的办法 |
| `migration` | 消费方切换顺序、全量领取方式与停止条件 |
| `subscriptions` | 订阅切换、独立进度、重复投递和断档恢复 |
| `rollback` | 恢复旧入口、旧订阅与旧版数据进度的操作及验证依据 |
| `retirement` | 消费方确认方式和旧版退出条件 |

模块只校验这些说明是否提供。评审人仍需核对证据、验证回退并记录实际结果。实现语义变化必须同步写入候选评审正文，代码逻辑和业务口径无法从字段结构自动推定。

## 并行与回退

`createVersionRouter(mounts, transition)` 返回 Node.js HTTP 请求处理函数。按旧版、新版顺序传入一至两个 `{bundle, handler}`。两版并行时自动执行版本检查，要求不同主版本和不重叠的路径。每个处理函数自行核验请求方法、身份、授权、参数、限流与审计。路由只按已声明的完整路径分发，保留原始查询串。未注册路径返回 404。路由函数不启动服务、不投递消息。

```js
import { verifyLock, createVersionRouter } from './version.mjs';

export function prepareRoutes(oldHandler, candidate, candidateHandler, transition) {
  const original = { bundle: verifyLock(), handler: oldHandler };
  const next = { bundle: candidate, handler: candidateHandler };
  return {
    parallel: createVersionRouter([original, next], transition),
    rollback: createVersionRouter([original])
  };
}
```

优先在隔离环境验证两个入口。切换失败时恢复原路由和旧订阅，核对旧版进度后再恢复消费。不得把新版游标或不兼容的消息交给旧版。仅挂载候选版本时也须通过与当前锁版原件的对比。

在仓库根目录运行 `node --test apps/data-platform/test/inventory-version.test.mjs`。本机测试通过内存副本构造合成差异，用一次性回环端口验证并行和回退。测试不会生成或发布新的业务接口。本机专用测试按仓库规则单独保留。
