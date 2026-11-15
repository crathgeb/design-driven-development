// The component library: <ddd-component> tags expand into components/<name>.html (attributes, defaults,
// conditionals, children, nesting, a visible box for a missing one), the server and export serve mocks
// expanded, the board knows who uses what, a mark on a component makes its job hold every screen that
// uses it, and the packs say to change the component, not the mock. Also: states and screens flagged for removal.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { componentsIn, expandComponents, listComponents } from '../lib/components.mjs';
import { contextPack, createJobs, jobCoverage } from '../lib/jobs.mjs';
import { loadBoard, loadNotes, saveNotes } from '../lib/project.mjs';
import { startServer } from '../lib/server.mjs';
import { exportProject } from '../scripts/export.mjs';
import { http, makeProject, mark, sandbox } from './helpers.mjs';

const NAV = `<!-- The side nav: every top-level place. Attributes: active (inbox | threads), badge. -->
<style>.nav-x { display: flex; }</style>
<nav class="sidenav nav-x">
  <a class="nav-item {{active=inbox:on}}">Inbox<span class="nav-end">{{badge|0}}</span></a>
  <a class="nav-item {{active=threads:on}}">Threads</a>
  {{children}}
</nav>`;

describe('expanding components', () => {
  const read = (name) => ({ nav: NAV, row: '<li class="row">{{label}} <ddd-component name="chip" text="{{label}}"></ddd-component></li>', chip: '<span class="chip">{{text}}</span>' })[name] ?? null;

  test('attributes, defaults, conditionals and children; the root is tagged and comments dropped', () => {
    const out = expandComponents('<body><ddd-component name="nav" active="threads"><a class="nav-item">Help</a></ddd-component></body>', '/x', { read });
    assert.match(out, /<nav data-component="nav" class="sidenav nav-x">/);
    assert.match(out, /<a class="nav-item ">Inbox<span class="nav-end">0<\/span><\/a>/);
    assert.match(out, /<a class="nav-item on">Threads<\/a>/);
    assert.match(out, /<a class="nav-item">Help<\/a>/);
    assert.ok(out.includes('<style>.nav-x { display: flex; }</style>'), 'its style comes along');
    assert.ok(!out.includes('<!--'), 'the doc comment is dropped');
    assert.ok(!out.includes('ddd-component'));
  });

  test('self-closing tags, nesting, and a visible box for a missing component', () => {
    const out = expandComponents('<ul><ddd-component name="row" label="Kept"/></ul><ddd-component name="nope"></ddd-component>', '/x', { read });
    assert.match(out, /<li data-component="row" class="row">Kept <span data-component="chip" class="chip">Kept<\/span><\/li>/);
    assert.match(out, /data-component-missing="nope"[^>]*>Missing component: components\/nope\.html/);
  });

  test('componentsIn lists the names a page uses', () => {
    assert.deepEqual(componentsIn('<ddd-component name="nav" active="x"></ddd-component><p><ddd-component name="row"/></p>').sort(), ['nav', 'row']);
  });
});

describe('the component library in a project', () => {
  let sb, dir, srv;
  before(async () => {
    sb = sandbox();
    dir = makeProject(sb.repo);
    writeFileSync(join(dir, 'components', 'nav.html'), NAV);
    for (const f of ['thread-composer--empty', 'history--default']) {
      const file = join(dir, 'mocks', `${f}.html`);
      writeFileSync(file, readFileSync(file, 'utf8').replace('<main>', '<ddd-component name="nav" active="threads"></ddd-component><main>'));
    }
    srv = await startServer({ dir, port: 0 });
  });
  after(() => srv?.close());

  test('the server serves a mock with its components in place, and the components themselves', async () => {
    const r = await http(srv.url + 'mocks/history--default.html');
    assert.equal(r.status, 200);
    assert.match(r.text, /<nav data-component="nav"/);
    assert.ok(!r.text.includes('<ddd-component'));
    assert.equal((await http(srv.url + 'components/nav.html')).text, NAV);
  });

  test('listComponents says who uses each one', () => {
    const [nav] = listComponents(dir, loadBoard(dir));
    assert.equal(nav.name, 'nav');
    assert.equal(nav.summary, 'The side nav: every top-level place. Attributes: active (inbox | threads), badge.');
    assert.deepEqual(nav.states.map((s) => `${s.screen}/${s.state}`), ['thread-composer/empty', 'history/default']);
  });

  test('a mark on a component: its job holds every screen that uses it, and the pack says to change the component', () => {
    const notes = loadNotes(dir);
    notes.screens['thread-composer'] = { note: '', states: { empty: { note: '', marks: [mark('m_nav', 1, { text: 'Threads should be bolder', target: { selector: 'nav > a:nth-of-type(2)', text: 'Threads', component: 'nav' } })] } } };
    saveNotes(dir, notes);
    const [job] = createJobs(dir, { screen: 'thread-composer' });
    assert.deepEqual(job.covers, ['history']);
    assert.deepEqual(jobCoverage(loadBoard(dir), job).screens, ['thread-composer', 'history']);
    const pack = contextPack(dir, job);
    assert.match(pack, /\[inside the shared component `nav`: components\/nav\.html\]/);
    assert.match(pack, /## Shared components/);
    assert.match(pack, /`nav`: .*components\/nav\.html — The side nav.*Used by 2 state\(s\) on 2 screen\(s\) \(thread-composer, history\), 1 of them on this screen/);
    assert.match(pack, /Change the component, not the mock/);
  });

  test('export writes mocks with the components in place, and the library beside them', async () => {
    const out = join(sb.base, 'export');
    await exportProject({ dir, out, shots: false });
    const html = readFileSync(join(out, 'mocks', 'history--default.html'), 'utf8');
    assert.match(html, /<nav data-component="nav"/);
    assert.equal(readFileSync(join(out, 'components', 'nav.html'), 'utf8'), NAV);
  });
});

describe('flagged for removal', () => {
  let sb, dir;
  before(() => {
    sb = sandbox();
    dir = makeProject(sb.repo);
  });

  test('a state flagged for removal: the pack says to remove it from the board and delete its file', () => {
    const notes = loadNotes(dir);
    notes.screens['thread-composer'] = { note: '', states: { 'two-pieces': { note: '', marks: [mark('m_rm', 1, { shape: 'remove', text: 'Remove this state: I don’t need it.', target: null })] } } };
    saveNotes(dir, notes);
    const [job] = createJobs(dir, { screen: 'thread-composer' });
    const pack = contextPack(dir, job);
    assert.match(pack, /1\. REMOVE this state: "Remove this state: I don’t need it\."/);
    assert.match(pack, /## Flagged for removal/);
    assert.match(pack, /- `two-pieces`: .*mocks\/thread-composer--two-pieces\.html/);
    assert.match(pack, /remove-state/);
  });

  test('a whole screen flagged: the pack says to remove the screen', () => {
    const notes = loadNotes(dir);
    notes.screens.history = { note: '', states: { default: { note: '', marks: [mark('m_rs', 1, { shape: 'remove', whole: true, text: '', target: null })] } } };
    saveNotes(dir, notes);
    const [job] = createJobs(dir, { screen: 'history' });
    const pack = contextPack(dir, job);
    assert.match(pack, /REMOVE this whole screen/);
    assert.match(pack, /flagged \*\*this whole screen\*\* \(`history`\) for removal.*remove-screen --screen history/);
  });
});
