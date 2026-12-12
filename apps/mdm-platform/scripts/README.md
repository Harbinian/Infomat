# MDM 应用脚本说明

## 企业主数据运行与结构

从应用目录运行 `npm start`，通过 `/api/health` 识别服务及企业主数据版本，通过 `/api/ready` 核对依赖。Windows 部署副本由 `service:start`、`service:check`、`service:stop` 和 `service:restart` 管理。目标、权限与恢复条件见 [Docker 运行说明](../DOCKER.md)。

隔离空库使用 `npm run init:mysql`。已有身份和会话的隔离库使用 `npm run schema:enterprise -- --inspect` 检查，需要补充结构时按[应用说明](../README.md)运行 `--apply-isolated`。

正式 3000 的企业主数据结构使用 `manage-governance-deployment.js --component enterprise-master-data` 准备。`--inspect` 检查表结构、目录部署标识和现有账号授权摘要。`--apply` 使用同一目标及检查摘要，并核验正式停写依据、备份和独立恢复回执，再补齐缺失表，复核账号状态和原有角色权限。运行账号的表权限由部署步骤授予。正式部署与配对恢复方式见 [Docker 运行说明](../DOCKER.md#正式环境的-3000-和-3130)。

## 3130 组织人员目录

组织人员服务接管前可通过同一入口盘点源库。使用获准读取目录表、审计表和相关元数据的账号，显式传入 `MYSQL_HOST`、`MYSQL_PORT`、`MYSQL_DATABASE`、`MYSQL_USER`、`MYSQL_PASSWORD`。从应用目录执行：

```text
node scripts/manage-governance-deployment.js --component organization-directory --inspect --target <host:port/database> --server-uuid <服务器UUID> --deployment-id <本次部署UUID>
```

输出包含六张源表的结构摘要及行数、组织与人员目录的外键和关联视图、触发器，以及组织和人员发布历史及关联审计的计数。MySQL 按查询账号的权限显示元数据，验证依赖是否完整时须用获准查看相关对象的盘点账号。`applicable` 表示已读取的源表检查通过。盘点和执行可用 `--directory-database` 明确绑定目标目录库。

`--apply` 需要指定目录库、当前盘点摘要、正式授权、停写依据，以及完整备份和独立恢复凭证。`--revert` 使用同一部署编号、源库、目录库及恢复凭证，并要求重新停写。目录表回移后，切换以来的发布及审计仍由原 MDM 库保留。命令负责数据库结构阶段，容器、连接账号和有效 SQL 授权应按[部署说明](../DOCKER.md)核对。

有已确认的首批维护名单时，可追加 `--maintainer-employee-nos <逗号分隔的六位工号>`。该项只核对名单内人员的在职和部门状态、MDM 账号状态、登录名与工号的匹配和占用、首次改密状态及当前目录授权。目录写权限与账号启用状态分别显示，均须核对。结果包含内部工号，仅用于受控维护核对。

## 构建与验证选择

在应用目录运行 `npm run build:frontend` 构建页面。验证候选时可从 `frontend/` 执行 `npm run build -- --outDir <全新输出目录>`。桌面检查采用 Edge 100%、1699 × 828 CSS 像素。

本机命令见 `.local-tests/commands.json`。本目录的 `test-enterprise-identity.js` 检查账号状态，`test-enterprise-editions.js` 检查分类、版本与发放。跨服务专项在仓库根 `.local-tests/`，分别覆盖目录接管、员工发放与权限边界。数据库专项按脚本要求使用自有隔离目标。

## 历史版本与恢复

需要复核旧 3000 流程、分析、术语、发布或治理移交时，查阅[历史命令对照](history/retired-process-commands.json)取得当时的文件和参数。源脚本与恢复代码保留，使用前核对需要恢复的版本、数据、权限及备份。独立流程联合评审见 [3090 服务说明](../../process-review-service/README.md)。

旧测试与联合启动记录的本地归档保留原路径和 SHA-256，索引为 `artifacts/historical-local-tools/2026-12-11/file-inventory.json`。
