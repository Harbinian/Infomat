function csvCell(value) {
  const text = String(value ?? '');
  const literal = /^[\s\uFEFF]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(text) ? "'" + text : text;
  return '"' + literal.replaceAll('"', '""') + '"';
}

export function reportCsv(rows) {
  return '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
