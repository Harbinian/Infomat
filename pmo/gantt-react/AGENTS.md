# AGENTS.md — 甘特图 / PMO 周会看板

## 当前真源

页面读取 `public/tasks.json`，服务侧来源清单为 `public/pmo-source-manifest.json`。维护范围查 [PMO 真源边界](../AGENTS.md#真源边界)，历史 XLSX、MPP、CSV 不作为任务输入。

## 数据更新

任务与字段变化按[数据更新流程](../AGENTS.md#数据更新流程)维护。调整 `受控交付物编号` 与 `deliverableId` 的绑定后，重新生成并校验任务数据，按[交付物验证口径](../deliverables/AGENTS.md#验证口径)联查台账、延期交付物、上传写回和正本匹配。

## 开发命令

- 本目录的开发、构建和预览命令查[快速开始](README.md#快速开始)。开发默认使用 5174，门户通过 5173 访问本机容器。
- `src/` 和 `plugins/` 随镜像构建。更新运行镜像须另核授权、影响和回退方式，挂载项查 [compose.yaml](compose.yaml)。
- 流程地图和 ECharts 由 [Vite 静态路由](vite.config.js)提供，复用原文件。

## 交付物 dev 模式

`pmo/deliverables/DLV-XXX-*.md` 是交付物状态正本。dev 模式通过 Vite 插件读取和写回正本，上传原件、状态快照和运行历史默认进入仓库根目录下被忽略的 `artifacts/pmo/deliverables/`。

### 身份契约

交付物台账分两类行，编号规则不同，不要混用：

- **受控行**：`DLV-###` 编号只来自正本文件本身，不由任务投影生成。
- **计划投影行**：来自任务 `deliverable` 自由文本，用 `projectionKey`（`task:<编号>`）标识。它**会随任务增删变化，不得写入磁盘或跨会话引用**，也不占用 DLV 命名空间。

绑定只认显式锚点：任务侧 `受控交付物编号`，或正本 frontmatter 的 `normalizedWbs` / `taskId`。文本相似度只用于在对账中给建议（`suggestDeliverableBinding`），**不参与合并**。任务与交付物名称中的共同文字不能替代显式锚点。

### 行动项

受控交付物可作为行动项发布，状态存在正本 frontmatter 的 `action` 块。行动项状态（`action.state`）与交付物状态（`status`）是**两条独立的轴**，两轴由 `applyDeliverableCommand` 单一分派，不得互相写入。

规则校验实现在 `src/utils/deliverableWorkflow.js`，浏览器与服务端共用：6.2 接收回复、6.4 关闭需可核对依据、8.1 期限调整同意人。`action.assigneeDepartment` 按 `../信息化项目_部门主备对接人名单.md` 校验。变更 `src/utils/pmoRoster.js` 时核对名册及同意人与真源的一致性。

## 注意事项

- 不因 `../pmo-gantt-known-issues.md` 中记录的展示层误判修改 Markdown 真源。
- PMO 周会视图依赖 `tasks.json` 中的阶段门、关键路径、风险、交付物和执行管控字段。
- 本周交付物和 PMO 周会里的本周 A/B 交付物统一按例会周期计算：周四到下周三。
- 按《协同工作规则》6.1，开发和容器模式通过插件写入周会事项正本 `pmo/weekly-issues/ledger.json`。只记四要素（6.3），关闭需可核对依据（6.4），期限调整需同意人（8.1），逾期为派生状态（8.2）。
- 静态构建或插件不可用时，周会事项保存在按访问来源隔离的浏览器 `localStorage`。本地记录不能替代服务端台账或备份，清除浏览器数据会丢失。两种模式均不回写 PMO 计划。
