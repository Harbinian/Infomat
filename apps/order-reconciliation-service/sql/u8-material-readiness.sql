-- Read material evidence for the supplied group of unique production details.
WITH Targets AS (
    SELECT ids.MoDId
    FROM (VALUES /* detail parameters */) AS ids(MoDId)
),
Production AS (
    SELECT d.MoDId, d.MoId, d.SortSeq, d.Status, d.InvCode, d.Define28, h.MoCode
    FROM Targets m
    JOIN dbo.mom_orderdetail d ON d.MoDId = m.MoDId
    LEFT JOIN dbo.mom_order h ON h.MoId = d.MoId
),
Allocations AS (
    SELECT p.MoDId, p.MoCode, p.SortSeq, a.AllocateId, a.InvCode, a.Qty,
           a.WIPType, a.ByproductFlag, a.InvAlloeFlag
    FROM Production p
    JOIN dbo.mom_moallocate a ON a.MoDId = p.MoDId
    WHERE p.Status IN (3, 4)
),
Demand AS (
    SELECT MoDId, InvCode, COUNT(*) AS allocationCount,
           CASE WHEN COUNT(Qty) = COUNT(*) THEN SUM(CONVERT(decimal(38,10), Qty)) END AS required,
           MAX(CASE WHEN Qty < 0 THEN 1 ELSE 0 END) AS negativeRequirement,
           MAX(CASE WHEN ISNULL(WIPType, 0) <> 3 OR ISNULL(ByproductFlag, 0) <> 0
                     OR ISNULL(InvAlloeFlag, 0) <> 0 THEN 1 ELSE 0 END) AS specialSupply
    FROM Allocations
    GROUP BY MoDId, InvCode
),
LinkedIssues AS (
    SELECT a.MoDId, a.InvCode, r.iQuantity,
           CASE WHEN h.bRdFlag = 0 AND NULLIF(h.cCode, N'') IS NOT NULL
                     AND r.cInvCode = a.InvCode AND r.cmocode = a.MoCode AND r.imoseq = a.SortSeq
                     AND r.iQuantity IS NOT NULL THEN 1 ELSE 0 END AS validLine,
           CASE WHEN NULLIF(LTRIM(RTRIM(h.cHandler)), N'') IS NOT NULL THEN 1 ELSE 0 END AS audited,
           CASE WHEN ISNULL(r.bsupersede, 0) <> 0 OR ISNULL(r.isupersedempoids, 0) <> 0
                THEN 1 ELSE 0 END AS replacement
    FROM Allocations a
    JOIN dbo.rdrecords11 r ON r.iMPoIds = CONVERT(bigint, a.AllocateId)
    LEFT JOIN dbo.rdrecord11 h ON h.ID = r.ID
),
IssueTotals AS (
    SELECT MoDId, InvCode,
           SUM(validLine) AS issueCount,
           SUM(CASE WHEN validLine = 1 AND audited = 0 THEN 1 ELSE 0 END) AS openCount,
           SUM(CASE WHEN validLine = 1 THEN iQuantity ELSE 0 END) AS issued,
           SUM(CASE WHEN validLine = 1 AND audited = 1 THEN iQuantity ELSE 0 END) AS audited,
           MAX(CASE WHEN validLine = 0 THEN 1 ELSE 0 END) AS conflict,
           MAX(replacement) AS replacement
    FROM LinkedIssues
    GROUP BY MoDId, InvCode
),
UnboundIssues AS (
    -- These two lookups lack leading indexes. Hash joins avoid repeated stock-line scans.
    SELECT p.MoDId, r.cInvCode AS InvCode
    FROM Production p
    INNER HASH JOIN dbo.rdrecords11 r ON r.cmocode = p.MoCode AND r.imoseq = p.SortSeq
    LEFT JOIN dbo.mom_moallocate a ON a.AllocateId = TRY_CONVERT(int, r.iMPoIds)
    WHERE p.Status IN (3, 4) AND (a.AllocateId IS NULL OR a.MoDId <> p.MoDId
                                OR a.InvCode IS NULL OR a.InvCode <> r.cInvCode)

    UNION

    SELECT a.MoDId, a.InvCode
    FROM Allocations a
    INNER HASH JOIN dbo.rdrecords11 r ON r.isupersedempoids = a.AllocateId
    WHERE r.iMPoIds IS NULL OR r.iMPoIds <> CONVERT(bigint, a.AllocateId)
)
SELECT TOP (@rowLimit)
       p.MoId AS orderId, p.MoDId AS detailId, p.MoCode AS productionOrder,
       p.SortSeq AS lineNumber, p.Status AS productionStatus, p.InvCode AS productCode,
       p.Define28 AS storedPartCode,
       d.InvCode AS materialCode, inv.cInvName AS materialName, unit.cComUnitName AS unit,
       d.allocationCount, CONVERT(varchar(50), d.required) AS required,
       CONVERT(varchar(50), COALESCE(t.issued, 0)) AS issued,
       CONVERT(varchar(50), COALESCE(t.audited, 0)) AS audited,
       COALESCE(t.issueCount, 0) AS issueCount, COALESCE(t.openCount, 0) AS openCount,
       d.negativeRequirement, d.specialSupply,
       CASE WHEN u.MoDId IS NOT NULL OR t.conflict = 1 THEN 1 ELSE 0 END AS issueConflict,
       COALESCE(t.replacement, 0) AS replacement
FROM Production p
LEFT JOIN Demand d ON d.MoDId = p.MoDId
LEFT JOIN IssueTotals t ON t.MoDId = d.MoDId AND t.InvCode = d.InvCode
LEFT JOIN UnboundIssues u ON u.MoDId = d.MoDId AND u.InvCode = d.InvCode
LEFT JOIN dbo.Inventory inv ON inv.cInvCode = d.InvCode
LEFT JOIN dbo.ComputationUnit unit ON unit.cComUnitCode = inv.cComUnitCode
ORDER BY p.MoDId, d.InvCode
OPTION (RECOMPILE, USE HINT('DISABLE_OPTIMIZER_ROWGOAL'))
