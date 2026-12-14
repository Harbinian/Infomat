# 物料齐套隔离供数

在仓库根运行 `node apps/data-platform/kitting/verify.mjs`。使用[通用宿主](../domains/README.md)和[锁定契约](contracts/REVIEW.md)，按[单仓计算约定](MODEL.md)演练。未扣库存、预占物料或写入业务库。

[合成样例](sample.mjs)使用 3000 发放结构生成物料，调用订单明细模型取得剩余需求。由 `createKittingPilot({root,ledger,warehouse})` 绑定一个账套和一个仓库，按事件写入时预计算，消费应用调用 `query('line',{ledger,warehouse,line})` 或 `query('batch',{ledger,warehouse,lines})`。批量参数为 1 至 100 个不重复的逗号分隔行标识，返回顺序与请求一致。可传 `minPosition` 防止读取落后版本。

供数时已知缺口与缺资料分开处理。明细缺物料清单时为 `unknown`，组件缺供给快照或预留超过现存量时列出 `missing` 并返回空的分配数量。每种组件使用自己的基础单位，不能跨组件相加。对账时调用 [componentControl](service.mjs) 传入各组件的代码及独立统计的需求、预留、共享库存、按期在途和短缺数量，形成按代码摘要区分的百万分之一单位汇总。

[验收场景](verify.mjs)中 50 条明细争用同一种物料，每行未结 5 件、单耗 2。现存 202 件含末行专属预留 2 件，按期在途 100 件，晚到 1 毫秒的 500 件排除。需求 500 件，缺口 198 件。这个例子只用于说明演练规则，真实的物料清单、库区、单位与分配依据须另行确认。
