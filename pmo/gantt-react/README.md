# 数字化底座项目 PMO 管控看板

局域网用户从 [8080 工作门户](http://192.168.19.199:8080/) 登录。原业务端口仅供 Docker 内部转发，原有端口发布示例只适用于隔离运行或历史版本。部署前查[统一访问与回退](../../apps/infomat-portal/PRIVATE-ACCESS.md)。

本机具备 `verify-workspace.mjs` 且已安装仓库根和本目录的锁定依赖时，在仓库根运行 `node pmo/gantt-react/verify-workspace.mjs`。脚本核对旧链接与快捷入口，用合成任务检查甘特图两侧行序、同号任务、父级折叠和清单计数。脚本还用合成数据渲染交付物台账、本周交付物和延期交付物组件，检查受控正本与任务投影的显示范围。检查还在本机随机回环端口加载两个 Vite 插件，验证原文下载、快照、凭证缺失时的拒绝、部门范围、周会状态、历史和并发冲突。只在 `artifacts/pmo-workspace/` 新建合成台账，不发送通知。具备配套契约工具与输入并获准生成客户端时，从仓库根运行 `node scripts/check-app-contracts.mjs --generate` 后，可给检查命令加 `--contracts`，一并核对交付、周会和里程碑演练的 38 个操作与 46 种响应组合。演练代理只使用本次临时目录下的合成数据库，正式结算关闭。

本机专项按所属 `package` 查仓库根 `.local-tests/commands.json`。新检出先核对脚本、锁文件、依赖和隔离条件。缺少未分发的工具时记录未执行项，不能把清单中的别名当成 npm 命令。

基于 React + Vite 的交付物驱动项目管控看板，从甘特图升级为 PMO 周会可用工具。

8080 门户通过 5173 打开本看板。甘特图和 PMO 页在标题下显示计划的适用范围。说明来自[计划管控真源](../信息化项目_计划管控真源.md#计划记录与本地开发范围)，由数据生成器写入 `pmo-source-manifest.json` 的 `planScopeNote`。历史任务继续按原排程展示。

修改本应用前先读 `AGENTS.md`。涉及代码、插件、数据字段、前端行为、启动命令或测试命令变化时，必须同步更新本 README 或 `AGENTS.md`。

## 快速开始

在 `pmo/gantt-react/` 按目标选择命令。先核对依赖与锁文件，避免覆盖在用目录。

| 命令 | 用途与条件 |
|---|---|
| `npm run dev` | 启动带读写插件的开发服务，启动前核对[正本目录及扫描副作用](../deliverables/README.md#扫描与正本) |
| `npm run build` | 将静态产物写入 `dist/`，确认目标可替换后执行 |
| `npm run preview` | 预览已有静态构建，不提供开发插件的文件写回能力 |

开发服务默认监听 `0.0.0.0:5174`，仅在受信任的网络使用。本机可访问 `http://localhost:5174`，需另核对页面和任务数据。

## 本机 Docker 部署（5173）

[compose.yaml](compose.yaml) 定义默认镜像和挂载项。启动已有镜像使用 `up -d --no-build`。实际运行版本须核对目标容器。

「更多」中的「里程碑考核（演练）」及`/project-rewards/`打开合成数据工具，支持独立成果、计划分工、截止时点评分、实际贡献及验收、批准的事件及资格、异议、演练审批和版本化结算。奖金按已验收贡献分配，不采用均分或承接系数；调出积分保留分母，PMO取全部有效非PMO角色平均分再扣本人责任，每角色向下取整到分。健康元数据为`/project-rewards/api/deployment`，返回计算版本和规则确认状态，`formalSettlementEnabled`固定为`false`。独立演练库挂载在`artifacts/pmo/project-rewards-demo/`，不连接正式数据库或写入员工目录；演练审批不构成正式审批和真实支付。

`Dockerfile.rewards` 供指定基镜像的奖励工具增量构建使用，`Dockerfile` 用于完整构建。回退时按发布记录恢复原镜像并重建 PMO 容器，保留期间的数据目录。

容器保留 Vite 服务及交付物插件，因此读取、上传、状态写回和行动项发布仍可使用。它是原有内部开发服务的容器化运行方式，不是带登录鉴权的生产发布服务。只在受信任的内网使用，不对公网开放。

`src/` 和 `plugins/` 由 `Dockerfile` 复制进镜像，修改宿主机源码不会自动更新容器。仅在获准更新 5173 且已核对影响和回退方式后，设置新的 `$env:PMO_IMAGE_TAG`，保留原镜像和数据目录，再从仓库根目录构建镜像并重建容器。

```powershell
docker compose -f pmo/gantt-react/compose.yaml build
docker compose -f pmo/gantt-react/compose.yaml up -d --no-build
```

默认基镜像为 `node:24-bookworm-slim`。本机无法拉取 Docker Hub 镜像时，可复用已存在且验证过的本地 Node 24 镜像：先设置 `$env:PMO_NODE_IMAGE='infomat-node:24.21.0'`，再运行构建命令。镜像必须事先存在；该名称不是公共镜像。

容器名为 `infomat-pmo-5173`，监听 `0.0.0.0:5173`，使用非 root 用户、只读根文件系统和临时 Vite 缓存。Compose将`pmo/deliverables/`、`pmo/weekly-issues/`、`artifacts/pmo/deliverables/`及`artifacts/pmo/project-rewards-demo/`挂载为四个可写目录，分别保存交付物正本、周会事项文件正本、上传/历史产物及合成考核演练；重建容器不会删除这些宿主机文件。`public/`、`信息化项目_部门主备对接人名单.md`、流程地图和ECharts从原路径只读挂载。任务数据更新后刷新并核对页面与挂载内容。

名册是发布行动项的责任部门来源。读取失败或没有可用记录时，先核对挂载文件与 `GET /api/pmo/deliverables/roster`。名册更新无需构建新镜像，单文件挂载未反映替换时按目标授权重新挂载并复核。

构建上下文采用白名单，不包含`.env`、无关应用或交付物正本。更新前应备份上述四个可写目录；回退软件不会自动回退期间发生的数据修改。dev/容器中的周会事项写入`pmo/weekly-issues/ledger.json`；静态构建或插件不可用时降级为浏览器`localStorage`，页面标明模式。浏览器数据按访问来源隔离，不能替代文件正本备份。

`scripts/smoke-docker.mjs` 只读检查首页、前端模块、任务及清单文件摘要、流程地图、ECharts、交付物列表和详情，不写入业务数据。候选容器的写回测试必须使用隔离交付物目录。

恢复宿主机运行时，先执行 `docker compose -f pmo/gantt-react/compose.yaml down` 释放5173，再进入 `pmo/gantt-react` 执行 `npm.cmd run dev -- --host 0.0.0.0 --port 5173 --strictPort`。不要同时启动两份服务写入同一交付物目录。

当前锁文件中的工作簿解析依赖是 `xlsx@0.18.5`。既有 npm 审计记录提示高风险，容器隔离不能消除该风险。仅处理可信文件，最新修复情况须另核对。

## 数据来源

`public/tasks.json` 由 `pmo/build_pmo_task_data.py` 读取八份PMO来源生成，以计划管控Markdown为任务主体，其余七份共同提供WBS、执行标准、协同信息和增补记录，并登记在source manifest中。页面实际读取 `public/tasks.json`，同时保留 `pmo/tasks.json` 作为同批生成的根目录副本。

### WBS增补标记与前后对照

增补身份以`pmo/信息化项目_WBS增补记录.md`中的批次日期、稳定任务ID和WBS为依据；当前任务值仍由计划管控真源维护。生成器另产出两份`task-amendments.json`，并在来源清单登记摘要；原任务JSON仍为43字段，不加入进度或完成状态。

甘特图与任务清单显示`10/27增补`或摘要调整标签，未直接修改的父级按去重叶任务显示`含n项增补`。可切换全部任务与仅看本次增补、开关行底强调；甘特筛选保留父级上下文以保持两侧行对齐。时间条颜色、位置、长度和风险标记保持原有含义，增补使用独立靛紫色标识。

任务名称可打开详情，顶部展示新增要求、补充内容及可展开的调整前对照。增补数据缺失或身份不匹配时，页面提示增补记录不可用并显示完整任务，避免将缺数据误作无任务。多批次时可选择批次，历史前后记录保留；本批次的标记不表示任务已完成。

修改增补源后仍运行原生成入口，六份输出为两份任务JSON、两份来源清单和两份增补JSON。验证：`node pmo/scripts/smoke-task-amendments.mjs`、`python pmo/scripts/test_task_amendments.py`及 `node scripts/check-pmo-task-data.mjs`，均从仓库根目录执行。桌面界面以Edge100%、1699×828 CSS像素检查，不执行窄屏适配或测试。

当前任务数为 516，每条任务固定输出43个顶层字段。字段数由`pmo/build_pmo_task_data.py`中的唯一输出字段清单计算，并由生成器逐行检查，不从真源摘要手工复制。生成脚本会保留基础甘特字段，并附带阶段门、关键路径控制、H5 重点展示、合同/付款控制口径、执行标准缺口分桶和优先级队列等执行管控字段。

任务清单中的“责任人”由前端按 `pmo/信息化项目_工作平衡.md` 的工作组负责人口径派生，不回写 `public/tasks.json`。

任务真源中的 `受控交付物编号` 会生成 `deliverableId`，用于把计划任务显式绑定到 `pmo/deliverables/DLV-XXX-*.md` 正本。

交付物台账分两类行，编号规则不同：

- **受控行**：`DLV-###` 编号只来自正本文件本身，不由任务投影生成。绑定的唯一依据是显式锚点 —— 任务侧 `受控交付物编号`，或正本 frontmatter 的 `normalizedWbs` / `taskId`。两侧都声明且指向不同任务时报告冲突，不静默择一。
- **计划投影行**：来自任务 `deliverable` 自由文本，用 `projectionKey`（`task:<编号>`）标识，不占用 `DLV` 命名空间、不持久化、不可发布行动项。它们显示在台账的「计划候选池」子页签，经「提升为受控」后才会分配编号并创建正本。

历史实现的 `DLV-${counter++}` 顺序发号已删除：counter 无条件递增会让影子编号与正本编号空间重叠，曾导致 `DLV-006`、`DLV-007` 正本在台账上不可见、`DLV-179` 被内容无关的任务顶替。

服务侧同步读取/提供 `public/pmo-source-manifest.json`，用于标识当前 PMO 真源组合：

| 真源 | 作用 |
|---|---|
| `pmo/信息化项目_计划管控真源.md` | 计划、资源、风险、阶段门和执行字段 |
| `pmo/信息化项目_WBS结构真源.md` | WBS 编号、父子层级和排序 |
| `pmo/信息化项目_工作平衡.md` | 人员分配、例会把关机制和高压窗口 |
| `pmo/信息化项目_工作开展原则.md` | PMO 推进原则、协同边界和闭环规则 |
| `pmo/信息化项目_协同工作规则.md` | 部门主备岗、行动项、期限调整和完成确认规则 |
| `pmo/信息化项目_部门主备对接人名单.md` | 部门负责人、主对接人和备岗名单 |
| `pmo/信息化项目_执行标准真源.md` | 执行标准卡、检查清单、完成判定和证据要求 |
| `pmo/信息化项目_WBS增补记录.md` | 增补批次、稳定任务身份与字段前后记录 |

### 替换新任务数据

按 [PMO 真源边界](../AGENTS.md#真源边界)确定维护文件，完成[生成与只读校验](../AGENTS.md#数据更新流程)后刷新页面，核对受影响的任务和层级。

## 交付物文件系统(dev 模式)

`pmo/deliverables/DLV-XXX-*.md` 是交付物状态正本。frontmatter 包含状态、责任、审批历史和凭证信息,正文末尾有系统维护的 `## 变更记录` 表。

`public/deliverable-status.json` 及其覆盖层逻辑已停用（重构前的过渡兜底，当前内容为空数组）。台账数据只来自正本文件与任务投影。

### HTTP 端点

台账与名册：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/pmo/deliverables` | 受控交付物摘要列表 |
| GET | `/api/pmo/deliverables/ledger` | 台账索引原始数据（受控记录 + 扫描错误 + 建议编号） |
| GET | `/api/pmo/deliverables/roster` | 责任部门名册（解析自《信息化项目部门主备对接人名单》） |
| POST | `/api/pmo/deliverables` | 提升为受控：新建正本骨架（编号已占用返回 409） |

正本读写：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/pmo/deliverables/:id` | 详情（frontmatter + 正文） |
| GET | `/api/pmo/deliverables/:id/raw` | 正本 Markdown 原文 |
| PUT | `/api/pmo/deliverables/:id` | 按 `If-Match` 核对修改时间。省略 `action` 或 `workflowHistory` 时保留正本对应内容。传入的历史截短或改写已有记录时返回 409，重新读取正本后再保存 |
| POST | `/api/pmo/deliverables/:id/upload` | 上传凭证（.md / .docx / .xlsx） |

行动项：

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/pmo/deliverables/:id/publish` | 发布行动项（责任部门须在名册内；已发布未关闭时拒绝重复发布） |
| POST | `/api/pmo/deliverables/:id/acknowledge` | 登记已接收（规则 6.2） |
| POST | `/api/pmo/deliverables/:id/submit-result` | 登记办理结果或材料位置 |
| POST | `/api/pmo/deliverables/:id/close` | 确认关闭（规则 6.4：无结果且无凭证时拒绝） |
| POST | `/api/pmo/deliverables/:id/reopen` | 重新开启 |
| POST | `/api/pmo/deliverables/:id/due-date` | 期限调整（规则 8.1：须由指定同意人确认） |
| POST | `/api/pmo/deliverables/publish-text` | 发布文本归档留痕 |

`/transition` 端点保留，与上述行动项端点共用同一分派器，状态迁移与行动项事件都可通过它提交。

启动与重新扫描按[正本扫描说明](../deliverables/README.md#扫描与正本)检查。扫描错误由 `GET /api/pmo/deliverables/ledger` 上报。同号文件全部跳过，相关详情、写回、状态流转和上传请求返回 409。核对文件身份及副本用途，不自动删移任何材料。

### 交付物 frontmatter 的可选 `action` 块

交付物被发布为行动项后，frontmatter 才出现 `action` 块；未发布的正本不含该块，因此既有正本无需任何改动：

```yaml
action:
  assigneeDepartment: MDM工作组   # 规则 6.3 责任部门，取自部门名册
  dueDate: '2026-10-15'           # 规则 6.3 截止时间（独立于 plannedFinish）
  state: 待接收                    # 待接收 / 已接收 / 已提交待确认 / 已关闭
  publishedAt: '2026-09-24T02:00:00.000Z'
  publishedBy: 张广懿
  ackDueDate: '2026-09-25'        # 规则 6.2：publishedAt + 1 个工作日
  acknowledgedAt: ''
  acknowledgedBy: ''
  resultNote: ''
  closedAt: ''
  closedBy: ''
  closureNote: ''
  criteriaSource: task            # task 时完成判定取自绑定任务，不落盘
  criteria: ''
  evidenceRequirement: ''
```

行动项状态（`action.state`）与交付物状态（`status`）是两条独立的轴：前者表达行动项的承接与关闭，后者表达交付物自身的编制与评审进度。逾期不是状态，而是由 `dueDate < 今天 && state !== '已关闭'` 派生的徽标。

计划任务 WBS 4.7.1 已通过 `deliverableId` 绑定 `DLV-179`。`DLV-006`、`DLV-007` 当前无显式计划锚点。调整绑定须取得 PMO 确认并核对当批计划与正本，不从编号或标题推断。

### 测试

任务与来源一致性从仓库根运行 `node scripts/check-pmo-task-data.mjs`；页面交互专项查 `.local-tests/commands.json`。交付物专项按[验证口径](../deliverables/AGENTS.md#验证口径)核对写入及清理路径，使用隔离副本。

## Console 口径

- 遇到 `Slow network is detected`、`Fallback font` 或 `A listener indicated an asynchronous response` 时，核对触发资源与调用栈后再区分浏览器扩展和应用异常。
- `Download the React DevTools` 是 React 开发提示，生产构建不输出。
- `analyzeTasks()` 的甘特图诊断仅在 Vite 开发模式运行，生产构建已静默。
- 本机 `../pmo-gantt-known-issues.md` 保留 2026-06-05 的三条历史误判。当前 [isMilestoneTask](src/utils/dateUtils.js) 按里程碑标记、类型、完整零工作日工期及任务名判断。`10工作日` 不再命中零工期规则，名称匹配仍可能标记有子任务的父级。以当批任务和实际判断复核，不按历史数量或启发式结果改写真源。

## 功能视图

门户动作路径由 Vite 的单页入口承接。部署静态构建时，须将这三个前端路径回退到本应用的 `index.html`。原有 `#/gantt`、`#/pmo` 和 `#/procedure-dashboard` 链接继续有效。

| 入口 | 可办理的工作 |
|---|---|
| `/tasks` 任务工作区 | 甘特图和任务清单共用任务筛选、搜索和增补批次。筛选普通任务、执行标准缺口或本次增补时，任务树和时间条按相同行序保留上级任务，同步收起和展开。清单只列出并统计匹配任务。可用「重置筛选」恢复全部任务。 |
| `/weekly-meeting` 周会事项 | 直接登记并跟踪事项。「PMO 周会」仍按观察日期汇总重点交付物、阶段门和风险。 |
| `/deliverables` 交付跟踪 | 默认查看本周交付物，可切换到延期交付物或交付物台账。本周和延期视图包含各等级的受控交付物与计划候选。台账分列受控交付物和计划候选池，原有证据与办理权限不变。 |

「更多」收纳流程地图历史参考和里程碑考核演练。流程地图是历史展示副本，当前职责和流程仍以业务确认为准。里程碑考核仅在挂载演练插件的开发或容器模式开放。具备本机测试脚本时，在本目录运行 `node --test scripts/workspace-routes.test.mjs` 核对本机入口与旧链接。

| 视图 | 说明 |
|------|------|
| 全部任务 | 甘特图 + 任务树 (收起 WBS 时进度条联动隐藏) |
| 任务清单 | 在任务工作区按 WBS 排序查看责任部门和责任人，支持类型、里程碑、风险和执行标准筛选 |
| 交付物台账 | 受控交付物表格（等级/类型/部门/月份/状态筛选）；「计划候选池」子页签列出未纳管的计划投影行，可提升为受控 |
| 阶段门 | 8个阶段门卡片，区分已满足/疑似匹配/缺失 |
| 标准治理 | 执行标准覆盖率快照、缺口分桶和高风险缺标准优先队列 |
| 周会事项 | PMO 行动台账：行动项、风险、问题、变更和责任池事项；登记落盘到 `pmo/weekly-issues/ledger.json` |
| 本周交付物 | 基于 PMO 观察日期的周四至下周三到期交付物 |
| 延期交付物 | 已延期交付物和分级建议动作 |
| PMO周会 | 周四至下周三 A/B、延期A/B、阶段门缺失、高风险任务四块视图 |

## 周会事项台账

“周会事项”页签是《信息化项目协同工作规则》6.1 所说的 **PMO 行动台账**，页面固定五类去向：行动项台账、风险台账、问题台账、变更台账和责任池，每类都显示关闭标准。

页面徽标区分「文件正本」和「仅本地」。[文件台账](../weekly-issues/README.md)默认写入 `pmo/weekly-issues/ledger.json`，首次写入时创建。插件保存文件不会自动提交 Git。静态构建或读取插件失败时使用按访问来源隔离的 `localStorage`，清除浏览器数据会丢失本地记录。

文件模式下由服务端执行以下字段校验。界面提示、校验结果和群内实际决定分别核对。

- **6.4** 关闭需具备结果、材料位置、记录或明确结论，由「登记结果」或关闭结论承载；两者皆空时拒绝关闭。
- **8.1** 期限调整须取得规定人员的明确同意。代码检查同意人非空，实际决定需另行核对。
- **8.2** 截止日期早于今天且尚未关闭时，页面显示逾期徽标。原截止时间保留在事项历史中。PMO 按规则在下一个工作日标记并说明逾期，调整不追溯消除既有逾期事实。

每行提供「复制发布文本」，复制不会发送消息。加载周会事项时，若文件台账为空，页面会将当前访问来源下有标题的本地事项逐条写入。核对或测试前先隔离浏览器来源与文件目录，中途失败时核对已写入范围。

### 周会事项端点

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/pmo/weekly-issues` | 台账全量（含 `mtime` 供乐观锁） |
| POST | `/api/pmo/weekly-issues` | 登记事项（标题必填） |
| PUT | `/api/pmo/weekly-issues/:id` | 更新事项（`If-Match` 乐观锁；规则校验失败返回 422） |

## 阶段门规则

阶段门使用三层匹配：

1. 精确关键词包含，计入已满足。
2. 同 WBS 主线疑似匹配，计入疑似。
3. 别名表疑似匹配，计入疑似。

阶段门风险会随 PMO 观察日期变化重新计算。
