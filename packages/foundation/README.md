# 应用公共基础库

本目录维护公共源文件。[同步脚本](../../scripts/sync-foundation.mjs)把选定模块复制至各应用的独立构建目录。修改源文件后在仓库根运行 `npm run sync:foundation`，用 `npm run sync:foundation -- --check` 复核副本。未安装本地 3088 时不创建该应用。

## 前端

| 文件 | 接入方式 |
| --- | --- |
| [tokens.css](tokens.css) | 颜色、状态、字号、字体、间距、边框与圆角集中声明。业务样式引用变量，优先复用已有令牌 |
| [components.css](components.css) | 页面先引入令牌再引入组件。壳层使用 ui-shell，导航使用 ui-nav，路径使用 ui-breadcrumb。面板和工具栏分别用 ui-panel、ui-toolbar。表单、输入、按钮、表格与对话框分别用 ui-form、ui-input、ui-button、ui-list、ui-dialog |
| [ui.js](ui.js) | mountShell 挂载菜单、面包屑和内容，navigate 按已验证角色过滤菜单。dialog 用原生弹窗。feedback 提供空状态或错误反馈，listPage 复用筛选栏、表格和空状态。文字按纯文本写入 |
| [list-view.ts](list-view.ts) | 严格类型的列表子视图示例。由调用方提供记录、允许的列、导航项、筛选值和事件。组件不加载私有数据，不能扩大服务端已授权的数据范围 |

新版门户、主数据、组织与员工、联合评审、PMO、订单核对、数据地图、字段职责评审共 8 个前端目录接收基础文件。分发了共享数据中台离线工作台时，还会同步该工作台的副本。门户更正页直接使用 8080 的同源基础文件。各工作台使用同一组表单、列表、弹窗和状态样式，不从共享组件推导访问权限。未分发可选模块时不创建对应业务目录。

在仓库根执行 `node --test scripts/verify-workbench-assets.mjs`。用临时回环和模拟的可见性授权核对门户更正页与专属资源，检查共享变量、数据中台离线工作台静态响应和只读限制。Edge 回归另见[更正模块](../../apps/infomat-portal/changes/README.md)及[离线工作台](../../apps/data-platform/README.md)。

[前端门禁](../../scripts/frontend-gate.mjs)按文件统计可识别的 body、nav、button、input、select、textarea、table、dialog 和 form 标签。HTML、JSX 和可静态识别的原生 DOM、React 及共享 element 调用都纳入。HTML、JSX 显式标为 hidden 的输入不计。标准类命中数除以可识别标签数不得低于 90%。JSX 条件分支须各自命中，零个可识别标签不报告为 100%。入口文件还需核对组件接入。通用函数、动态标签和运行时改类仍需通过实际渲染核对。该统计不衡量整站迁移比例，也不能替代手工交互验收。

## 服务端

[共享模块](shared-kernel.mjs)统一解析配置、验证短期签名和受众、核对角色、生成请求标识、输出结构化审计并封装对外错误。新请求按服务自己的受众校验。严禁从页面、任意角色请求头或旧账号权限推导授权。日志仅包含操作追踪所需字段，不记录请求体、断言、签名密钥和业务内容。当前使用者为 8080 和 9998。

[只读供数协议](source-read.schema.json)约束固定读取操作。[适配器](source-read.mjs)处理请求、结果和完整性核验。修改契约后先运行 `node scripts/generate-source-read.mjs`，再同步副本。消费者不得传入任意 SQL、目标库或任意地址。供数候选需独立授权，启用前检查 [9998 配置与回退方式](../../apps/order-reconciliation-service/README.md)。
