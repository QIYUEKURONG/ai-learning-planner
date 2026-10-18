function isPipeRow(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.slice(1, -1).includes("|");
}

function splitCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function isSeparatorCells(cells: string[]): boolean {
  return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell.replace(/\s/g, "")));
}

function formatRow(cells: string[]): string {
  return `| ${cells.join(" | ")} |`;
}

/** Turn model pipe-tables into GFM tables with a separator row and even columns. */
export function normalizeMarkdownTables(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let index = 0;
  let inFence = false;

  while (index < lines.length) {
    const line = lines[index];
    if (line.trim().startsWith("```")) {
      inFence = !inFence;
      out.push(line);
      index += 1;
      continue;
    }
    if (inFence || !isPipeRow(line)) {
      out.push(line);
      index += 1;
      continue;
    }

    const block: string[] = [];
    while (index < lines.length && isPipeRow(lines[index])) {
      block.push(lines[index]);
      index += 1;
    }
    if (block.length < 2) {
      out.push(block[0]);
      continue;
    }

    const rows = block.map(splitCells);
    const width = Math.max(...rows.map((row) => row.length));
    const padded = rows.map((row) => {
      const next = row.slice();
      while (next.length < width) next.push("");
      return next;
    });
    const separator = Array.from({ length: width }, () => "---");
    const body = padded.map((row) => (isSeparatorCells(row) ? separator : row));
    const separatorIndex = padded.findIndex(isSeparatorCells);
    if (separatorIndex === -1) {
      body.splice(1, 0, separator);
    } else if (separatorIndex !== 1) {
      const [sep] = body.splice(separatorIndex, 1);
      body.splice(1, 0, sep);
    }

    if (out.length > 0 && out[out.length - 1].trim() !== "") out.push("");
    for (const row of body) out.push(formatRow(row));
    if (index < lines.length && lines[index].trim() !== "") out.push("");
  }

  return out.join("\n");
}

export function markdownHasTable(text: string): boolean {
  return text.split("\n").some(isPipeRow);
}
