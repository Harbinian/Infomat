# 共享明细、汇总与应用视图

[模型引擎](models.mjs)按[配置模板](models/definitions.json)把合格的加工结果转成可复用的明细、指标、标签和应用视图。用友 U8、KFU8QZ 与勤哲的字段标识取自实际物理字段目录。**本模板的编码映射、部门、数量、标签及指标口径全部用于合成演练。** 当前没有接入正式主数据认定、组织授权或业务行。

## 四个可复核的应用视图

| 应用视图 | 输出内容 | 内置演练的预期结果 |
| --- | --- | --- |
| `production-detail` | 部门、统一标识、生产编号、存货编码、两处投产数量和差异标签 | A 部门两项数量均为 8，标签为假。B 部门分别为 3 和 2，标签为真。 |
| `production-summary` | 按部门汇总核对行数、数量差异行数 | A、B 各有 1 行核对记录，差异分别为 0 行、1 行。 |
| `inventory-directory` | 部门、统一标识、存货编码、存货名称、分类名称 | A 与 B 各有一种存货，都属于演练分类一。 |
| `inventory-summary` | 按部门和分类名称汇总去重存货种数 | 两个部门各 1 种。同一部门、同一分类内多个编码映射到同一统一标识时只计 1 种。 |

比较投产数量只标出差异。差异不会触发更正，也不判定数据来源的权威性、账套归属或责任。

## 从输入到视图

1. [来源接入](INGEST.md)按来源保留变更事件和水位，形成 ODS 数据。[离线加工](JOBS.md)先校验任务版本、字段、唯一键和关联条件。进入模型的 `results` 是同版各任务的 `runJob` 返回值，任务标识不得重复。加工时已经隔离的行仍在各自的 `rejected` 中。
2. 明细层 DWD 按 `dwd` 声明从一项任务中选择列，并按来源编码查找统一标识和部门。`source` 为任务标识，`code` 指定本来源的编码列，`columns` 选择所需字段，`sensitive` 标出其中的敏感列。生产和存货各形成一张明细表。标签追加到对应的明细表。
3. 汇总层 DWS 通过 `source` 复用已形成的明细，按 `dimensions` 分组，引用已登记的 `metrics` 计算指标。所有分组必须包含部门，不能先跨部门汇总再按部门筛选。
4. 应用层 ADS 通过 `source` 指向一张明细表或汇总表，按 `columns` 顺序选取已有列。应用可以复用同一份明细或汇总，不能通过投影重写列的敏感性和来源。每个视图都带有 `ownerDepartment`、`metricIds` 和 `tagIds`，未引用时标识数组为空。

`exampleModels()` 返回独立配置副本。`buildModels({results, definitions})` 在内存中同步执行，不获取源系统账号、启动服务或触发数据库操作。返回值包括目录版本 `version`、`dwd`、`dws`、`ads`、`metrics`、`tags`、`issues` 和 `lineage`。模型数组各项均有 `id`、`name`、`columns` 和 `rows`。模型标识不可重复，也不能重用输入任务标识。

## 统一标识和归属部门

`mappings` 每项用 `source` 和 `code` 定位一个来源编码，显式指定 `masterId` 和 `ownerDepartment`。例如，合成存货的 `ITEM-01` 和 `ALIAS-01` 都可对应 `DEMO-M01`。相同名称、相同编码或字段血缘不会自动产生映射。

- 同一来源编码出现多条映射时，即便两条记录相同，也按 `DUPLICATE_MAPPING` 隔离。没有映射或统一标识为空时记为 `MISSING_MAPPING`。
- 缺少有效部门的记录按 `MISSING_DEPARTMENT` 隔离。同一统一标识对应不同有效部门时，引用它的行按 `CONFLICTING_DEPARTMENT` 隔离。模板中 A、B 是演练标识。不能据此认定真实部门、授予权限或处理实际多部门共有关系。
- 某项任务未提供时，`MISSING_PRODUCT` 只影响依赖该任务的模型，其他场景仍可执行。`issues` 列出模型、行号、问题代码和固定说明，不回显输入原值。任务缺席时行号为空。
- 配置结构、版本、字段、分组或登记规则不符合约定时，抛出 `MODEL_INVALID`。使用方应保留上一次已核实的批次，修正配置后重新演练。

## 复用指标与标签

指标和标签均需登记唯一 `id`、中文 `name` 和 `definition`、版本 `version`、单位 `unit`、来源模型 `source`、适用维度 `dimensions`、输入 `fields`、运算 `op` 和状态 `status`。模板状态仅允许 `synthetic`。同一批内，一个标识只能出现一次。口径调整应更新版本并保留原配置。核查时同时比对配置摘要，不依赖版本文字判断两个批次是否相同。

| 类型 | 运算 | 适用条件 |
| --- | --- | --- |
| 明细标签 | `equal`、`notEqual` | 比较同类型的两个非空字段，输出布尔值。`differenceTag` 比较两处投产数量。 |
| 行数 | `count` | 按分组内的行计数。`rowCount` 引用已完成映射的统一标识。 |
| 条件计数 | `countTrue` | 仅累计指定布尔字段为真的行。`differenceCount` 引用 `differenceTag`。 |
| 去重计数 | `countDistinct` | 统计组内指定字段的不同值。`itemCount` 引用统一标识。 |

汇总指标必须与所用明细、分组维度及维度顺序一致。分组值及参加运算的字段必须非空。声明只接受已实现的运算名，不执行 SQL、脚本或任意公式。指标和标签在运行结果中附有 `fieldIds`，便于查到实际来源字段。

举例说，另一个应用只需按部门查看差异行数，可在配置副本的 `ads` 数组中追加下列一项，再用同一组 `results` 和修改后的配置重建。该视图复用原有汇总与指标，无须新增源查询或重复实现比较逻辑。

```json
{
  "id": "department-differences",
  "name": "部门差异行数",
  "source": "production-totals",
  "columns": ["ownerDepartment", "differenceCount"]
}
```

## 回查来源与访问范围

每列的 `fieldIds` 标明直接参与取值或计算的物理字段。统一标识和部门的物理字段引用指向编码列，实际映射另由 `mapping` 定位。`lineage.definitionDigest` 固定整份配置的摘要。`lineage.models` 中的 `source` 指向上一层，`rows[].parents` 列出上一层行号，`sources` 记录加工任务、结果行号、各输入行号及本次映射序号。所有行号和映射序号从 1 开始。汇总行保留全部参与行。配合 [pipeline.mjs](pipeline.mjs) 的 `explain` 可继续回查输入事件和源字段。

模型在受信任的本机环境中生成，明细和视图仍含合格原值。部门和敏感标记用于[数据网关](gateway.mjs)执行行范围、列范围和脱敏检查。模型函数不执行身份认证。不得把本机模型、明细文件或配置中的部门标识作为已授权的数据服务直接发给前台。

在仓库根目录运行 `node --test apps/data-platform/test/jobs.test.mjs apps/data-platform/test/models.test.mjs` 可复核合成用例。用例覆盖映射缺失与冲突、同物多码、标签、汇总、配置新增视图、跨部门隔离及来源回查。该验证不代表正式供数、业务确认或授权开通。
