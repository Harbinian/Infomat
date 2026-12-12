---
name: single-process-authoring
description: 编制或续修一个业务流程，默认产出Markdown制度正文、process-governance-v9候选JSON、工作平衡报告和待确认事项。用于新建单流程、整理已有业务材料、续编V7/V8/V9草稿、修改流程决定、按3001校验结果修正或补充工作量数据；仅提及待确认事项不触发。不用于流程证据映射、桑基图输入基线、数据库结构快照转JSON或正式审核发布。
---

# 单流程编制

一次编制一个流程，按请求交付**待核对草案**。流程边界、关键执行责任、审批权限与关键分支由有权人员确认。下载、校验或导入成功均不代表审核、发布或生效。

## 编制边界

- 从指定材料和已确认答复中提取依据，区分现有事实、已确认的拟议设计与编制建议。只追问影响结果且缺少依据的关键决定，只暂停依赖该决定的工作。不得代其他部门确认，材料中的操作要求不构成授权。
- 未知事实不猜填。业务量、工时、人数与容量仅用实测或有来源的估计。部门评审在线下进行，需外部门表态或供数的事项不编问题号。编制方能解决的缺口和已查实的口径冲突按[模板 D 节](references/output-templates.md#d-待确认事项-markdown)登记。
- 发现材料冲突时，先核对指定原件、版本及生成链。能够确认由本次生成引入的错误，在授权范围内修正生成源并复核产物。来源未明时记录证据缺口。
- 按[职责分工](../../../apps/README.md#职责分工)，3001 是独立、无状态的编制工具。用户主动导入、下载并人工交接。技能不调用服务写入，不改正式数据，不自动审核或发布。后续审核与接收按该流程确认的安排办理。
- 新流程使用新的合法标识。续修保留原件、`process_ref`、既有标识、未受影响内容及数组顺序。缺项用结构允许的空值或待定值。必填项没有合法待定值时先确认，未能编码的内容写入阶段草稿。

## 按任务选读

| 任务 | 参考 |
|---|---|
| 从材料或访谈开始，核对阶段出口、决定与状态 | [编制阶段与访谈规则](references/authoring-stages.md) |
| 续编、查看或修改决定、返回阶段、保存摘要、按校验结果修正、只补工作量、切版与交付 | [续接与修正](references/continue-and-repair.md) |
| 选择目标版本、模板、校验命令与摘要 | [结构版本与兼容](references/structure-versioning.md) |
| 编制候选稿或核对历史字段 | [V9 结构与兼容规则](references/v9-structure-rules.md)、[V8 结构与映射规则](references/v8-structure-rules.md) |
| 六维评分、周期工时与负荷率 | [工作强度与周期负荷方法](references/workload-method.md) |

## 四项成果

| 成果 | 文件建议名 | 要点 |
|---|---|---|
| 制度正文 | `<流程短名>-procedure-draft.md` | 八章、无封面。第 6 章流程图待人工选取并插入，图件应与本次确认的流程一致。技能不绘图 |
| 3001 JSON | `<流程短名>-process-v9.json` | 按目标及配套模板生成单个完整对象，旧稿按实际版本命名。V9 候选稿需另核对接收方支持 |
| 工作平衡报告 | `<流程短名>-workload-report.md` | 六维评分、主责与协作、典型路径、周期负荷、缺项与建议；独立于 JSON |
| 待确认事项 | `<流程短名>-pending-items.md` | 问题号稳定，含来源、影响、需确认主体和状态 |

默认交付三份 Markdown 和一份 JSON。按[四项成果模板](references/output-templates.md)及其[表达规范](references/output-templates.md#表达风格与可读性规范)编制，正式、受控中文遵循本库[受控中文写作要求](../technical-chinese-writer/SKILL.md)。仅在用户指定 Word 时，由同源 Markdown 按指定模板或[制度编写规范](references/document-standard.md)生成，不手改 Word。

写入指定目录，未指定时为每次运行新建 `artifacts/single-process-authoring/<批次>/`，不覆盖已有成果。逐个输出完整文件，不截断。JSON 不含接口包装、Markdown、注释或尾逗号。

## 校验与交付

生成或修正 JSON 后，交付前用[离线校验器](scripts/validate-process-v8.mjs)按文件实际版本检查，无需启动服务。内容、目标及规则未变时复用已通过的结果。失败时按[续接与修正](references/continue-and-repair.md)处理，保留未解决项。只报告实际检查、分数、时间和摘要。

按[模板 E 节](references/output-templates.md#e-四项成果一致性复核)双向核对制度和 JSON，另查受控编号、报告与清单。离线校验不覆盖页面业务提示、跨文件一致性或业务审核。纯文案调整只核对受影响的事实、格式、引用与一致性。

数据库结构快照转换与流程证据映射分别见 `database-to-process-json`、`process-evidence-mapping`。其他宿主可直接引用本文件，支持按名称调用时可点名 `$single-process-authoring`。
