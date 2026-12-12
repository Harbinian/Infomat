# PMO 数字化底座

测试脚本及夹具仅留本机，不随 Git 分发。原命令在仓库根 `.local-tests/commands.json` 按所属 `package` 查询；先核对脚本、依赖和隔离条件，再直接调用。该清单不代表当前 npm 入口；新检出缺少工具时记录未执行项。

[8080 工作门户](../apps/infomat-portal/README.md)通过 5173 打开 PMO 项目看板。看板提供甘特图和项目管控功能，另可查阅历史流程地图展示页。

修改 PMO 目录内代码、脚本、页面、数据生成逻辑或交付物工作流前先读 `AGENTS.md`。相关行为变化必须同步更新 README、目录 `AGENTS.md` 或 PMO 真源说明。

## 当前真源

甘特图和 PMO 看板任务数据已切换为 Markdown 真源。历史 XLSX / MPP / CSV 任务导入文件已废弃，不再保留或读取。

| 项目 | 当前口径 |
|------|----------|
| 计划管控真源 | `pmo/信息化项目_计划管控真源.md` |
| WBS结构真源 | `pmo/信息化项目_WBS结构真源.md` |
| 执行标准真源 | `pmo/信息化项目_执行标准真源.md` |
| WBS增补记录 | `pmo/信息化项目_WBS增补记录.md`，维护日期、任务身份和字段前后记录；当前任务值仍以计划管控真源为准 |
| 工作平衡 | `pmo/信息化项目_工作平衡.md` |
| 工作开展原则 | `pmo/信息化项目_工作开展原则.md` |
| 协同工作规则 | `pmo/信息化项目_协同工作规则.md` |
| 部门主备对接人名单 | `pmo/信息化项目_部门主备对接人名单.md` |
| 任务数 | 516 |
| 字段数 | 43 |
| 项目周期 | 2026-06-16 至 2028-02-22 |
| 里程碑数量 | 47 |
| H5 重点展示任务 | 251 |
| 关键路径控制任务 | 112 |

`pmo-source-manifest.json` 会同步写入 `pmo/gantt-react/public/pmo-source-manifest.json`，供甘特图/PMO 看板服务识别当前真源组合。

## PMO 分析模型

`pmo/organization-dynamics/` 保存组织数字化参与度十六维分型模型的 Markdown 内容真源、可编辑 SVG、HTML 预览、16:9横屏单页PPT和使用说明。修改前先读该目录的 `AGENTS.md`。该模型用于 PMO 观察部门在结构化、透明化和责任明确化过程中的参与行为，并选择差异化治理策略；它不替代组织事实真源、PMO 计划真源或正式 DLV 交付物。

PNG由 `pmo/scripts/export-organization-dynamics-png.mjs` 生成到被忽略的 `artifacts/pmo/organization-dynamics/`，不作为仓库正本。

## 交付物运行产物

`pmo/deliverables/` 保存受控交付物正本 Markdown 和明确纳管的配套文件。开发服务中的上传原件、状态快照和运行历史不是 PMO 正本，默认写入仓库根目录下被忽略的 `artifacts/pmo/deliverables/`。

如需临时改运行产物位置，可在启动 `pmo/gantt-react` 前设置：

```powershell
$env:PMO_DELIVERABLE_RUNTIME_DIR='E:\temp\infomat-pmo-deliverables'
npm run dev
```

`artifacts/pmo/deliverables/` 可在烟测或本地调试后清理；不要把其中的上传原件、截图或历史快照提交为源文件。

## 快速开始

### PMO 服务

```bash
cd pmo/gantt-react
npm install
npm run dev
```

开发模式默认访问 `http://localhost:5174`，顶部可在“甘特图 / PMO看板 / 流程地图”之间切换。

PMO 看板内的“周会事项”页签是 PMO 行动台账，登记行动项、风险、问题、变更和责任池事项，数据写入 `pmo/weekly-issues/ledger.json` 正本并随仓库版本管理。规则校验（关闭依据、期限调整同意人）在服务端执行，见 `pmo/weekly-issues/README.md`。

流程地图驾驶舱的独立路由为：

```text
http://localhost:5174/#/procedure-dashboard
```

原始页面仍保留在 `pmo/procedure-management/dashboard.html`，由 PMO 服务直接读取，不另维护副本。

## 当前计划补充基准

