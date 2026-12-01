// AI text as blocks: paragraphs, "- " and "1." lists, and Markdown tables (only when the student asked for one).
// Rendered by src/components/islands/AiText.tsx as React text nodes, never HTML.
export type Block =
  | { kind: 'p'; lines: string[] }
  | { kind: 'ul' | 'ol'; items: string[] }
  | { kind: 'table'; head: string[]; rows: string[][] };

const cells = (line: string) =>
  line
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
const DIVIDER = /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/;

export function toBlocks(text: string) {
  const out: Block[] = [];
  let open = false;
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    if (!line) {
      open = false;
      continue;
    }
    const last = out[out.length - 1];
    if (line.startsWith('|') && line.length > 2) {
      if (DIVIDER.test(line)) continue;
      if (last?.kind === 'table') last.rows.push(cells(line));
      else out.push({ kind: 'table', head: cells(line), rows: [] });
      open = false;
      continue;
    }
    const h = line.match(/^#{1,6}\s+(.*)$/);
    if (h) {
      out.push({ kind: 'p', lines: [`**${h[1].replace(/\*\*/g, '')}**`] });
      open = false;
      continue;
    }
    const m = line.match(/^(?:([-*•])|(\d{1,2})[.)])\s+(.*)$/);
    if (m) {
      const kind = m[1] ? 'ul' : 'ol';
      if (last && last.kind === kind) last.items.push(m[3]);
      else out.push({ kind, items: [m[3]] });
      open = false;
    } else if (open && last?.kind === 'p' && !/^\*\*[^*]+\*\*/.test(line))
      last.lines.push(line); // a line opening in bold ("**Label:**") starts a paragraph
    else {
      out.push({ kind: 'p', lines: [line] });
      open = true;
    }
  }
  return out;
}
