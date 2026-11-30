const formulaPrefix = /^(?:[\t\r\n]|[\s\p{Cf}]*[=+\-@＝＋－＠])/u;

export function csvCell(value, quantity = false) {
  let text = value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  const isQuantity = quantity === true && /^-?\d+(\.\d+)?$/.test(text);
  if (!isQuantity && formulaPrefix.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
