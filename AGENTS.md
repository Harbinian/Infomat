# Infomat

## 当前阶段

本轮限本地及隔离验证。修改前核对 Git 状态，保护已有改动，禁止 `git reset`、`git clean`，未经授权不暂存、提交或推送。不读取、输出或提交 Secret。私有配置只核对路径、忽略状态和使用入口。连接正式库或生产库、权限变更、迁移、同步、真实通知及发布须有明确授权，并核准目标、影响与恢复条件。

业务依据为用户指定的外部原件、业务说明及明确确认。所有 `docs/` 内容均不作业务真源或治理依据，相反声明不适用。保留技术合同、兼容资产和旧数据。代码与测试不能决定职责或审批。跨应用职责、治理与交接查[职责分工](apps/README.md#职责分工)。

指定端口、服务或资产只操作该对象。运行结论须有目标健康或内容证据，区分已实现、已准备、已开启、已验收。界面仅做桌面 Edge 100%、1699×828 CSS 像素，禁止窄屏适配和测试。

## 任务路由

<!-- codex-context-routing:authoritative -->

- 主责明确时直接查目标目录的局部指令和现行说明。仅在归属不清或维护注册时按路径查 [DIRECTORY_OWNERSHIP.md](DIRECTORY_OWNERSHIP.md)。收纳查 [REPOSITORY_BOUNDARY.md](REPOSITORY_BOUNDARY.md)，派生链查 [MAINLINE_MAP.md](MAINLINE_MAP.md)。
- 开发目录用 `apps/infomat-portal/portal-catalog.json`，运行目录查 `/api/catalog`，兼容清单查 `/api/services`。结构、字段、权限或格式变化查应用兼容条款。跨资产实施、迁移或发布准备选读 [CODEX.md](CODEX.md)，新增集成查本机 `architecture/README.md`。运行查目标 README 和包命令。
- 术语变更同步本机 `docs/glossary.md`。工程技能配置见 [CLAUDE.md](CLAUDE.md#agent-skills)。项目技能见 [.agents/README.md](.agents/README.md)。
- 中文写作和审校默认由模型直接完成。只有用户在当前请求中明确点名要求使用 `technical-chinese-writer` 时，才按项目技能目录读取它，供补充思路。讨论技能、引用材料或其他技能提到它，都不算调用。仅在用户明确点名要求使用时读取本库 `humanizer-zh`。
