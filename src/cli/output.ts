/**
 * 命令输出。
 *
 * 人读用对齐表格；`--json` 用结构化输出，供 agent 解析。
 * 中文按两格宽计算，表格才不会歪。
 */

export function displayWidth(text: string): number {
  let width = 0
  for (const character of text) {
    width += (character.codePointAt(0) ?? 0) > 0xff ? 2 : 1
  }
  return width
}

export function formatTable(headers: string[], rows: string[][]): string {
  const widths = headers.map((header, index) => {
    const cells = [header, ...rows.map((row) => row[index] ?? '')]
    return Math.max(...cells.map(displayWidth))
  })
  const line = (cells: string[]): string =>
    cells
      .map((cell, index) => cell + ' '.repeat((widths[index] ?? 0) - displayWidth(cell)))
      .join('  ')
      .trimEnd()
  return [line(headers), line(widths.map((width) => '-'.repeat(width))), ...rows.map(line)].join('\n')
}

export function formatFields(entries: Array<[string, string]>): string {
  return formatTable(['项', '值'], entries.map(([key, value]) => [key, value]))
}

export function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`)
}

export function printLine(text: string): void {
  process.stdout.write(`${text}\n`)
}
