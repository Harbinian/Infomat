<!-- architecture: {"id":"field-navigation","domains":["metadata"],"modules":["apps/data-lineage-review-service"],"events":["model","view"],"dependencies":[]} -->
# 字段职责评审的跨应用定位

状态为 `Proposed`。依据本轮数据治理专题的要求提出，业务结论和正式网关启用决定待确认。

## 选择与影响

字段职责评审使用者需要从当前字段查看来源和流向。直接替换端口在本机可用，经过网关时会把请求送回职责评审所在的主机。保留[视图模型](../../apps/data-lineage-review-service/public/review-model.js)中的统一链接生成函数。职责模式在已登记的 HTTPS 入口从 `lineage-review` 转到同域的 `data-map`，直连时沿用配置端口，联合模式继续使用当前来源。

定位参数只携带已有字段标识。血缘和职责仍分别由各自应用读取、校验和保存。历史快照按对象和物理列名唯一定位，返回时使用原字段标识。来源不唯一时保留提示，切换查看范围后清除返回链接中的原字段。不得将字段名称相同视为职责相同。视图模型只改变地址生成，目录摘要、岗位、修订格式和历史导出保持原样，无数据迁移、端口或新增依赖。

## 验证与回退

在仓库根运行 `node apps/data-map-service/verify-workspace.mjs --edge`，以合成职责、血缘记录和已发布静态快照的列名核对跳转及重定向。另用 `node --test apps/infomat-portal/scripts/verify-directory.mjs` 核对直连、原联合模式和动作顺序变化。正式启用前仍须验证域名、证书和目标系统实际权限。回退时恢复上一组匹配的页面与网关配置，保持原数据卷与受控访问边界。
