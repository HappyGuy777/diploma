// A simple table type used by all reports, with Markdown (for reading) and CSV (for Excel or
// plotting) output. Cells are text or numbers; null is shown as "-" in Markdown and empty in CSV.

export type Cell = string | number | null;

export interface Table {
  title: string;
  description: string; // one or two sentences explaining what the table shows
  columns: string[];
  rows: Cell[][];
}

// Rounds numbers for display: integers stay as they are, others get `digits` decimals
export function round(value: number | null, digits = 3): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function toMarkdown(table: Table): string {
  // Pipes would split a cell and newlines would break the row
  const escape = (cell: Cell) => (cell === null ? '-' : String(cell).replace(/\|/g, '\\|').replace(/\r?\n/g, ' '));
  const lines = [
    `## ${table.title}`,
    '',
    table.description,
    '',
    `| ${table.columns.join(' | ')} |`,
    `| ${table.columns.map(() => '---').join(' | ')} |`,
    ...table.rows.map((row) => `| ${row.map(escape).join(' | ')} |`),
  ];
  if (table.rows.length === 0) lines.push('', '_No data._');
  return lines.join('\n');
}

export function toCsv(table: Table): string {
  const escape = (cell: Cell) => {
    if (cell === null) return '';
    const text = String(cell);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [table.columns, ...table.rows].map((row) => row.map(escape).join(',')).join('\n') + '\n';
}

// File-name-friendly version of a title, e.g. "Runs by model" -> "runs-by-model"
export function slug(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}
