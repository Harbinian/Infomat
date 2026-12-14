<!-- architecture: {"id":"portal-governance","domains":["engineering","portal","orders","process","metadata","project","organization","master-data"],"events":["entry","integration","dependency","view","infrastructure"],"dependencies":["@eslint/js@10.0.1","ajv@8.20.0","eslint@10.17.0","globals@17.15.0","openapi-typescript@7.13.0","prettier@3.10.2","stylelint@17.16.0","typescript@5.9.3","typescript-eslint@8.75.0","mysql2@3.22.5"],"modules":[".","apps/infomat-portal","apps/mdm-platform","apps/organization-directory-service","apps/structured-output-service","apps/process-review-service","pmo/gantt-react","apps/order-reconciliation-service","apps/u8-stock-order-query","apps/data-map-service","apps/data-lineage-review-service","external/department-functions","external/code-map","packages/foundation","scripts","architecture",".github",".githooks"]} -->
# 工作门户治理与增量质量门禁

状态为 `Proposed`。

## 背景与范围

8080 已有 13 个入口。旧镜像持有目录副本，造成职责说明滞后。查询页和维护按钮共用导航，使用者容易把查询结果与批次维护混在一起。目标是收敛页面、保留办理边界并控制后续增量。

## 提议

沿用既有端口，把目录、动作和角色规则集中在 portal-catalog.json 中。服务按请求读取并校验，旧 services.json 仅供兼容工具消费。按任务整合主数据、行政人事、联合评审、PMO、地图和核对视图。工程入口要求可信角色。受控运维沿用同一门户监听，在独立来源前置验证身份，再按请求签发只适用 9998 的短期断言。9998 再核验角色、操作票据与恢复副本，查询入口无维护能力。存量域职责和兼容数据保持独立。配对目录候选的事务取舍见 [配对决策](paired-directory.md)。

## 影响与替代方案

目录更新按已核对的版本同步。先校验在用实例和工作区摘要，再备份、替换并复查接口，失败时验证恢复结果。现网应用尚未具备直达路径时，保留工作区路径并列明在用地址与菜单步骤，两种路径都纳入变更检查。组织目录、联合评审和项目看板的跨应用验证只在隔离环境使用模拟数据，核对检索、登录、角色和落点，不向运行中的业务应用写入。

每个应用自行维护一套目录、组件和权限辅助代码会继续产生差异。选择由根锁文件固定共享开发工具版本，分发基础库到各独立镜像上下文，门禁核对分发字节。ESLint、Stylelint、Prettier、TypeScript 及其配套解析和环境定义检查增量代码。OpenAPI 类型生成和 Ajv 独立校验器让浏览器无须联网加载验证库。已有更正控制模块的 mysql2 继续按其独立锁安装，不给门户导航增加数据库依赖。网关、门禁及上述工具不新增独立监听端口。

## 验证和回退

从仓库根执行 `npm run quality`，另按门户操作说明进行隔离桌面验证。确认目录摘要、动作落点、越权拒绝和恢复演练后再评估切换。回退保留原端口和数据卷，恢复已核对的目录、镜像和配置组合。维护授权异常时先封闭运维来源，保留已生成的恢复副本与审计记录，禁止退回无鉴权写入口。此记录不构成发布、角色授予或分支保护变更审批。
