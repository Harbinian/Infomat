# 离线数据加工与合成演练

[处理程序](jobs.mjs)接受一版已核验目录、一份任务声明和对应的输入行，返回投影结果、隔离清单及行与字段来源。程序只在内存中处理调用方提供的普通 JSON 值，不执行 SQL，不连接数据库，不产生审批、通知或回写。当前仅以合成记录验证。

## 如何复核

使用 Node.js 24，在仓库根目录执行。`versions` 列出本机目录版本。执行 `examples` 前把占位符替换为所选目录的完整摘要。若尚未建目录，先按[中台说明](README.md)准备本机快照。

```powershell
node --test apps/data-platform/test/jobs.test.mjs
node apps/data-platform/cli.mjs versions
node apps/data-platform/cli.mjs examples --version '<version>'
node apps/data-platform/cli.mjs batch --id '<batch>'
```

`examples` 在本机结果目录登记两批合成数据的处理结果，返回批次标识和统计。`batch` 返回指定批次的统计与列说明。只想在内存中检查某一项时，可在本目录的 ES 模块中调用以下入口。示例假设本机只有一个目录版本，存在多个版本时请给 `read` 传入完整版本摘要。

```js
import { openRepository } from './repository.mjs';
import { examples, runJob } from './jobs.mjs';

const catalog = openRepository().read();
const [sample] = examples(catalog, 'production-reference');
const { contract, inputs } = sample;
const result = runJob({ catalog, contract, inputs });
console.log(result.summary, result.rejected);
```

用 `exampleNames` 读取演练任务标识。调用 `examples(catalog, name)` 只构建指定任务，返回单元素数组。省略第二个参数则同时构建全部任务。指定不存在的任务会触发 `JOB_CONTRACT`。

[两个样例](jobs/examples.mjs)按系统、物理表、字段原名精确定位，再将唯一字段标识写入声明。目标任务找不到字段、匹配多项或字段已排除时中止，仍可单独构建其他任务。**只有字段身份来自实际目录。样例的取值、唯一性要求和等值关联都仅用于合成演练。** 输出中的 `contract_only` 表明关联来源为本次声明，不会新增地图关系，也不证明真实数据已经匹配。

| 任务 | 输入与关联 | 应看到的结果 |
| --- | --- | --- |
| `production-reference` | 用友 U8 的 `dbo.mom_orderdetail` 提供 `MoDId`、`Define25` 和 `InvCode`。演练用 `Define25` 所对应的生产编号分别查 KFU8QZ 的 `dbo.momorderdetail`、勤哲的 `dbo.生产订单中间表新_明细`，并排列出两处的投产数量。 | 共 12 行输入、2 行输出、4 行隔离。`DEMO-A` 的两项均为 8，`DEMO-B` 分别为 3 和 2，原样保留差异。KFU 中 `DEMO-C` 出现两次，两个重复行及依赖它的用友行均隔离。`DEMO-D` 在勤哲没有匹配，另一条用友行隔离。 |
| `inventory-class` | 用友 U8 的 `dbo.Inventory` 按 `cInvCCode` 查 `dbo.InventoryClass` 的同名列，投影存货编码、名称和分类名称。 | 共 5 行输入、2 行输出、2 行隔离。两个存货同属演练分类一。其余两行分别缺少分类匹配和存货名称。 |

生产样例没有用生产订单号匹配零件编号。它也不判断账套范围、实际物料对应、数量差异责任或哪一方正确。源表主键和正式跨系统关联规则仍需另行核实。

## 自定义任务

`runJob({ catalog, contract, inputs })` 同步返回结果。`catalog` 应来自 [openRepository().read](repository.mjs)，该入口核验目录摘要和内容。直接调用处理函数时由调用方保证目录真伪。`contract` 只接受以下五个属性。

| 属性 | 约定 |
| --- | --- |
| `id` | 稳定任务标识。任务、输入、字段别名和输出列名均以英文字母开头，只用英文字母、数字、下划线或短横线，最长 64 位。禁止使用对象原型成员名及 `prototype`。 |
| `version` | 与目录完全相同的 64 位小写十六进制摘要。新版本须重新核对字段与关联。 |
| `inputs` | 非空数组。每项由 `id`、`fields`、`key` 组成。第一项为主输入，后续按声明顺序逐项关联。每个输入只绑定一个系统、一张表和一个来源。 |
| `joins` | 单输入时用 `[]`。每个后续输入必须声明一项 `{input,on}`，其中 `input` 是本次右表输入标识。`on` 含一项或多项 `{left,right}`，写作 `items.classCode` 和 `classes.code` 这类完整引用。 |
| `columns` | 非空数组。每项为 `{name,from}`，`from` 使用 `输入标识.字段别名`。输出列名不能重复，同一个物理字段不能重复投影。 |

