type ElProps = {
  class?: string;
  dataset?: Record<string, string>;
  style?: Partial<CSSStyleDeclaration> | Record<string, string | number>;
} & Record<string, unknown>;

type ElChild = Node | string | number | null | undefined | ElChild[];

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: ElProps = {},
  ...children: ElChild[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === "class") node.className = String(v ?? "");
    else if (k === "dataset" && v && typeof v === "object") Object.assign(node.dataset, v);
    else if (k === "style" && v && typeof v === "object") Object.assign(node.style, v);
    else if (k.startsWith("on") && typeof v === "function") {
      node.addEventListener(k.slice(2), v as EventListener);
    } else if (v === false || v == null) {
      continue;
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const c of children.flat()) {
    if (c == null) continue;
    if (typeof c === "string" || typeof c === "number") node.append(document.createTextNode(String(c)));
    else node.append(c as Node);
  }
  return node;
}

export function clear(node: Element): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}
