WITH ActivePage AS (
    SELECT
        o.[零件编号], o.[流水工序号], o.[并行标志], o.[工序启动日期],
        o.[零组件图号], o.[零组件名称], o.[投产数量], o.[生产编号],
        o.[工序号], o.[工序名称], o.[架次], o.[类别质量编号],
        o.[项目机型], o.[制造大纲编号], o.[开工日期], o.[工序状态],
        o.[U8零件编号], o.[U8生产编号], o.[合格数量], o.[报废数量], o.[已报废数量],
        o.[产品图号], o.[不合格数量],
        COUNT(*) OVER () AS total
    FROM dbo.[生产工序信息_主表] AS o
    WHERE o.[工序状态] = N'进行中'
    ORDER BY o.[零件编号], o.[流水工序号]
    OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY
)
SELECT
    currentOp.[零组件图号] AS drawingNumber,
    currentOp.[零组件名称] AS componentName,
    currentOp.[投产数量] AS launchedQuantity,
    currentOp.[生产编号] AS productionNumber,
    currentOp.[工序号] AS operationNumber,
    currentOp.[工序名称] AS operationName,
    -- Qinzhe copies the preceding inspection date when advancing the operation.
    -- Require a matching completed operation outside the current parallel group.
    CASE WHEN EXISTS (
        SELECT 1
        FROM dbo.[生产工序信息_主表] AS previousOp
        WHERE previousOp.[零件编号] = currentOp.[零件编号]
          AND previousOp.[流水工序号] < currentOp.[流水工序号]
          AND previousOp.[工序状态] = N'已完成'
          AND previousOp.[检验日期] = currentOp.[工序启动日期]
          AND (
              NULLIF(currentOp.[并行标志], N'') IS NULL
              OR ISNULL(previousOp.[并行标志], N'') <> currentOp.[并行标志]
          )
    ) THEN CONVERT(char(10), currentOp.[工序启动日期], 23) END AS previousCompletedOn,
    currentOp.[架次] AS aircraftBatch,
    currentOp.[类别质量编号] AS categoryQualityNumber,
    currentOp.[零件编号] AS partNumber,
    currentOp.[项目机型] AS projectModel,
    currentOp.[制造大纲编号] AS manufacturingOutlineNumber,
    CONVERT(varchar(23), currentOp.[开工日期], 121) AS orderStartedAt,
    currentOp.[工序状态] AS operationStatus,
    currentOp.[U8零件编号] AS u8PartNumber,
    currentOp.[U8生产编号] AS u8ProductionNumber,
    currentOp.[合格数量] AS qualifiedQuantity,
    currentOp.[报废数量] AS scrapQuantity,
    currentOp.[已报废数量] AS previouslyScrappedQuantity,
    CONVERT(varchar(23), currentOp.[工序启动日期], 121) AS operationActivatedAt,
    currentOp.[产品图号] AS productDrawingNumber,
    currentOp.[不合格数量] AS nonconformingQuantity,
    currentOp.total
FROM ActivePage AS currentOp
ORDER BY currentOp.[零件编号], currentOp.[流水工序号];
