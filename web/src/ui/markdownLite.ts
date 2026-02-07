function renderInline(text: unknown): DocumentFragment {
  const frag = document.createDocumentFragment();
  let s = String(text ?? "");

  // Very small inline parser: `code` and [text](url)
  while (s.length > 0) {
    const linkRe = /\[([^\]]+)\]\(([^)]+)\)/g;
    const linkMatch: RegExpExecArray | null = (() => {
      linkRe.lastIndex = 0;
      return linkRe.exec(s);
    })();
    const linkIdx = linkMatch ? linkMatch.index : -1;

    const tickIdx = s.indexOf("`");

    let nextIdx = -1;
    let kind: "code" | "link" | null = null;
    if (tickIdx >= 0 && (linkIdx < 0 || tickIdx < linkIdx)) {
      nextIdx = tickIdx;
      kind = "code";
    } else if (linkIdx >= 0) {
      nextIdx = linkIdx;
      kind = "link";
    }

    if (nextIdx < 0) {
      frag.append(document.createTextNode(s));
      break;
    }

    if (nextIdx > 0) frag.append(document.createTextNode(s.slice(0, nextIdx)));

    if (kind === "code") {
      const end = s.indexOf("`", nextIdx + 1);
      if (end < 0) {
        frag.append(document.createTextNode(s.slice(nextIdx)));
        break;
      }
      const code = document.createElement("code");
      code.textContent = s.slice(nextIdx + 1, end);
      code.style.fontFamily = "var(--mono)";
      code.style.fontSize = "0.95em";
      code.style.background = "rgba(21,21,21,.06)";
      code.style.border = "1px solid rgba(21,21,21,.08)";
      code.style.borderRadius = "8px";
      code.style.padding = "1px 6px";
      frag.append(code);
      s = s.slice(end + 1);
      continue;
    }

    if (kind === "link" && linkMatch) {
      const full = linkMatch[0] || "";
      const label = linkMatch[1] || "";
      const url = linkMatch[2] || "";

      const a = document.createElement("a");
      a.textContent = label;
      if (String(url).startsWith("attachment:")) {
        const attId = String(url).slice("attachment:".length);
        a.href = "#";
        a.dataset.action = "open-attachment";
        a.dataset.att = attId;
      } else {
        a.href = url;
        a.target = "_blank";
        a.rel = "noreferrer";
      }
      a.style.color = "var(--accent)";
      a.style.textDecoration = "underline";
      a.style.textUnderlineOffset = "2px";
      frag.append(a);
      s = s.slice(nextIdx + full.length);
      continue;
    }
  }

  return frag;
}

export function renderMarkdownLite(md: unknown): DocumentFragment {
  const frag = document.createDocumentFragment();
  const lines = String(md ?? "").replaceAll("\r\n", "\n").split("\n");

  let inCode = false;
  let codeLines: string[] = [];
  let paraLines: string[] = [];
  let list: { type: "ul" | "ol"; items: string[] } | null = null;

  function flushPara(): void {
    if (!paraLines.length) return;
    const p = document.createElement("p");
    p.style.margin = "0 0 10px";
    p.append(renderInline(paraLines.join("\n")));
    frag.append(p);
    paraLines = [];
  }

  function flushList(): void {
    if (!list) return;
    const el = document.createElement(list.type);
    el.style.margin = "0 0 10px";
    el.style.paddingLeft = "20px";
    for (const it of list.items) {
      const li = document.createElement("li");
      li.append(renderInline(it));
      el.append(li);
    }
    frag.append(el);
    list = null;
  }

  function flushCode(): void {
    if (!codeLines.length) return;
    const pre = document.createElement("pre");
    pre.style.margin = "0 0 12px";
    pre.style.padding = "10px 12px";
    pre.style.borderRadius = "14px";
    pre.style.border = "1px solid rgba(21,21,21,.12)";
    pre.style.background = "rgba(21,21,21,.06)";
    pre.style.overflowX = "auto";
    const code = document.createElement("code");
    code.style.fontFamily = "var(--mono)";
    code.style.fontSize = "12px";
    code.textContent = codeLines.join("\n");
    pre.append(code);
    frag.append(pre);
    codeLines = [];
  }

  for (const line of lines) {
    if (line.startsWith("```")) {
      if (inCode) {
        inCode = false;
        flushCode();
      } else {
        flushPara();
        flushList();
        inCode = true;
      }
      continue;
    }

    if (inCode) {
      codeLines.push(line);
      continue;
    }

    const isUl = /^[-*]\s+/.test(line);
    const isOl = /^\d+\.\s+/.test(line);
    if (isUl || isOl) {
      flushPara();
      const type: "ul" | "ol" = isOl ? "ol" : "ul";
      const itemText = line.replace(/^([-*]|\d+\.)\s+/, "");
      if (!list || list.type !== type) list = { type, items: [] };
      list.items.push(itemText);
      continue;
    }

    if (!line.trim()) {
      flushList();
      flushPara();
      continue;
    }

    flushList();
    paraLines.push(line);
  }

  flushList();
  flushPara();
  if (inCode) flushCode();

  return frag;
}

