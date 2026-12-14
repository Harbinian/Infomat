# 存货发放件接入与外部编码核对

[接入模块](source.mjs)供本地隔离联测使用。它接收已取得的 3000 存货发放 JSON 和独立核对的映射清单。模块不代领发放件、不访问数据库，也不向 3000 写回。实际领取和账套映射查询需要分别核实权限。对外字段与时间口径见[供数契约 1.0.0](contracts/REVIEW.md)。

## 接收一个版本

`normalizeEdition(edition, units)` 的首个参数取自 [3000 的 readEdition](../../mdm-platform/server/enterpriseEditions.js) 返回值经 JSON 序列化后的对象。版本列表缺少明细，不能作为入参。第二个参数为许可单位字符串数组，逐字匹配。示例中的“件”仅供合成数据演练。

```js
import { exampleEdition, normalizeEdition } from './source.mjs';

const first = exampleEdition();
const source = normalizeEdition(first, ['件']);
const second = exampleEdition({ version: 2, previousEditionId: first.id, status: '停用' });
const following = normalizeEdition(second, ['件']);
```

发放件必须属于 `inventory`，只有一行，表头不得重复，行宽与表头一致。模块按列名取值，允许 3000 附带最多 128 项识别属性。识别属性、别名和原档代码只校验形态，不进入供数档案，也不生成外部编码映射。

| 来源 | 输出 | 核对要求 |
|---|---|---|
| 存货编码 | `item.code` | 与 `objectKey` 一致，保留大小写和前导零，最长 128 字符 |
| 存货名称 | `item.name` | 与 `title` 一致，最长 255 字符 |
| 存货分类 | `item.category` | 使用行内分类，最长 128 字符 |
| 规格型号 | `item.specification` | 最长 255 字符，空串或全空白输出 null，其余原样保留 |
| 计量单位 | `item.unit` | 最长 64 字符，须命中许可清单 |
| 档案状态 | `item.status` | 启用映射为 `enabled`，停用映射为 `disabled` |
| 版本号 | `item.version` | 单档案正整数版本号 |

返回对象另含 `id`、`previousEditionId`、`publishedAt`。首版前序标识为 null，后续版本必须提供不同于本版的前序标识。来源时间使用 UTC 毫秒时间串，仅供追溯。[写入模块](store.mjs)核对实际前序及版本连续性，并在提交时补充第八个公开字段 `updatedAt`。接入失败抛出带 `INVENTORY_*` 错误码的异常，由写入模块隔离。错误消息不携带来源字段值。

## 维护跨系统映射

`buildCrosswalk(items, links)` 接收当前档案和一份完整映射清单。每条记录恰有以下五个字段。

| 字段 | 含义 |
|---|---|
| `system` | `erp` 表示用友账套，`production` 表示生产库，`customer` 表示客户 |
| `scope` | 对应的账套标识、生产库标识或客户标识 |
| `externalCode` | 该范围内的外部原码，按字符串精确匹配 |
| `code` | 当前档案中存在的平台存货编码 |
| `basis` | 可查证的核对依据，最长 255 字符。模块检查是否填写，依据真实性由提供方核实 |

同一系统、范围和外部原码只能登记一次。同一账套内，一个平台码只能关联一个用友原码。相同名称、相同字符串及历史设计号都不会触发自动关联。停用档案保留身份，查到映射不代表允许办理业务。

```js
import { buildCrosswalk } from './source.mjs';

const registry = buildCrosswalk([source.item], [
  { system: 'erp', scope: 'book-A', externalCode: '001', code: source.item.code, basis: '合成核对记录' }
]);
const restricted = registry.forAccess([{ system: 'erp', scope: 'book-A', categories: ['原料'] }]);
restricted.resolve('erp', 'book-A', '001');
```

