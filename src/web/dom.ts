// A tiny element builder. Text is always set as text, never parsed as HTML, so model output and
// issue text cannot inject markup.

type Child = Node | string | number | false | null | undefined
type Attrs = Record<string, string | number | boolean | EventListener | undefined>

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue
    if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value)
    else if (key === 'class') el.className = String(value)
    else if (value === true) el.setAttribute(key, '')
    else el.setAttribute(key, String(value))
  }
  append(el, children)
  return el
}

export function append(el: Element, children: (Child | Child[])[]): void {
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue
    el.append(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c)
  }
}

export function clear(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild)
}

/** Renders `code spans` in a sentence as <code>, everything else as text. */
export function inlineCode(text: string): Node[] {
  return text.split(/(`[^`]+`)/g).flatMap((part): Node[] => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return [h('code', {}, part.slice(1, -1))]
    return part ? [document.createTextNode(part)] : []
  })
}