看板使用 2026-10-27 的计划记录，共 516 个 WBS 节点。VDI 与 HPC 方案已放弃。涉及虚拟桌面、仿真平台和旧版 3000 职责的计划行按原计划查阅；本地开发使用[当前范围](信息化项目_计划管控真源.md#计划记录与本地开发范围)。

本次保留原日历排程、资源、前置及受控交付物绑定；新增要求从本次基准核实现状和剩余工作，不据原日期认定完成。实际启用、业务验收和后续排程分别取得证据后办理。重新生成数据只同步本地PMO消费文件，不执行服务发布或业务验收。

## 更新任务数据

1. 修改并保存 `pmo/信息化项目_计划管控真源.md`。
2. 如调整 WBS 编号、父子层级或排序，同步修改 `pmo/信息化项目_WBS结构真源.md`。
3. 如调整工作包人员分配、高压窗口或推进原则，同步修改 `pmo/信息化项目_工作平衡.md`、`pmo/信息化项目_工作开展原则.md`。
4. 如调整部门主备岗、会议、行动项、调整、升级或完成确认规则，修改 `pmo/信息化项目_协同工作规则.md`；仅调整主备岗人员时，只修改 `pmo/信息化项目_部门主备对接人名单.md`。
5. 在 `pmo/` 下运行：

```bash
python build_pmo_task_data.py
```

脚本会同时写入：

| 输出 | 用途 |
|------|------|
| `pmo/tasks.json` | PMO 根目录备份数据 |
| `pmo/gantt-react/public/tasks.json` | React 应用实际读取的数据 |
| `pmo/pmo-source-manifest.json` | PMO 真源清单 |
| `pmo/gantt-react/public/pmo-source-manifest.json` | React 服务可读取的真源清单 |
| `pmo/task-amendments.json` | 按批次生成的WBS增补前后对照 |
| `pmo/gantt-react/public/task-amendments.json` | React增补标签、筛选与详情对照数据 |

运行完成后应看到 `Wrote 516 tasks from 信息化项目_计划管控真源.md`。如任务数变化，应先确认 MD 真源是否确实发生增删。

可在仓库根目录运行以下命令，确认计划真源、WBS 真源、PMO 根目录备份数据与 React 应用实际读取数据的任务数量和日期一致，并检查集中休假后的关键排期节点：

任务与来源一致性从仓库根运行 `node scripts/check-pmo-task-data.mjs`；页面交互及交付物专项按 `.local-tests/commands.json` 选择本机脚本，并核对输入及副作用。

## 数据字段

`tasks.json`的每条任务固定输出43个顶层字段。生成器通过唯一的`TASK_OUTPUT_FIELD_KEYS`清单检查每条任务字段集合，并据此计算两份source manifest中的`fieldCount`；该数量不从真源摘要手工复制。

| 字段组 | 字段 |
|--------|------|
| 基础展示字段 | `id`、`wbs`、`name`、`type`、`duration`、`start`、`finish`、`predecessors`、`resources`、`department`、`vendor`、`reviewer`、`risk`、`milestone`、`deliverable`、`deliverableId`、`notes` |
| 执行管控字段 | `viewCategory`、`phaseGateNo`、`isCriticalControl`、`versionControlObject`、`changeLevel`、`integrationStartCondition`、`isH5Focus`、`phaseGateName`、`releaseRule`、`contractPaymentControl`、`h5DiagnosticRule`、`executionNote`、`milestoneOverrideReason` |
| 执行标准字段 | `executionStandardId`、`inputMaterialList`、`checklistId`、`completionCriteria`、`evidenceRequirements`、`standardGapFlag`、`standardDeferredReason` |
| 执行标准缺口治理字段 | `requiresExecutionStandard`、`standardsGapBucket`、`standardsGapReasons`、`standardsGapPriorityScore`、`suggestedStandardId`、`suggestedAction` |

任务真源可使用 `受控交付物编号` 指定 `deliverableId`。该字段用于把计划任务绑定到既定 `DLV-XXX-*.md` 正本，避免自动生成编号与已有受控交付物冲突；未填写时仅生成以 `projectionKey` 标识的计划投影，不分配 `DLV-*` 编号；转为受控交付物时才按现有提升流程分配编号。

## Console 与已知问题

Console 中来自 Chrome 扩展、React 开发提示的日志不作为代码缺陷处理。

甘特图诊断中的 3 个里程碑父级误判已记录在 `pmo-gantt-known-issues.md`。MD 真源对应 WBS 数据保持不因展示误判修改。

## 目录结构

```text
pmo/
├── AGENTS.md
├── README.md
├── procedure-management/
│   ├── dashboard.html
│   └── AGENTS.md
├── organization-dynamics/
│   ├── AGENTS.md
│   ├── README.md
│   ├── index.html
│   ├── 组织数字化参与度十六维分型模型.md
│   ├── 组织数字化参与度十六维分型模型.svg
│   └── 组织数字化参与度十六维分型模型_横屏单页.pptx.md
├── gantt-react/
│   ├── AGENTS.md
│   ├── README.md
│   ├── public/tasks.json
│   ├── public/pmo-source-manifest.json
│   └── src/
├── archive/
│   └── page-snapshots/
├── tasks.json
├── pmo-source-manifest.json
├── build_pmo_task_data.py
├── pmo-gantt-known-issues.md
├── PMO项目计划管控体系建设方案_V1.md
├── WBS评审记录_V1.md
├── 信息化项目_计划管控真源.md
├── 信息化项目_WBS结构真源.md
├── 信息化项目_执行标准真源.md
├── 信息化项目_工作平衡.md
├── 信息化项目_工作开展原则.md
├── 信息化项目_协同工作规则.md
├── 信息化项目_部门主备对接人名单.md
└── 信息化项目_协同工作规则_群通知.md
```
