# 技能维护与验证

仅在修改技能、抽取器、编排或评测机制时使用。按[验证选择](../../../../CODEX.md#验证选择)核对本机检查入口和隔离条件。评测不授权修改业务真源或正式发布。

[GLTX-JY-05 历史示例](gltx-jy-05-golden.md)使用仓库 `docs/` 副本，仅供回归对照。[向量召回示例](minimal-vector-evidence-example.md)仅说明候选检索。两者均不能证明当前职责或审批链。

## 演进提案的适用条件

仅在需要比较真实评测批次且本机已有案例和批次时生成提案。以下案例文件仅供本机维护。

```powershell
node .agents/skills/process-evidence-mapping/scripts/generate-evolution-proposal.mjs `
  --cases .agents/skills/process-evidence-mapping/references/evolution-cases.jsonl `
  --review-run artifacts/process-input-baseline-review/<run-id> `
  --out artifacts/process-evolution/<evolution-run-id>
```

提案为 `artifacts/process-evolution/<run-id>/evolution-proposal.md`，只评测技能规则、待确认解释和测试缺口，不自动修改流程输入基线、PMO、MDM 或技能。不得编造案例或批次。

缺少真实评测输入时可做已授权的隔离修复，说明实际资料上的效果尚未验证。

## 按影响面验证

本机专项按下表查命令清单或技能的 `scripts/` 目录。纯说明和路由调整只需核对入口、引用与受影响的边界。

| 修改内容 | 本机检查 |
|---|---|
| 技能入口、参考路由和边界 | 技能格式、链接和 `test:process-evidence-skill` |
| 演进提案或案例解释 | `test:process-evidence-evolution` |
| 来源、抽取、编译、问题或视图 | `test:process-input-baseline-review-workflow` |
| 标准合同或结构校验 | 用正反实例检查 `validate-document-structured-output-v2.mjs` |
| 切块、向量或召回 | 隔离运行 `test-vector-pipeline.mjs` |

跨机制修改覆盖相关检查，已通过且未受新改动影响的部分不重复执行。文档断言仅证明边界和路由存在；抽取或编译行为需用实例、反例及输出结果验证，不能靠固定标题、段落标签或词句证明。

交付时区分本地静态检查、隔离工作流和真实资料评测。测试通过不代表业务已确认或已发布。
