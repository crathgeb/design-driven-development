// The project's component library: shared pieces of markup (a nav, a top bar, a card, a list row) that
// mocks include instead of copying, so a change to one changes every screen that uses it. Node built-ins only.
//
// A component is a file, <project>/components/<name>.html: an HTML fragment with one root element (and,
// if it needs them, a <style> block before it). A mock includes it with
//
//   <ddd-component name="sidenav" active="inbox"></ddd-component>
//
// and the server (and export.mjs) replace the tag with the fragment before the page is served, so the
// browser only ever sees plain HTML. The fragment's root gets data-component="<name>", which is how a
// mark knows it landed on a shared component. In the fragment:
//
//   {{title}}                  the mock's title="…" attribute ('' when it has none)
//   {{title|Inbox}}            … or Inbox when it has none
//   {{active=inbox:on}}        "on" when the mock says active="inbox", else ''  (e.g. class="nav-item {{active=inbox:on}}")
//   {{children}}               what the mock put between <ddd-component …> and </ddd-component>
//
// Components may include other components (up to 6 deep). The first comment in a file says what it is
// and which attributes it takes; comments are dropped when it's expanded.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { allScreens, isId, paths } from './project.mjs';

const TAG_RE = /<ddd-component\b((?:[^>"']|"[^"]*"|'[^']*')*?)(?:\/>|>([\s\S]*?)<\/ddd-component\s*>)/gi;
const ATTR_RE = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
const VAR_RE = /\{\{\s*([\w-]+)\s*(?:(=)\s*([^:}]*?)\s*:([^}]*)|\|([^}]*))?\}\}/g;
const MAX_DEPTH = 6;

export const componentFile = (dir, name) => join(paths(dir).components, `${name}.html`);

function parseAttrs(s) {
  const out = {};
  for (const m of String(s || '').matchAll(ATTR_RE)) out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  return out;
}

/** Give the fragment's first element data-component="<name>". */
function markRoot(html, name) {
  const re = /<([a-zA-Z][\w-]*)\b/g;
  let m;
  while ((m = re.exec(html))) {
    const tag = m[1].toLowerCase();
    if (['style', 'script', 'link', 'meta'].includes(tag)) {
      const end = html.toLowerCase().indexOf(`</${tag}`, re.lastIndex);
      if (end > 0 && tag !== 'link' && tag !== 'meta') re.lastIndex = end;
      continue;
    }
    const at = m.index + m[0].length;
    return `${html.slice(0, at)} data-component="${name}"${html.slice(at)}`;
  }
  return html;
}

function fill(body, attrs, children) {
  return body.replace(VAR_RE, (_all, key, eq, want, text, dflt) => {
    if (key === 'children') return children;
    const v = attrs[key.toLowerCase()];
    if (eq) return v != null && v === want ? text : '';
    return v != null && v !== '' ? v : dflt ?? '';
  });
}

const missing = (name, why) =>
  `<div data-component-missing="${String(name).replace(/[^\w-]/g, '')}" style="padding:8px 12px;border:2px dashed #d33;color:#d33;font:600 13px system-ui">${why}</div>`;

/**
 * Replace every <ddd-component> in a page with its component. read(name) returns a component's source or
 * null (the default reads <dir>/components/<name>.html). Unknown components become a red dashed box that
 * says so, so a missing one is seen, not silently dropped.
 */
export function expandComponents(html, dir, { read = null, depth = 0 } = {}) {
  if (!html.includes('<ddd-component')) return html;
  const load = read || ((name) => (existsSync(componentFile(dir, name)) ? readFileSync(componentFile(dir, name), 'utf8') : null));
  return html.replace(TAG_RE, (_all, attrText, inner = '') => {
    const attrs = parseAttrs(attrText);
    const name = attrs.name;
    if (!isId(name)) return missing(name, `A component needs a name: &lt;ddd-component name="…"&gt;`);
    if (depth >= MAX_DEPTH) return missing(name, `Component ${name}: components nest too deep`);
    const src = load(name);
    if (src == null) return missing(name, `Missing component: components/${name}.html`);
    const body = fill(src.replace(/<!--[\s\S]*?-->/g, '').trim(), attrs, expandComponents(inner, dir, { read: load, depth: depth + 1 }));
    return markRoot(expandComponents(body, dir, { read: load, depth: depth + 1 }), name);
  });
}

/** The names of the components a page uses directly. */
export function componentsIn(html) {
  const out = new Set();
  for (const m of String(html).matchAll(TAG_RE)) {
    const name = parseAttrs(m[1]).name;
    if (isId(name)) out.add(name);
    for (const n of componentsIn(m[2] || '')) out.add(n);
  }
  return [...out];
}

/** What a component file says it is: the first line of its first comment. */
function summaryOf(src) {
  const c = src.match(/<!--([\s\S]*?)-->/);
  return c ? c[1].trim().split('\n')[0].trim() : '';
}

/**
 * The project's components, with who uses them: [{ name, file, summary, uses: [names it includes],
 * states: [{ screen, state, file }] }] (a state counts when its mock includes the component, directly or
 * through another component).
 */
export function listComponents(dir, board) {
  const cdir = paths(dir).components;
  if (!existsSync(cdir)) return [];
  const comps = new Map();
  for (const f of readdirSync(cdir).sort()) {
    const name = f.replace(/\.html$/, '');
    if (!f.endsWith('.html') || !isId(name)) continue;
    const src = readFileSync(join(cdir, f), 'utf8');
    comps.set(name, { name, file: join(cdir, f), summary: summaryOf(src), uses: componentsIn(src), states: [] });
  }
  const closure = (names, seen = new Set()) => {
    for (const n of names) {
      if (seen.has(n)) continue;
      seen.add(n);
      closure(comps.get(n)?.uses || [], seen);
    }
    return seen;
  };
  for (const { screen } of allScreens(board)) {
    for (const st of screen.states) {
      const file = join(dir, st.file);
      if (!existsSync(file)) continue;
      for (const n of closure(componentsIn(readFileSync(file, 'utf8')))) comps.get(n)?.states.push({ screen: screen.id, state: st.id, file });
    }
  }
  return [...comps.values()];
}

/** The screens whose mocks use any of these components. */
export function screensUsing(dir, board, names) {
  const want = new Set(names);
  const out = new Set();
  for (const c of listComponents(dir, board)) if (want.has(c.name)) for (const s of c.states) out.add(s.screen);
  return [...out];
}
