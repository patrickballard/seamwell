import { Fragment, type ReactNode } from "react";

/**
 * The small slice of Markdown agents actually write: paragraphs, headings, lists, fenced code,
 * `code`, **bold**, *italic* and links. Built as React elements, never as HTML, so text from an
 * agent (or from a service it quoted) can't inject markup. Links only open http(s) URLs.
 */
export default function Markdown({ text }: { text: string }) {
  return <>{blocks(text)}</>;
}

function blocks(src: string): ReactNode[] {
  const out: ReactNode[] = [];
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  let key = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^\s*(```|~~~)\s*([\w+-]*)/);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      i++; // closing fence
      out.push(<pre key={key++}>{body.join("\n")}</pre>);
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      out.push(<div key={key++} className={`md-h md-h${h[1].length}`}>{inline(h[2])}</div>);
      i++;
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        let item = lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, "");
        i++;
        // Continuation lines indented under the item belong to it.
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) item += ` ${lines[i++].trim()}`;
        items.push(item);
      }
      const List = ordered ? "ol" : "ul";
      out.push(
        <List key={key++} className="md-list">
          {items.map((t, n) => (
            <li key={n}>{inline(t)}</li>
          ))}
        </List>,
      );
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4})\s|^\s*(```|~~~)|^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) para.push(lines[i++]);
    out.push(
      <p key={key++} className="md-p">
        {para.map((p, n) => (
          <Fragment key={n}>
            {n > 0 && <br />}
            {inline(p)}
          </Fragment>
        ))}
      </p>,
    );
  }
  return out;
}

const TOKEN = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\([^)\s]+\))|(\*[^*\s][^*]*\*)/g;

function inline(s: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const m of s.matchAll(TOKEN)) {
    if (m.index! > last) out.push(s.slice(last, m.index));
    const t = m[0];
    if (m[1]) out.push(<code key={key++}>{t.slice(1, -1)}</code>);
    else if (m[2]) out.push(<b key={key++}>{inline(t.slice(2, -2))}</b>);
    else if (m[3]) {
      const [, label, href] = t.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/)!;
      out.push(
        /^https?:\/\//.test(href) ? (
          <a key={key++} href={href} target="_blank" rel="noreferrer">
            {label}
          </a>
        ) : (
          t
        ),
      );
    } else out.push(<i key={key++}>{t.slice(1, -1)}</i>);
    last = m.index! + t.length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}