每个 `fields` 项包含 `{id,as,type,required}`。`id` 必须精确指向本版可用的 `physical` 节点，`as` 是本输入行的属性名，二者在该输入内各自唯一。`required` 为布尔值。`key` 为非空、不可重复的必填字段别名数组，只规定本批唯一性。没有声明的属性不会被自动接受。

`inputs` 是以输入标识为键的对象，每个值是行数组，允许空数组。字段类型约束输入的 JSON 表示。供数方需先核对物理类型、格式和精度，处理程序不会根据字段名称猜测类型或自动转换。

- `string` 保持原字符和前导零。`boolean` 只接受布尔值。
- `integer` 只接受安全整数。`number` 接受有限数，整数值同样必须在安全范围内。高精度编号或金额如需逐字保留，应提供经核实的文本表示。
- `date` 只接受 `0001-01-01` 至 `9999-12-31` 范围内有效的公历日期，固定使用 `YYYY-MM-DD`。
- 缺列、`null`、空字符串及纯空白视为缺失。选填字段缺失统一输出 `null`，数值零和布尔假值保留。

左侧字段须来自已经接入的输入。等值条件必须与右表的 `key` 逐项同序、同型且完整，左侧同一字段不能重复使用。每条有效主行最多产生一条结果。任一关联失败即隔离该主行。右侧未被引用的有效行不单独输出，多个主行允许引用同一条有效右行。

## 输出与处理异常

- `id` 和 `version` 标明任务与目录。`summary.inputRows` 统计所有输入的总行数，`outputRows` 统计成功主行，`rejectedRows` 统计各输入中被隔离的行。三者口径不同。
- `columns` 包含 `name`、`type`、`nullable` 和 `fieldId`。`rows` 仅含选定列。`lineage.inputs` 保留全部声明字段 `fieldIds` 和唯一键 `keyFieldIds`，含未投影的关联字段。`lineage.joins` 记录左右字段标识，`lineage.columns` 记录直接投影来源。
- `lineage.rows` 的每项通过 `row` 和 `sources` 对应输出与各输入行号。行号均从 1 开始。`rejected` 只列 `input`、`row`、`code`、`reason`，每行一项，不返回错误原值。
- 结构或版本不合格时整项中止。`JOB_VERSION` 要求重核版本，`JOB_FIELD` 要求核对物理字段，`JOB_INPUT` 要求核对输入集，`JOB_JOIN` 要求复核关联条件，`JOB_CONTRACT` 要求修正声明。

| 行级代码 | 应核对的内容 |
| --- | --- |
| `INVALID_ROW`、`UNDECLARED_COLUMN` | 输入行是否为对象，是否多带未声明列。 |
| `MISSING_KEY`、`MISSING_VALUE`、`INVALID_TYPE` | 唯一键、必填值、字段类型及日期是否符合声明。 |
| `DUPLICATE_KEY` | 该键的所有行都须核对。只要键可读，即使其中一行的非键值错误，也不能直接采用另一行。 |
| `MISSING_JOIN_KEY`、`NO_MATCH` | 左侧关联值是否缺失，右侧是否有完整匹配。空值不能相互匹配。 |
| `AMBIGUOUS_MATCH`、`INVALID_MATCH` | 右侧是否有多个匹配，或唯一匹配行本身未通过校验。 |

## 权限与留存

任务声明只约束输入输出，不能证明调用方拥有源系统读取权或产品发布权。文件演练只用已授权的合成输入。使用 `run --contract contract.json --inputs inputs.json` 时，将两个文件放在 `artifacts/data-platform/runtime/inbox/`，每个普通 JSON 文件不超过 16 MiB。命令使用本机内存，宜先以小批量验证。

本机结果批次保存任务声明、各输入摘要和结果，合格的投影值会落盘。原始输入文件由提供者独立管理。复核隔离原因须回到同一输入摘要对应的原批次。网页使用随代码提供的两组演练，不直接展示自定义批次。本次验证不涉及真实业务行、服务上线、权限开通或业务验收。
