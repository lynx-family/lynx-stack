// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  CDP_INSPECTOR_STYLE_ATTRIBUTE as INSP,
  CDP_OVERLAY_ATTRIBUTE as OVERLAY,
  CDPProtocolError,
} from './types.js';
import type * as T from './types.js';

const FF_ATTR = 'data-lynx-cdp-fontface';
const PSEUDO_RE =
  /(?:::part\([^)]*\))*(?:::([a-zA-Z-]+)(?:\(([^)]*)\))?|(?<!:):(before|after|first-line|first-letter))\s*$/i;
type Flags = [boolean, boolean, boolean, boolean];
type Src = HTMLStyleElement | HTMLLinkElement | CSSStyleSheet;
type Decl = CSSStyleDeclaration | null;
type Plan = [T.StyleDeclarationEdit, string, Element | Sheet];
interface Sheet {
  id: string;
  origin: T.StyleSheetOrigin;
  src: Src;
  ff?: HTMLStyleElement;
  text: string;
  rules: Array<T.CSSRule | undefined>;
}

const fail = (m = 'Invalid params', c = -32602): never => {
  throw new CDPProtocolError(m, c);
};
function safe<R>(fn: () => R): R | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}
const getFlags = (el: HTMLElement) =>
  ['vw', 'vh', 'rem', 'sp'].map((u) =>
    (el.getAttribute(`transform-${u}`) ?? 'false') !== 'false'
  ) as Flags;
async function transformDecl(text: string, flags: Flags, doc: Document) {
  if (!text.trim()) return '';
  const { wasmInstance } = await import('../client/wasm.js');
  const div = doc.createElement('div');
  const ok = wasmInstance.set_inline_styles_in_str(div, text, ...flags);
  return ok ? (div.getAttribute('style') ?? text) : text;
}
function scanTo(s: string, from: number, stop: string) {
  for (let i = from, d = 0, q = ''; i < s.length; i++) {
    const c = s[i]!;
    if (q) q = c === '\\' ? (i++, q) : c === q ? '' : q;
    else if (c === '"' || c === '\'') q = c;
    else if (c === '(' || c === '[') d++;
    else if ((c === ')' || c === ']') && d > 0) d--;
    else if (c === stop && d === 0) return i;
  }
  return s.length;
}
function spliceRange(text: string, r: T.SourceRange, rep: string) {
  if (!r || typeof r !== 'object') fail('Invalid SourceRange');
  const ls = text.split('\n');
  const off = (l: number, c: number) => {
    if (!Number.isInteger(l) || !Number.isInteger(c) || l < 0 || c < 0) fail();
    if (l >= ls.length || c > ls[l]!.length) fail('SourceRange out of bounds');
    return ls.slice(0, l).reduce((n, ln) => n + ln.length + 1, c);
  };
  const s = off(r.startLine, r.startColumn), e = off(r.endLine, r.endColumn);
  return s <= e ? text.slice(0, s) + rep + text.slice(e) : fail();
}
function toRange(t: string, s: number, e: number, l = -1, c = 0) {
  const at = (o: number): [number, number] => {
    if (l >= 0) return [l, c + o];
    const p = t.slice(0, o), n = p.lastIndexOf('\n');
    return n < 0 ? [0, o] : [p.split('\n').length - 1, o - n - 1];
  };
  const [startLine, startColumn] = at(s), [endLine, endColumn] = at(e);
  return { startLine, startColumn, endLine, endColumn };
}
function splitSelectors(sel: string, line: number) {
  const out: T.SelectorValue[] = [];
  for (let i = 0, end: number; i <= sel.length; i = end + 1) {
    end = scanTo(sel, i, ',');
    const raw = sel.slice(i, end), text = raw.trim();
    if (!text) continue;
    const s = i + raw.length - raw.trimStart().length;
    out.push({ text, range: toRange(sel, s, s + text.length, line) });
  }
  return out;
}
function buildStyle(id: string, d: Decl, cssText: string, r: T.SourceRange) {
  const ln = r.startLine === r.endLine ? r.startLine : -1;
  const col = ln >= 0 ? r.startColumn : 0;
  let cur = 0;
  const cssProperties = !d ? [] : Array.from(d, (name): T.CSSProperty => {
    const value = d.getPropertyValue(name);
    const important = d.getPropertyPriority(name) === 'important';
    let p = cur;
    while ((p = cssText.indexOf(`${name}:`, p)) > 0) {
      if (/[\s;]/.test(cssText[p - 1]!)) break;
      p++;
    }
    const end = p < 0 ? 0 : scanTo(cssText, p + name.length + 1, ';') + 1;
    if (p >= 0) cur = Math.min(cssText.length, end);
    const fb = `${name}: ${value}${important ? ' !important' : ''};`;
    const text = p < 0 ? fb : cssText.slice(p, cur);
    const prop: T.CSSProperty = { name, value, important, text };
    prop.parsedOk = !(prop.disabled = false);
    if (p >= 0) prop.range = toRange(cssText, p, cur, ln, col);
    return prop;
  });
  const styleSheetId = id, range = r, shorthandEntries: T.ShorthandEntry[] = [];
  return { styleSheetId, cssProperties, shorthandEntries, cssText, range };
}

