WITH targetHeader AS (
    SELECT h.ExcelServerRCID, h.ExcelServerRTID, h.[零件编号], h.[U8零件编号], h.[制造大纲编号],
           h.[类别质量编号], h.[归档], h.[归档日期], COUNT_BIG(*) OVER () AS candidateCount
    FROM dbo.[产品制造大纲流转卡_主表] AS h
    WHERE h.ExcelServerRTID = N'10.1' AND h.ExcelServerRCID = @instance
      AND (h.[零件编号] = @part OR h.[U8零件编号] = @part)
), targetTrace AS (
    SELECT t.ExcelServerRCID, t.ExcelServerRTID, t.[零件编号], t.[u8零件编号], t.[零件质量编号],
           t.[零部件号加质量编号二维码], t.[二维码], COUNT_BIG(*) OVER () AS candidateCount
    FROM dbo.[产品制造大纲流转卡临时追溯标识_主表] AS t
    WHERE t.ExcelServerRTID = N'10.1' AND t.ExcelServerRCID = @instance
      AND (t.[零件编号] = @part OR t.[u8零件编号] = @part)
)
SELECT h.ExcelServerRCID AS instance, COALESCE(NULLIF(h.[零件编号],N''),h.[U8零件编号]) AS part,
       h.[零件编号] AS headerPart, h.[U8零件编号] AS headerU8Part,
       t.[零件编号] AS tracePart, t.[u8零件编号] AS traceU8Part,
       h.[制造大纲编号] AS component, h.[类别质量编号] AS quality,
       t.[零件质量编号] AS traceQuality, c.RtfId AS fieldId,
       c.PhyFileName AS storedFileName, o.PhyFileName AS ordinaryFileName,
       c.PicNo AS qualityPictureId, o.PicNo AS ordinaryPictureId
FROM targetHeader AS h
JOIN targetTrace AS t ON t.ExcelServerRTID = h.ExcelServerRTID AND t.ExcelServerRCID = h.ExcelServerRCID
JOIN dbo.ES_CasePic AS c
  ON c.RcId = t.ExcelServerRCID AND c.PicNo = t.[零部件号加质量编号二维码] AND c.RtfId = 4066
JOIN dbo.ES_CasePic AS o
  ON o.RcId = t.ExcelServerRCID AND o.PicNo = t.[二维码] AND o.RtfId = 2066
WHERE h.candidateCount = 1 AND t.candidateCount = 1
  AND NULLIF(LTRIM(RTRIM(h.[归档])),N'') IS NULL AND h.[归档日期] IS NULL
  AND NOT EXISTS (
      SELECT 1 FROM (VALUES (h.[零件编号]),(h.[U8零件编号]),(t.[零件编号]),(t.[u8零件编号])) AS owner(sc)
      WHERE NULLIF(owner.sc,N'') IS NOT NULL AND CONVERT(varbinary(max),owner.sc) <> CONVERT(varbinary(max),@part)
  )
  AND c.FileType = '.png' AND o.FileType = '.png'
