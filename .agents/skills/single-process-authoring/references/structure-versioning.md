# 结构版本与兼容

V9 是候选编制方向。先核对本轮目标、接收方支持、配套结构与模板。旧 V7/V8 文件按原版本读取和校验，保留原件、稳定标识、字段、数组顺序及迁移来源。业务事实来自指定材料和明确确认。

- 技术结构按文件的 `schema_version` 对应到本机 `docs/contracts/process-governance-v7.schema.json`、`process-governance-v8.schema.json` 或 `process-governance-v9.schema.json`；这些路径只作为技术兼容输入，不提供业务权威。共享语义入口为 `scripts/process-governance/v7-validator.js`。结构或配套模块缺失时，说明缺项，不猜测新字段。
- [V8 规则](v8-structure-rules.md)和[虚构示例](../assets/minimal-v8-example.json)仅供兼容参考，不作 V9 模板或业务依据。

## 本地校验

在仓库根目录使用 Node、3001 本机模块及配套结构和依赖。脚本沿用兼容名称，按文件的 `schema_version` 选择结构和语义校验。以下路径需替换为本次文件，其他选项见 `--help`。

```powershell
$validator = ".agents/skills/single-process-authoring/scripts/validate-process-v8.mjs"
node $validator "draft.json" --json
node $validator "draft.json" --json --expect-digest "本轮目标的同版本结构摘要"
node $validator --emit-template "new-template.json"
node $validator --promote "source-v7.json" "new-v8.json"
```

- 普通校验失败时退出码非零。使用 `--json` 时核对 `valid`、版本、摘要及错误详情。`--expect-digest` 不匹配或无法取摘要时，即使 `error_count` 为零也未通过。模块或规则缺失时说明缺项，不宣称通过。
- `--emit-template` 写入本机应用模块返回的空白模板，报告实际版本与对应摘要。使用前核对目标版本，空白骨架不保证满足业务必填项。
- `--promote` 仅将 V7 的 `schema_version` 改为 V8，保留 `migration.source_schema_version`。输出路径须为新文件。即使校验失败也可能已写出转换稿，须核对退出码与报告。文件存在不能证明迁移完成，仍需人工核对目标导入的规范化与差异。该命令不转换 V9。

## 摘要与跨批次比较

`schema_digest` 为本机同版本结构文件的 SHA-256，不能代表目标运行实例。跨批次比较实际结构摘要及受影响的语义规则内容，包括本机和未提交的变动。缺少任一批次的有效证据时，说明无法确认一致。

`app_commit_source` 标明应用提交来自环境配置还是回退的 Git HEAD。`rules_commit` 只记录 `docs/contracts` 与 `scripts/process-governance` 路径最近一次 Git 提交，不含被忽略或未提交的变更。两类提交号只作定位线索。

## 切换结构

切换结构时另存转换稿，比较新增字段、约束及目标实际接收能力，明确不能自动迁移的内容；不得静默删字段、清空迁移归档或输出有损降级文件。没有完整配套规则时只暂停依赖该版本的 JSON 改版，其他已授权工作继续。离线检查不代替目标实例验证或业务核对。