上例接续前一示例。`registry.links` 可序列化，`registry.resolve` 可查全部登记项，两者仅供受信维护端使用。调用端只接收受限查询能力。服务端应根据独立认证结果构造 `forAccess(grants)`，同时匹配系统、范围和当前分类。未命中或无权均返回 null。分类、授权或映射变化时，应丢弃旧查询对象，依据最新状态重新创建。公开八字段接口不返回外部原码、映射清单或核对依据。

## 按 333 账套离线复核

[复核工具](mapping-review.mjs)读取本机获准使用的材料，在本机标准输出中列出快照位置、核对状态、可核对的版本号及文件摘要。程序不领取、不登记、不接库。它不返回业务原码、平台代码、单位原值、授权内容或登记依据。运行命令中的路径应指向受控文件。

```powershell
node apps/data-platform/inventory/mapping-review.mjs <存货摘要快照> [<获权材料包> [<独立版本及授权清单>]]
node apps/data-platform/inventory/mapping-review.mjs --units <存货单位引用> <单位字典> <存货摘要快照> [<获权材料包> [<独立版本及授权清单>]]
```

- **存货摘要快照**采用完整 U8 存货范围。JSON 中 `source` 为 `u8`，`database` 为 `UFDATA_333_2025`。每个 `rows` 元素含 `code`、`unit`、`unitName`，分别为原码、主单位编码和主单位名称的摘要。按原文本 UTF-16LE 无 BOM 计算 SHA-256，写成 64 位小写十六进制。空单位保留空值。先用全量核对同名多码，再按结果中的 `index` 从 0 起定位首批。抽取小样可能漏掉重名。
- **获权材料包**只含 `editions`、`units`、`mappings`、`grants`。前两项为授权范围内从首版开始的存货发放 JSON 数组和有效单位名称清单。每个平台代码在 `mappings` 中有一个 `{code,rows}`。只接收获准的 333 账套，字段为 `accountSet`、`erpCode` 和 `basis`。只有已查且无对应项时才可填写空数组。获取失败或无权不能写成空数组。授权数组沿用上文的 `forAccess` 格式。
- **独立版本及授权清单**只含 `accountSet`、`heads`、`grants`、`basis`。账套为字符串 `333`，每个 `heads` 元素列明 `code`、`version` 和 `editionId`，与独立核实的当前版本一致。授权取两份材料交集，依据须可追溯。核对前另核实来源、适用时间、分类授权及单位许可。文件结构或摘要不能证明签发人身份、授权时效及全量完整性。

| 状态 | 核对含义 |
|---|---|
| `noEvidence` / `unmapped` | 本次没有材料包，或包内未覆盖这个用友原码。不能推定 3000 没有相应记录 |
| `notGranted` / `disabled` | 分类授权不匹配，或包内末版已停用 |
| `unitReview` | 基础复核发现单位缺码、缺名称、名称不符或同名多码，或按组复核缺少相符的单位依据 |
| `evidenceReview` | 还缺独立的版本、授权或依据材料 |
| `candidate` | 仅表示材料内的技术条件相符。实际授权、业务签收及正式供数仍需另验 |

缺版、末版不符、错账套、重复映射、原码在 U8 快照中不存在、JSON 重名键等均拒绝该批。复核结果始终标记 `formalAcceptance=false`，不得直接用作领用、建档、换算、发放或签收凭据。

### 直接核对逐版领取的文件

使用 `--units` 时可以不合并原件。将获权材料包参数指向一个本地 JSON 清单，内容限定为 `format`、`units`、`grants`。其中 `format` 固定为 `inventory-333-v1`，其余两项与上文相同。另行提供独立版本及授权清单。未取得授权时，请保留无材料状态，不从程序配置、存货文字或登录身份推断授权。

在同一受控目录内放置以下原件。文件名中的标识来自独立核实的末版清单及版本的前序标识。

