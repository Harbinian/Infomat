-- Resolve input ordinals before expanding material demand and issue evidence.
WITH Inputs AS (
    SELECT lookupIndex, code
    FROM (VALUES /* lookup parameters */) AS v(lookupIndex, code)
),
PartPrefixes AS (
    SELECT i.lookupIndex,
           LEFT(i.code, CASE WHEN LEN(i.code) > n.digits THEN LEN(i.code) - n.digits ELSE 0 END) AS orderCode,
           RIGHT(i.code, n.digits) AS lineCode
    FROM Inputs i
    CROSS JOIN (VALUES (1),(2),(3),(4),(5),(6),(7),(8),(9),(10)) AS n(digits)
    WHERE @lookupPart = 1 AND i.code LIKE N'SC%' AND LEN(i.code) > n.digits
),
Matches AS (
    SELECT i.lookupIndex, d.MoDId
    FROM Inputs i
    JOIN dbo.mom_order h ON h.MoCode = i.code
    JOIN dbo.mom_orderdetail d ON d.MoId = h.MoId
    WHERE @lookupPart = 0

    UNION

    SELECT i.lookupIndex, d.MoDId
    FROM Inputs i
    JOIN dbo.mom_orderdetail d ON d.Define28 = i.code
    WHERE @lookupPart = 1

    UNION

    SELECT i.lookupIndex, d.MoDId
    FROM PartPrefixes i
    JOIN dbo.mom_order h ON h.MoCode = i.orderCode
    JOIN dbo.mom_orderdetail d ON d.MoId = h.MoId AND d.SortSeq > 0
        AND CONVERT(nvarchar(10), d.SortSeq) = i.lineCode
)
SELECT TOP (@rowLimit)
       i.lookupIndex, d.MoId AS orderId, d.MoDId AS detailId, h.MoCode AS productionOrder,
       d.SortSeq AS lineNumber, d.Status AS productionStatus, d.InvCode AS productCode,
       d.Define28 AS storedPartCode,
       COALESCE(NULLIF(d.Define28, N''), p.generatedPartCode) AS partCode,
       CASE WHEN @lookupPart = 1 AND p.generatedPartCode <> d.Define28
                 AND NULLIF(d.Define28, N'') IS NOT NULL THEN 1 ELSE 0 END AS partConflict
FROM Inputs i
LEFT JOIN Matches m ON m.lookupIndex = i.lookupIndex
LEFT JOIN dbo.mom_orderdetail d ON d.MoDId = m.MoDId
LEFT JOIN dbo.mom_order h ON h.MoId = d.MoId
CROSS APPLY (VALUES (
    CASE WHEN h.MoCode LIKE N'SC%' AND d.SortSeq > 0
         THEN CONCAT(h.MoCode, CONVERT(nvarchar(10), d.SortSeq)) END
)) AS p(generatedPartCode)
ORDER BY i.lookupIndex, d.SortSeq, d.MoDId
OPTION (RECOMPILE)
