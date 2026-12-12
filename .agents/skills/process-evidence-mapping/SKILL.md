---
name: process-evidence-mapping
description: 从用户指定的制度、表单和流程资料生成 Infomat document-structured-output-v2 证据草稿及待确认问题，支持待复核视觉转录，不用于正式发布。
---

# Process Evidence Mapping

本技能梳理业务流程、业务行为及证据链。唯一机器主产物为
`artifacts/process-input-baseline-review/<run-id>/document-structured-output-v2.json`，
字段合同以 `docs/contracts/document-structured-output.schema.json` 为准。
兼容性中间 JSON 和 Markdown 视图不能替代该合同或流程输入基线。

## 必要边界

- 仅按本次范围读取用户指定的外部原件、实际业务说明及明确确认。证据须能定位原文。`docs/` 中的历史材料不作业务依据，技术合同只约束兼容结构。
- 直接提取文字、表格和节点。图片、扫描件可用视觉能力或已有 OCR 记录转录，保留原文件摘要、页码和块定位。自动抽取失败仍标记 `blocked_unreadable` 或 `failed`。只生成可读部分，无可用内容时停止。缺口阻断相关结论和完整成果声明。
- 抽取结果保持 `evidence_status=pending_review`、`verification_status=unverified`、`allowed_downstream_use=review_only`。不得自动生成 `verified` 证据或 `confirmed` 工作角色。
- 不凭相似度、标题、部门名称或交接动词确认流程、对象同一性、责任、跨部门承接或系统选型。未知必填事实在草稿及 `pending_issues[]` 中标明待确认。
- 不写数据库、流程输入基线或 `docs/norms/`，不分配正式角色编码，不生成正式 `structure_block_projection`。DCM/BBM 发布由独立受控流程执行。

## 按任务读取

- 生成、核对或修复草稿按[草稿工作流与证据合同](references/review-workflow.md)运行编排器。转录复用已有记录格式，不自动安装工具或向外部服务发送资料。
- 修改技能规则、抽取器或评测机制按[技能维护与验证](references/maintenance.md)选择回归。
- 仅在需要语义召回时查[向量证据规则](references/vector-evidence-rules.md)。

## 交付

本地草稿生成、校验及相关修复可连续完成。核对编排器的实例校验结果及派生视图。仅在单独修复实例后[补验并重建受影响的视图](references/review-workflow.md#派生视图与验证)。

报告草稿、问题视图和 `source_coverage.json` 的路径、待确认数量及阻断、降级和未覆盖范围。来源缺口须进入草稿及 `pending_issues[]`。`partial` 或命令退出码为 0 均不能证明来源齐全。
