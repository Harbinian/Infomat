# AGENTS.md — PMO 数字化底座

## 真源边界

- 开发范围查[应用入口](../apps/README.md#应用入口)，开发目录位于仓库根下的 `apps/infomat-portal/portal-catalog.json`。门户通过 5173 进入 PMO。业务确认及交接查[职责分工](../apps/README.md#职责分工)。[计划适用范围](信息化项目_计划管控真源.md#计划记录与本地开发范围)保留原排程和旧职责口径，其中 `services.json` 仅作兼容清单。
- PMO 计划、资源、风险、阶段门和执行字段以 `信息化项目_计划管控真源.md` 为准。
- WBS 编号、父子层级和排序以 `信息化项目_WBS结构真源.md` 为准。
- 执行标准卡、检查清单、完成判定和证据要求以 `信息化项目_执行标准真源.md` 为准。
- 人员分配、例会把关机制、高压窗口和推进原则分别以 `信息化项目_工作平衡.md`、`信息化项目_工作开展原则.md` 为准。
- 部门主备岗、会议、行动项、调整、升级和完成确认以 `信息化项目_协同工作规则.md` 为准；当前人员名单以 `信息化项目_部门主备对接人名单.md` 为准。
- 本机 `信息化项目_协同工作规则_群通知.md` 是当时的发布副本，通知中的日期和安排只适用于该批次。现行要求查规则正文，人员查名单。
- `信息化项目_WBS增补记录.md` 按批次追加已授权调整的日期、稳定任务 ID、WBS 及字段前后值，保留历史批次。当前任务值查计划，层级查 WBS。
- `tasks.json`、`pmo-source-manifest.json`、`task-amendments.json` 及 `gantt-react/public/` 中的对应副本是六份生成消费文件，不手工维护。

## 数据更新流程

1. 在授权范围内修改对应的 Markdown 真源。
2. 在 `pmo/` 运行 `python build_pmo_task_data.py` 生成上述六份文件。
3. 回到仓库根目录运行 `node scripts/check-pmo-task-data.mjs`，只读核对来源、生成结果与消费副本。
4. 任务数、字段数或里程碑数量变化时，核对 Markdown 真源的实际增删。

两份 `tasks.json` 的唯一字段清单为 `build_pmo_task_data.py` 中的 `TASK_OUTPUT_FIELD_KEYS`。字段变化时同步生成逻辑、计划真源摘要、受影响的说明和 `../scripts/check-pmo-task-data.mjs`；不从任务样本的字段并集反推合同。

## 专项维护

- [甘特图与周会事项](gantt-react/AGENTS.md)区分服务端台账和浏览器本地记录。[交付物](deliverables/AGENTS.md)以 `deliverables/DLV-XXX-*.md` 为正本。
- [流程地图驾驶舱](procedure-management/AGENTS.md)只展示历史数据，页面维护不触发数据生成或同步。
- [组织数字化参与度模型](organization-dynamics/AGENTS.md)用于观察和沟通，不替代组织事实、项目计划或正式交付物。
