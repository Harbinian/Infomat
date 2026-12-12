# AGENTS.md — PMO 数字化底座

测试脚本及辅助历史资料仅保留在维护者本机，不随 Git 分发；公开包不提供对应测试命令。本地验证须使用已有工具或明确取得的测试材料，并遵守隔离、权限和验收边界。


`pmo/` 目录包含昌兴复材项目管理办公室（PMO）数字化底座，含流程地图驾驶舱、React 甘特图 / PMO 看板、周会事项台账和交付物工作台。

根目录 `AGENTS.md` 和 `CODEX.md` 仍然有效。本文件只补充 PMO 目录内的维护规则。

## 真源边界

- 本地开发范围以[8080 门户目录](../apps/infomat-portal/services.json)和根 [AGENTS.md](../AGENTS.md) 中已确认的应用职责为准。门户的 PMO 入口为 5173。PMO 计划、执行标准及历史交付物用于核对项目记录；涉及已放弃的 VDI、HPC 和已调整的 3000 职责时，按[计划适用范围](信息化项目_计划管控真源.md#计划记录与本地开发范围)判读。
- PMO 计划、资源、风险、阶段门和执行字段以 `信息化项目_计划管控真源.md` 为准。
- WBS 编号、父子层级和排序以 `信息化项目_WBS结构真源.md` 为准。
- 执行标准卡、检查清单、完成判定和证据要求以 `信息化项目_执行标准真源.md` 为准。
- 人员分配、例会把关机制、高压窗口和推进原则分别以 `信息化项目_工作平衡.md`、`信息化项目_工作开展原则.md` 为准。
- 部门主备岗、会议、行动项、调整、升级和完成确认以 `信息化项目_协同工作规则.md` 为准；当前人员名单以 `信息化项目_部门主备对接人名单.md` 为准。
- `信息化项目_协同工作规则_群通知.md` 是信息化工作群发布副本，不替代规则正文或人员名单。
- `信息化项目_WBS增补记录.md` 维护增补任务及原任务字段调整；不改写原计划与 WBS 记录。
- `tasks.json`、`pmo-source-manifest.json`、`task-amendments.json` 及 `gantt-react/public/` 中的对应副本是六份生成消费文件，不手工维护。

## 数据更新流程

1. 先修改对应 Markdown 真源。
2. 在 `pmo/` 下运行：

```powershell
python build_pmo_task_data.py
```

3. 回到仓库根目录运行：

```powershell
node scripts/check-pmo-task-data.mjs
```

4. 如任务数、字段数或里程碑数量变化，先核对 Markdown 真源是否确实发生增删。

两份 `tasks.json` 的唯一字段清单为 `build_pmo_task_data.py` 中的 `TASK_OUTPUT_FIELD_KEYS`。字段变化时同步生成逻辑、计划真源摘要、受影响的说明和 `../scripts/check-pmo-task-data.mjs`；不从任务样本的字段并集反推合同。

## 流程地图驾驶舱

- 主文件是 `procedure-management/dashboard.html`。
- 该页面是历史展示副本，旧消费链由parser读取`docs/`资料；当前治理依据回到外部原始材料及明确业务确认，不因页面维护自动运行生成或同步。
- 修改页面样式或交互前先读 `procedure-management/AGENTS.md`。

## 甘特图 / PMO 看板

- 主应用在 `gantt-react/`，使用 React + Vite。
- 开发模式默认访问 `http://localhost:5174`。
- 修改应用前先读 `gantt-react/AGENTS.md` 和 `gantt-react/README.md`。
- “周会事项”在dev/容器中通过插件写入 `pmo/weekly-issues/ledger.json` 文件正本；静态构建或插件不可用时显示浏览器本地模式。两种模式均不回写PMO计划Markdown，不能把本地模式当作服务端台账备份。
- 交付物状态正本在 `pmo/deliverables/DLV-XXX-*.md`，dev 模式运行产物默认写入被忽略的 `artifacts/pmo/deliverables/`。

## 组织数字化参与度模型

- 模型内容真源和可视资产在 `organization-dynamics/`。
- 修改前先读 `organization-dynamics/AGENTS.md`；该模型不替代组织事实、PMO 计划真源或正式 DLV 交付物。
- PNG 只输出到被忽略的 `artifacts/pmo/organization-dynamics/`。

## 文档同步

只在行为、合同、命令或维护边界变化时更新承载该信息的说明，按根 `AGENTS.md` 和 `CODEX.md` 选择；不要求改写仍准确的文档。