| 一份材料对应的范围 | 文件名 | 取得方式及核对要求 |
|---|---|---|
| 每个存货版本 | `inventory-<版本标识>.json` | 获得存货类别领取权的业务人员在 3000 版本领取页下载 JSON 数据文件。每个对象从末版核到首版，按版本号和前序标识逐项比对。版本列表不含原始明细 |
| 每个本次复核的平台代码 | `333-<末版标识>.json` | 由具有映射查询权的业务人员提供限 333 账套的 `{code,rows}`。文件名仅用于对照本次材料，映射本身的适用时点须另查依据 |

3000 的原查询 `GET /api/master/editions/inventory/:code/mappings` 返回该码在各账套的记录。只有 333 授权时，不能调用该查询再从结果中筛选。本地候选提供独立的 [333 查询路由](../../mdm-platform/server/routes/enterpriseEditions.js) `GET /api/master/editions/inventory/:code/mappings/333`，沿用原有查询权限。该路由未在正式环境启用。只有现行入口的人员应使用另行提供的获权材料，不能通过其他身份补取。存货类别领取权、映射查询权、按分类供数授权和有效单位许可需分别核实。

工具只按独立清单中的对象和版本读取对应文件，不扫描下载目录，不改写原件。请使用普通独立文件，文件链接、缺件、同一版本重复使用或映射所指平台代码不符会中止该批。结果的 `packetSha256` 标识输入清单，`receipts` 记录实际核对的版本文件数、映射文件数及按清单顺序计算的汇总摘要。它们只证明本次输入范围。目录中未列入清单的对象不会自动加入核查。

### 按计量组消除同名歧义

首批核对使用 `--units`。另两份输入与存货快照同属 333 账套，`source`、`database` 和摘要方法相同。存货单位引用的 `phase` 为 `reference`，每行以 `code`、`grp`、`master` 标识原码、计量组和主单位编码。单位字典的 `phase` 为 `units`，每行含主键 `code`、计量组 `grp`、名称 `name` 及主单位标志 `flagMain`。准备时应按同一范围读取完整单位字典，核对来源、时点和文件摘要。

本模式允许在独立版本及授权清单中增加 `unitBindings` 数组。每项严格包含 `groupHash`、`unitHash`、`nameHash` 和 `basis`。前三项分别取自已核实的计量组、主单位编码、主单位名称摘要。最后一项为可查证的许可依据定位，必须适用于本批平台发放版本及实际存货范围。范围或有效期不同的材料应分开核对，不能用通用名称代填。缺少独立许可依据的单位继续待核。

若历史发放件含现行清单以外的单位，可在独立清单中另附 `priorUnits` 数组。每项只含已被后续版本替代的 `editionId`、该版本的 `unit` 和历史适用依据定位 `basis`。仅在已取得历史依据的情况下使用，同时提供独立末版清单。旧版依据不能用于当前版本或另一旧版。重复、未知或指向当前版本的记录会中止复核。没有历史依据且旧单位不在许可范围时保留待核，不扩大现行许可。该功能不换算数量。

程序按原码核对存货、单位引用与字典，要求主单位及所属组匹配、组内同名唯一、平台单位名称一致。跨组同名只有在相应组及编码具备明确依据时才能列为技术候选。错组、错字典、冲突依据或不完整的存货引用中止该批。输出 `unitScope` 列明核查存货数、跨组同名存货数、提供依据的单位数及两个输入摘要。无获权材料时只核对结构，存货仍为 `noEvidence`。不做换算，不改变订单单位和发放内容。

## 隔离复验

在仓库根目录执行以下检查。测试使用本地 3000 模块及其已安装的依赖，以内存对象模拟存储，覆盖预检、确认、发放与读取、前序标识、逐版文件、异常隔离、单位歧义、历史单位、独立末版核对及映射授权。该验证不启动正式服务，不验证正式账套、实际许可字典或业务签收。

```powershell
node --test apps/data-platform/test/inventory-source.test.mjs apps/data-platform/test/inventory-mapping-review.test.mjs apps/data-platform/test/inventory-receipts.test.mjs apps/data-platform/test/inventory-scoped-mapping.test.mjs
```
