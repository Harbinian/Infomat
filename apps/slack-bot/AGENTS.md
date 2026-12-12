# AGENTS.md

本目录维护 Slack 问答机器人。机器人在 Infomat 仓库内检索材料，回复频道中 @ 机器人的消息和私聊提问。

## 修改边界

- 可以修改本目录的 `src/`、`Dockerfile`、`compose.yaml`、`sync.sh`、`healthcheck.cjs`、`package.json`、`.env.example` 和说明文档。
- 不读取或修改 `.env`（含真实凭据）；不修改被挂载的仓库其他目录，除非用户明确扩大范围并确认主责资产。
- 不把 Slack token、模型密钥或宿主机私有路径写进任何会被提交或被构建的文件。`.env` 与 `.dockerignore` 的组合保证凭据不进镜像层，改动其中之一时核对另一处仍成立。
- 仅调整说明文字时，不得改变权限判定、挂载方式、同步排除清单或工具集配置。

## 权限与挂载

- 每条消息按提问者 `event.user` 判定权限。默认只读，只有 `BOT_WRITE_USERS` 中的用户能进入写入档。档位变化时重建会话，不得以 `--resume` 继承原档位。
- 只读档只加载 `Read`、`Grep`、`Glob`，不提供 Bash、Edit、Write。`/repo` 是 `repo-sync` 同步的只读卷镜像，排除规则与根 `.gitignore` 对齐。写入档的 `/repo-write` 直接挂载宿主仓库，写操作会改变真实文件。
- 向 `BOT_WRITE_TOOLS` 开放 `Bash` 前，按 [Bash 开放条件](README.md#bash-能力)核实写入授权、用户已存档的可恢复副本和实际挂载范围。保留提示词中的只读命令限制。命令过滤和提示词不能保证安全，不得代用户暂存、提交或 stash。
- 不联网检索、不主动推送、不读未被 @ 的频道消息。只向原提问线程回复。业务事实、治理决定和审批须按[职责分工](../README.md#职责分工)另行确认。

## 任务路由

| 任务需要 | 按需读取 |
|---|---|
| 镜像结构、性能实测数据、日常运维命令 | `README.md` |
| 同步为什么存在、排除规则怎么写 | `sync.sh` 顶部注释 |
| 权限档位、工具集、会话记忆与心跳逻辑 | `src/index.js` 顶部注释与 `profiles` 定义 |
| 容器配置、挂载点、DNS、健康检查 | `compose.yaml`、`healthcheck.cjs` |
| Slack 侧 scope、事件订阅、安装步骤 | `README.md` 的 Slack 侧配置章节 |
| 本目录的归属与收纳边界 | `../../DIRECTORY_OWNERSHIP.md`、`../../REPOSITORY_BOUNDARY.md` |

## 运行与验证入口

- 在本目录用 `node --check src/index.js` 核对语法。构建、启动及同步状态核对按 [README](README.md) 和目标授权办理。
- 先只读核对 `compose.yaml` 与目标容器的挂载来源、目标和读写属性，保护 DNS、临时内存盘、Socket Mode 代理和心跳检查。需要写探针时只在获准的隔离副本验证，不在真实仓库或在用卷写入。
