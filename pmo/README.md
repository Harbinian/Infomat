# PMO 数字化底座

计划数据核对使用仓库内的 `scripts/check-pmo-task-data.mjs`。本机专项按工作目录查 `.local-tests/commands.json`，核实脚本、依赖、写入范围和隔离条件。清单中的历史别名不代表当前 npm 命令。

[8080 工作门户](../apps/infomat-portal/README.md)通过 5173 打开 PMO 项目看板。看板提供甘特图和项目管控功能，另可查阅历史流程地图展示页。

按[PMO 入口](AGENTS.md)区分工作内容。维护代码、脚本或操作方式时同步受影响的说明。业务真源只按已确认的业务变更维护。

## 当前真源

任务数据从下列八份 Markdown 生成。历史 XLSX、MPP、CSV 供追溯，不作为任务输入。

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

[组织数字化参与度十六维分型模型](organization-dynamics/README.md)保留 Markdown 内容真源、可编辑 SVG 和 HTML 预览。横屏单页 PPT 仅有本机另存提示，需取得原件后再同步或验证。模型用于 PMO 观察与沟通，不能据此认定组织事实、计划状态或正式交付。

PNG由 `pmo/scripts/export-organization-dynamics-png.mjs` 生成到被忽略的 `artifacts/pmo/organization-dynamics/`，不作为仓库正本。

## 交付物运行产物

`pmo/deliverables/` 保存受控交付物正本 Markdown 和明确纳管的配套文件。开发服务中的上传原件、状态快照和运行历史不是 PMO 正本，默认写入仓库根目录下被忽略的 `artifacts/pmo/deliverables/`。

在 `pmo/gantt-react/` 下可用以下 PowerShell 示例指定运行产物目录。该设置不改变正本目录，写回测试须使用[隔离副本](deliverables/AGENTS.md#验证口径)。

```powershell
$env:PMO_DELIVERABLE_RUNTIME_DIR='E:\temp\infomat-pmo-deliverables'
npm run dev
```

保留上传原件、运行历史、在用快照及用途未明的文件。清理需另行核对授权和范围。不要把运行产物提交为源文件。

## 快速开始

### PMO 服务

开发和容器的依赖、命令、挂载与验证见[看板快速开始](gantt-react/README.md#快速开始)。开发默认使用 5174，门户通过 5173 访问看板。

[周会事项](weekly-issues/README.md)在插件可用时使用文件台账。静态页或插件不可用时使用浏览器本地存储。访问空台账前先核对当前来源是否有待迁入记录。

历史流程地图从看板入口或以下开发地址打开。

```text
http://localhost:5174/#/procedure-dashboard
```

原始页面仍保留在 `pmo/procedure-management/dashboard.html`，由 PMO 服务直接读取，不另维护副本。

## 当前计划补充基准

看板保留 2026-10-27 的计划记录及 516 个 WBS 节点。虚拟桌面、仿真平台和旧版 3000 职责按[计划适用范围](信息化项目_计划管控真源.md#计划记录与本地开发范围)追溯。本地开发查[应用入口](../apps/README.md#应用入口)，计划中引用的 `services.json` 只作兼容清单。

原日历排程、资源、前置及受控交付物绑定按原计划查阅。新增要求需核实现状和剩余工作，不能从日期或数据生成结果认定完成、启用或验收。

## 更新任务数据

按[真源边界](AGENTS.md#真源边界)选择获准调整的文件。调整任务时保留稳定 ID，涉及增补按批次追加变化记录。确认来源后在 `pmo/` 运行生成器。

```bash
python build_pmo_task_data.py
```

脚本会同时写入：

| 输出 | 用途 |
|------|------|
| `pmo/tasks.json` | PMO 根目录任务数据，供本机核对及其他消费者读取 |
| `pmo/gantt-react/public/tasks.json` | React 应用实际读取的数据 |
| `pmo/pmo-source-manifest.json` | PMO 真源清单 |
| `pmo/gantt-react/public/pmo-source-manifest.json` | React 服务可读取的真源清单 |
| `pmo/task-amendments.json` | 按批次生成的WBS增补前后对照 |
| `pmo/gantt-react/public/task-amendments.json` | React增补标签、筛选与详情对照数据 |

生成后从仓库根运行 `node scripts/check-pmo-task-data.mjs`，只读复核来源摘要、任务与增补数据、消费副本及关键排期。数量或字段变化须回到已授权调整及[数据更新流程](AGENTS.md#数据更新流程)核对。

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

先核对控制台日志的来源、调用栈及复现条件，再区分浏览器扩展、开发工具提示和应用缺陷。

本机 `pmo-gantt-known-issues.md` 记录 2026-06-05 的诊断现象。当前判断见[看板说明](gantt-react/README.md#console-口径)与 `gantt-react/src/utils/dateUtils.js`，不能按旧误判清单修改当前真源。

## 目录结构

以下列出主要路径。历史归档、旧问题记录、方案、评审记录、群通知和 PPT 另存提示仅本机保留。

```text
pmo/
├── AGENTS.md
├── README.md
├── deliverables/
├── weekly-issues/
├── procedure-management/
│   ├── README.md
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
│   ├── public/task-amendments.json
│   ├── public/pmo-source-manifest.json
│   └── src/
├── archive/
│   └── page-snapshots/
├── tasks.json
├── task-amendments.json
├── pmo-source-manifest.json
├── build_pmo_task_data.py
├── pmo-gantt-known-issues.md
├── PMO项目计划管控体系建设方案_V1.md
├── WBS评审记录_V1.md
├── 信息化项目_计划管控真源.md
├── 信息化项目_WBS结构真源.md
├── 信息化项目_执行标准真源.md
├── 信息化项目_WBS增补记录.md
├── 信息化项目_工作平衡.md
├── 信息化项目_工作开展原则.md
├── 信息化项目_协同工作规则.md
├── 信息化项目_部门主备对接人名单.md
└── 信息化项目_协同工作规则_群通知.md
```
