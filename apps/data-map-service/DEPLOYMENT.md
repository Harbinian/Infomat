# 9997 容器发布与恢复

发布人员从仓库根目录执行以下 PowerShell 命令。9997 使用独立项目 `infomat-data-map-governance`，地图服务名为 `map`。容器以普通用户运行，根目录只读。字段和模型治理历史在专用卷的 `/data/review.sqlite`，桌面原图上的治理记录在同卷的 `/data/desktop-atlas/review.sqlite`。

## 打包和核对

`prepare-image.mjs` 按清单复制运行代码、只读快照、原三维 HTML 和旧站已登记的静态文件，在 `artifacts/data-map-service/docker-builds/` 生成独立构建目录及同名 JSON 文件清单。构建使用已登记的本地 Node 24 基础镜像。执行者可用清单中的文件名、字节数和 SHA-256 核对实际输入。镜像标签由输入内容生成，部署使用本地镜像的完整仓库摘要。

~~~powershell
node apps/data-map-service/prepare-image.mjs --build
docker image inspect <输出的镜像标签> --format '{{index .RepoDigests 0}}'
~~~

为本次部署设置核验过的摘要、实际可用的宿主机局域网地址、地图端口和配套职责评审端口。以下为文档示例地址，部署时须改为宿主机的实际地址。地址变更时，按实际网卡更新 `DATA_MAP_PUBLIC_IPS` 并重新创建地图容器。

~~~powershell
$env:DATA_MAP_IMAGE = (docker image inspect <本次构建输出的镜像标签> --format '{{index .RepoDigests 0}}').Trim()
$env:DATA_MAP_PUBLIC_IPS = '192.0.2.30,198.51.100.30'
$env:DATA_MAP_VOLUME = 'infomat-data-map-governance-data'
$env:DATA_MAP_BIND = '0.0.0.0'
$env:DATA_MAP_PORT = '9997'
$env:DATA_MAP_MATRIX_PORT = '9992'
~~~

## 已运行的 9997 更新工作台

更新页面时沿用地图专用卷。切换前记录当前镜像摘要、卷名和两个治理导出的历史事件，准备好原摘要用于恢复。以目标摘要执行 `docker compose -p infomat-data-map-governance -f apps/data-map-service/compose.production.yaml up -d --no-deps --no-build --pull never --wait --wait-timeout 100 map`，再核对卷名、健康状态和已有事件。

用 Edge 从本机和已登记的局域网入口打开首页，核对四个系统层的勾选范围、名称和连线。打开「显示全部名称」后，选中对象，核对其名称颜色最深并加粗、直接相连对象的名称比总览时更深、其余名称随小球变淡。改选另一对象时，名称颜色应随新的选择更新。选中连线时，核对两端名称突出。单击空白应清除选择并恢复总览颜色，拖动旋转应保留选择。依次点击字段血缘、治理底册、后退和前进，确认已打开的标签恢复原状态，旧范例链接及专题链接能直接定位。在独立测试库验证两个窗口同时填写、修订提示及草稿恢复。

MES 业务流使用镜像内的只读快照。切换前把待发布的同一摘要绑定到临时回环端口，使用独立数据目录，核对 `/healthz` 的 `mesProcess.version`、`snapshotSha256` 和 `atlasCoupled`。从 `/api/mes-process` 核对对象、行为和字段绑定。可运行 `python apps/data-map-service/mes-walkthrough.test.py http://127.0.0.1:<端口>` 在 Edge 中只读复验地图；切换后对正式入口执行同一检查。

2026-12-02 MES 联动切换前的正式镜像为 `infomat/data-map-governance@sha256:a2eb4b546adf73933e3d1b07923bffe91006a224a0374755c5414eeedb4ee969`。需要恢复本次切换时，将 DATA_MAP_IMAGE 设为该摘要，沿用原项目、端口和专用卷，仅重新创建 map 服务，并复核治理历史。

## 首次移交数据和切换端口

1. 记录旧 9997 的容器名、镜像摘要、重启策略，以及旧 9992 的写入状态和保留卷。先在单独的回环端口、单独项目和新测试卷上演练下列步骤。
2. 正式切换时停止旧端的治理写入，取得一致的 9992 SQLite 备份。使用已封存、内容完整、无需附加 WAL 的单个数据库文件。记录截点、文件摘要及事件总数。
3. 创建或核对地图专用外部卷。把源备份文件只读挂入临时导入容器。首次执行 `--check` 会初始化目标卷所需的目录快照，输出将追加的事件数。执行 `--apply` 后再运行 `--check`，核对新增为零。已有同一身份的修订发生冲突时，导入会停止并回滚本次追加，需核对分歧后才能继续。

~~~powershell
$mapSeed = (Resolve-Path '<冻结后的单一SQLite备份文件>').Path
docker volume create $env:DATA_MAP_VOLUME
$mapImport = @('run','--pull','never','--rm','--read-only','--network','none',
  '--tmpfs','/incoming:rw,nosuid,nodev,noexec,size=8m,uid=1000,gid=1000',
  '--mount',"type=bind,source=$mapSeed,target=/incoming/review.sqlite,readonly",
  '--mount',"type=volume,source=$env:DATA_MAP_VOLUME,target=/data",
  $env:DATA_MAP_IMAGE,'node','apps/data-map-service/prepare-storage.mjs','/incoming/review.sqlite')
docker @mapImport --check
docker @mapImport --apply
docker @mapImport --check
~~~

4. 保留并停止旧 9997 容器，释放 9997 端口。使用新项目启动地图。运行检查时从环回和实际局域网地址各访问一次。确认首页可以查询对象、字段血缘可以取数、矩阵跳转指向同一主机的 9992、历史数量符合移交记录。持久化写入用独立演练卷验证，正式卷留给实际业务操作。

~~~powershell
docker compose -p infomat-data-map-governance -f apps/data-map-service/compose.production.yaml up -d --wait --wait-timeout 100
Invoke-RestMethod 'http://127.0.0.1:9997/healthz'
Invoke-RestMethod 'http://127.0.0.1:9997/api/atlas/search?q=node%3Amcls'
Invoke-RestMethod 'http://127.0.0.1:9997/api/lineage/summary'
~~~

## 恢复与新增记录

需要回退时，先停止新写入并保留整个地图卷，核对切换后新增的治理记录。桌面原图记录可从 `/api/atlas/export` 导出，其他治理记录可从 `/api/governance/export` 导出，字段关系与证据可从 `/api/lineage/export` 导出。在核对切换后提交及其后续承接人后，停止新项目的地图容器，再以原镜像和保留容器恢复旧端口，按原入口检查页面和历史。原图对象级记录使用新地图的对象身份，保留其地图版本、完整事件、原卷和新镜像供追溯。