export class CSSDomain {
  readonly #inspectors = new Set<HTMLStyleElement>();
  #sheets = new Map<string, Sheet>();
  #owners = new WeakMap<object, string>();
  #nextId = 0;

  constructor(private readonly dom: T.DOMNodeResolver) {}
  enable = (): Record<string, never> => ({});
  disable = (): Record<string, never> => ({});

  getComputedStyleForNode(p: T.GetComputedStyleForNodeParams) {
    const el = this.dom.resolveElement({ nodeId: p?.nodeId });
    const s = (el.ownerDocument.defaultView ?? window).getComputedStyle(el);
    const f = (name: string) => ({ name, value: s.getPropertyValue(name) });
    return { computedStyle: Array.from(s, f) };
  }
  async getMatchedStylesForNode(p: T.GetMatchedStylesForNodeParams) {
    const el = this.dom.resolveElement({ nodeId: p?.nodeId });
    this.#sync();
    const lv = this.dom.lynxView, sr = lv.shadowRoot;
    const inherited: T.InheritedStyleEntry[] = [];
    for (let a = el.parentElement; a; a = a.parentElement) {
      if (sr ? a.getRootNode() !== sr : a === lv) break;
      const matchedCSSRules = this.#match(a, false).matchedCSSRules;
      inherited.push({ inlineStyle: this.#inline(a), matchedCSSRules });
    }
    const attrs = { cssProperties: [], shorthandEntries: [] };
    const inlineStyle = this.#inline(el), m = this.#match(el, true);
    return { inlineStyle, attributesStyle: attrs, ...m, inherited };
  }
  createStyleSheet(_p?: T.CreateStyleSheetParams) {
    const lv = this.dom.lynxView, el = lv.ownerDocument.createElement('style');
    el.setAttribute(INSP, 'inspector');
    this.#inspectors.add((lv.shadowRoot ?? lv).appendChild(el));
    this.#sync();
    return { styleSheetId: this.#owners.get(el)! };
  }
  async setStyleSheetText(p: T.SetStyleSheetTextParams) {
    const id = p?.styleSheetId, text = p?.text;
    if (typeof id !== 'string' || typeof text !== 'string') fail();
    this.#sync();
    const s = this.#editable(id), lv = this.dom.lynxView;
    const mod = await import('../client/mainthread/TemplateManager.js');
    const sel = !lv.shadowRoot?.querySelector('[l-uid]');
    const entry = (s.src as Element).getAttribute?.('name') ?? undefined;
    const tm = mod.templateManager;
    const res = await tm.decodeMarkupStyles([text], sel, getFlags(lv), entry);
    this.#apply(s, res.styleContent);
    if (res.fontFaceContent.trim()) {
      s.ff ??= lv.appendChild(lv.ownerDocument.createElement('style'));
      s.ff.setAttribute(FF_ATTR, s.id);
      s.ff.textContent = res.fontFaceContent;
    } else s.ff = (s.ff?.remove(), undefined);
    return {};
  }
  async setStyleTexts(p: T.SetStyleTextsParams) {
    if (!Array.isArray(p?.edits)) fail('edits must be an array');
    this.#sync();
    const lv = this.dom.lynxView, flags = getFlags(lv);
    const sim = new Map<string, string>(), plan: Plan[] = [];
    for (const e of p.edits) {
      const id = e?.styleSheetId, txt = e?.text;
      if (typeof id !== 'string' || typeof txt !== 'string') fail();
      if (!e?.range) fail('Invalid SourceRange');
      const m = /^inline:(\d+)$/.exec(id);
      const tgt = m
        ? this.dom.resolveElement({ backendNodeId: +m[1]! })
        : this.#editable(id);
      const decl = await transformDecl(txt, flags, lv.ownerDocument);
      const raw = 'nodeType' in tgt ? tgt.getAttribute('style') : tgt.text;
      const next = spliceRange(sim.get(id) ?? raw ?? '', e.range, decl);
      sim.set(id, next);
      plan.push([e, next, tgt]);
    }
    const styles = plan.map(([e, next, tgt]) => {
      if ('nodeType' in tgt) {
        if (next.trim()) tgt.setAttribute('style', next);
        else tgt.removeAttribute('style');
        return this.#inline(tgt);
      }
      this.#apply(tgt, next);
      const st = tgt.rules[e.range.startLine]?.style;
      return st ?? buildStyle(e.styleSheetId, null, '', e.range);
    });
    return { styles };
  }
  onDocumentUpdated() {
    const lv = this.dom.lynxView, q = `:scope > style[${FF_ATTR}]`;
    for (const s of this.#sheets.values()) s.ff?.remove();
    for (const e of lv.querySelectorAll(q)) e.remove();
    this.#sheets.clear();
    this.#owners = new WeakMap();
  }
  dispose() {
    for (const el of this.#inspectors) el.remove();
    this.#inspectors.clear();
    this.onDocumentUpdated();
  }

  #editable(id: string) {
    const s = this.#sheets.get(id) ?? fail('No style sheet found', -32000);
    return s.origin === 'user-agent' ? fail('Read-only sheet', -32000) : s;
  }
  #apply(s: Sheet, css: string) {
    if ('replaceSync' in s.src) s.src.replaceSync(css);
    else (s.src as HTMLStyleElement).textContent = css;
    this.#index(s);
  }
  #inline(el: Element) {
    const c = el.getAttribute('style') ?? '';
    const id = `inline:${this.dom.getBackendNodeId(el)}`;
    return buildStyle(
      id,
      (el as HTMLElement).style,
      c,
      toRange(c, 0, c.length),
    );
  }
  #index(s: Sheet) {
    const lines: string[] = [];
    const css = 'sheet' in s.src ? s.src.sheet : s.src;
    s.rules = Array.from(safe(() => css?.cssRules) ?? [], (r, i) => {
      const line = r.cssText.replace(/[\r\n]+/g, ' ');
      lines.push(line);
      if (r.type !== 1) return undefined;
      const sr = r as CSSStyleRule, a = line.indexOf('{') + 1;
      const b = line.lastIndexOf('}'), body = line.slice(a, b);
      const style = buildStyle(s.id, sr.style, body, toRange(line, a, b, i));
      const sel = sr.selectorText;
      const selectorList = { selectors: splitSelectors(sel, i), text: sel };
      return { styleSheetId: s.id, origin: s.origin, selectorList, style };
    });
    s.text = lines.join('\n');
  }
  #sync() {
    const lv = this.dom.lynxView, sr = lv.shadowRoot, m = this.#sheets;
    const root = sr ?? lv, next = new Map<string, Sheet>();
    const put = (src: Src, origin: T.StyleSheetOrigin) => {
      const id = this.#owners.get(src) ?? `${origin}-sheet-${++this.#nextId}`;
      const s = m.get(id) ?? { id, origin, src, text: '', rules: [] };
      this.#owners.set(src, id);
      this.#index(s);
      next.set(id, s);
    };
    for (const n of root.querySelectorAll('style,link[rel="stylesheet"]')) {
      if (n.closest(`[${OVERLAY}]`) || n.hasAttribute(FF_ATTR)) continue;
      if (n.localName === 'style') {
        put(
          n as HTMLStyleElement,
          n.hasAttribute(INSP) ? 'inspector' : 'regular',
        );
      } else if (safe(() => (n as HTMLLinkElement).sheet?.cssRules.length)) {
        put(n as HTMLLinkElement, 'user-agent');
      }
    }
    for (const cs of sr?.adoptedStyleSheets ?? []) put(cs, 'regular');
    for (const [id, s] of m) if (!next.has(id)) s.ff?.remove();
    this.#sheets = next;
  }
  #match(el: Element, withPseudo: boolean) {
    const rules: T.RuleMatch[] = [];
    const pseudos = new Map<string, T.PseudoElementMatches>();
    const hit = (s: string) => safe(() => el.matches(s));
    for (const rule of [...this.#sheets.values()].flatMap((s) => s.rules)) {
      if (!rule) continue;
      const matched: number[] = [];
      rule.selectorList.selectors.forEach(({ text }, i) => {
        const m = PSEUDO_RE.exec(text);
        const sel = m ? (text.slice(0, m.index).trim() || '*') : text;
        if ((m && !withPseudo) || !hit(sel)) return;
        if (!m) return void matched.push(i);
        const pt = (m[1] ?? m[3])!.toLowerCase(), pid = m[2]?.trim();
        const k = pid ? `${pt}(${pid})` : pt;
        let g = pseudos.get(k);
        if (!g) pseudos.set(k, g = { pseudoType: pt, matches: [] });
        if (pid) g.pseudoIdentifier = pid;
        const last = g.matches[g.matches.length - 1];
        if (last?.rule === rule) last.matchingSelectors.push(i);
        else g.matches.push({ rule, matchingSelectors: [i] });
      });
      if (matched.length) rules.push({ rule, matchingSelectors: matched });
    }
    return { matchedCSSRules: rules, pseudoElements: [...pseudos.values()] };
  }
}
