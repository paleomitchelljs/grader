/**
 * "202 peer review" tab: reads BIO202 presentation score sheets.
 *
 * Each scanned page is one reviewer's sheet; columns are presenters, rows are
 * criteria. Clicking a bubble on the page sets that cell (clicking the
 * selected bubble clears it); every fix lands directly in the downloads.
 */

import { parseClassList, parsePresLayout, type PresLayout } from './layout';
import { reviewsCsv, summarize, summaryCsv } from './output';
import { processPresentationScan } from './process';
import { PX_PER_MM } from './scan';
import { cellKey, pres, type PresPage } from './session';

const LABELS: Record<string, string> = {
  phenomenon: 'Phenomenon',
  example: 'Example',
  test: 'Test',
  knowledge: 'Knowledge',
  learned: 'Learned',
  overall: 'Overall',
  final: 'On final',
};
const label = (id: string) => LABELS[id] ?? id;

type Hit = { qi: number; ci: number; vi: number; x: number; y: number; r: number };

export function mountPeerPanel(root: HTMLElement): () => void {
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="panel">
      <h2>202 presentation peer review</h2>
      <div class="form-row">
        <label for="pr-pdf">Scanned sheets (PDF):</label>
        <input type="file" id="pr-pdf" accept=".pdf,application/pdf" />
      </div>
      <div class="form-row">
        <label for="pr-layout">Sheet layout (JSON):</label>
        <input type="file" id="pr-layout" accept=".json,application/json" />
        <span class="file-display" data-role="layout-name"></span>
      </div>
      <div class="form-row">
        <label for="pr-class">Class list (TXT):</label>
        <input type="file" id="pr-class" accept=".txt,.tsv,.csv,text/plain" />
        <span class="file-display" data-role="class-name"></span>
      </div>
      <p class="small-note">
        The layout JSON is the one <code>make_sheets.py</code> writes next to each
        sheet; it supplies the presenter names and bubble positions. The class
        list is one student per line; anything after a tab is ignored.
      </p>
      <button class="primary" data-role="run">Read sheets</button>
      <span class="small-note" data-role="busy" style="margin-left:12px;"></span>
      <details style="margin-top:12px;"><summary class="small-note">Log</summary>
        <div class="progress-log" data-role="log"></div>
      </details>
    </div>
    <div data-role="review"></div>
    <div data-role="summary"></div>
  `;
  root.appendChild(wrap);

  const $ = <T extends HTMLElement>(sel: string) => wrap.querySelector<T>(sel)!;
  const pdfIn = $<HTMLInputElement>('#pr-pdf');
  const layoutIn = $<HTMLInputElement>('#pr-layout');
  const classIn = $<HTMLInputElement>('#pr-class');

  pdfIn.addEventListener('change', () => pres.update({ pdfFile: pdfIn.files?.[0] ?? null }));
  layoutIn.addEventListener('change', async () => {
    const f = layoutIn.files?.[0];
    if (!f) return;
    try {
      const layout = parsePresLayout(await f.text());
      if (pres.state.layout && pres.state.pages.length && !sameShape(pres.state.layout, layout)) {
        pres.update({ pages: [] });
      }
      pres.update({ layout, layoutName: f.name });
      pres.log(`Layout ${f.name}: ${layout.date}, presenters ${layout.columns.map(c => c.presenter).join(', ')}`);
    } catch (err) {
      pres.log(`Layout error: ${err instanceof Error ? err.message : String(err)}`, 'err');
    }
  });
  classIn.addEventListener('change', async () => {
    const f = classIn.files?.[0];
    if (!f) return;
    const classList = parseClassList(await f.text());
    pres.update({ classList, classListName: f.name });
    pres.log(`Class list ${f.name}: ${classList.length} students`);
  });

  $('[data-role="run"]').addEventListener('click', async () => {
    if (!pres.state.pdfFile) return pres.log('Choose the scanned PDF first.', 'warn');
    if (!pres.state.layout) return pres.log('Choose the sheet layout JSON first.', 'warn');
    await processPresentationScan();
  });

  const review = $('[data-role="review"]');
  const summary = $('[data-role="summary"]');
  let reviewMounted: ReturnType<typeof mountReview> | null = null;

  const render = () => {
    $('[data-role="layout-name"]').textContent = pres.state.layoutName ?? '';
    $('[data-role="class-name"]').textContent = pres.state.classListName ?? '';
    $('[data-role="busy"]').textContent = pres.state.busy ?? '';
    $<HTMLButtonElement>('[data-role="run"]').disabled = pres.state.busy != null;
    const log = $('[data-role="log"]');
    log.innerHTML = '';
    for (const { kind, text } of pres.state.log) {
      const line = document.createElement('div');
      line.textContent = text;
      if (kind !== 'info') line.className = kind === 'err' ? 'line-err' : 'line-warn';
      log.appendChild(line);
    }

    const ready = pres.state.layout && pres.state.pages.length > 0;
    if (ready && !reviewMounted) reviewMounted = mountReview(review);
    if (!ready && reviewMounted) { reviewMounted.destroy(); reviewMounted = null; review.innerHTML = ''; }
    reviewMounted?.render();
    renderSummary(summary);
  };

  const unsub = pres.subscribe(render);
  render();
  return () => { unsub(); reviewMounted?.destroy(); };
}

function sameShape(a: PresLayout, b: PresLayout): boolean {
  return a.columns.length === b.columns.length &&
    a.questions.length === b.questions.length &&
    a.questions.every((q, i) => q.values.length === b.questions[i]!.values.length);
}

function mountReview(root: HTMLElement) {
  root.innerHTML = `
    <div class="review-layout peer-layout">
      <div class="review-pagelist" data-role="pagelist"></div>
      <div class="review-canvas-wrap" data-role="canvas-wrap"><canvas></canvas></div>
      <div class="review-sidebar peer-sidebar" data-role="sidebar"></div>
    </div>`;
  const pagelist = root.querySelector<HTMLElement>('[data-role="pagelist"]')!;
  const canvasWrap = root.querySelector<HTMLElement>('[data-role="canvas-wrap"]')!;
  const canvas = canvasWrap.querySelector('canvas')!;
  const sidebar = root.querySelector<HTMLElement>('[data-role="sidebar"]')!;

  let hits: Hit[] = [];
  let bitmap: { page: PresPage; bmp: ImageBitmap } | null = null;
  let drawToken = 0;

  canvas.addEventListener('click', (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) * (canvas.width / rect.width);
    const y = (e.clientY - rect.top) * (canvas.height / rect.height);
    let best: Hit | null = null;
    let bestD = Infinity;
    for (const h of hits) {
      const d = Math.hypot(h.x - x, h.y - y);
      if (d < h.r * 1.4 && d < bestD) { best = h; bestD = d; }
    }
    if (!best) return;
    const page = pres.state.pages[pres.state.current]!;
    const cur = page.edited[best.qi]![best.ci];
    pres.setCell(pres.state.current, best.qi, best.ci, cur === best.vi ? null : best.vi);
  });

  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    const { current, pages } = pres.state;
    if (e.key === 'ArrowLeft' && current > 0) { pres.update({ current: current - 1 }); e.preventDefault(); }
    if (e.key === 'ArrowRight' && current < pages.length - 1) { pres.update({ current: current + 1 }); e.preventDefault(); }
  };
  window.addEventListener('keydown', onKey);
  const onResize = () => render();
  window.addEventListener('resize', onResize);

  async function drawCanvas(page: PresPage) {
    const token = ++drawToken;
    if (!bitmap || bitmap.page !== page) {
      const bmp = await createImageBitmap(page.image);
      if (token !== drawToken) { bmp.close(); return; }
      bitmap?.bmp.close();
      bitmap = { page, bmp };
    }
    const layout = pres.state.layout!;
    const bubR = (layout.bubbleDiameter / 2) * PX_PER_MM;
    let maxY = 0;
    for (const q of layout.questions) for (const pts of q.bubbles.values()) for (const b of pts) maxY = Math.max(maxY, b.y);
    // Show the name line through the bottom of the table, not the whole page.
    const sx = 8 * PX_PER_MM;
    const sy = 22 * PX_PER_MM;
    const sw = page.width - 2 * sx;
    const sh = Math.min(page.height, (maxY + 8) * PX_PER_MM) - sy;
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap.bmp, sx, sy, sw, sh, 0, 0, sw, sh);

    hits = [];
    layout.questions.forEach((q, qi) => {
      layout.columns.forEach(({ col }, ci) => {
        const pts = q.bubbles.get(col) ?? [];
        const ed = page.edited[qi]![ci];
        const det = page.detected[qi]![ci];
        pts.forEach((b, vi) => {
          const x = b.x * PX_PER_MM - sx;
          const y = b.y * PX_PER_MM - sy;
          hits.push({ qi, ci, vi, x, y, r: bubR });
          if (ed === vi) {
            ctx.fillStyle = 'rgba(0, 80, 157, 0.30)';
            ctx.strokeStyle = 'rgb(0, 80, 157)';
            ctx.lineWidth = 4;
            ctx.beginPath(); ctx.arc(x, y, bubR + 3, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
          } else if (det === vi) {
            ctx.strokeStyle = 'rgb(180, 30, 30)';
            ctx.lineWidth = 3;
            ctx.setLineDash([6, 5]);
            ctx.beginPath(); ctx.arc(x, y, bubR + 3, 0, 2 * Math.PI); ctx.stroke();
            ctx.setLineDash([]);
          }
        });
        if (page.flags[qi]![ci] && !page.touched.has(cellKey(qi, ci)) && pts.length) {
          const xs = pts.map(b => b.x * PX_PER_MM - sx);
          const ys = pts.map(b => b.y * PX_PER_MM - sy);
          const pad = bubR + 8;
          ctx.strokeStyle = 'rgb(214, 120, 0)';
          ctx.lineWidth = 5;
          ctx.strokeRect(Math.min(...xs) - pad, Math.min(...ys) - pad,
            Math.max(...xs) - Math.min(...xs) + 2 * pad, Math.max(...ys) - Math.min(...ys) + 2 * pad);
        }
      });
    });

    const avail = canvasWrap.clientWidth - 2 * 12 - 4;
    const scale = Math.min(1, avail / sw);
    canvas.style.width = `${Math.round(sw * scale)}px`;
    canvas.style.height = `${Math.round(sh * scale)}px`;
  }

  function render() {
    const { pages, current, layout } = pres.state;
    const page = pages[current];
    if (!page || !layout) return;
    renderPageList(pagelist);
    void drawCanvas(page);
    renderSidebar(sidebar, page, layout);
  }

  return {
    render,
    destroy() {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
      bitmap?.bmp.close();
    },
  };
}

function openFlags(page: PresPage): number {
  let n = 0;
  page.flags.forEach((row, qi) => row.forEach((f, ci) => { if (f && !page.touched.has(cellKey(qi, ci))) n++; }));
  return n;
}

function renderPageList(root: HTMLElement) {
  const { pages, current } = pres.state;
  const scrollTop = root.scrollTop;
  root.innerHTML = '';
  pages.forEach((p, i) => {
    const row = document.createElement('div');
    row.className = 'page-item' + (i === current ? ' active' : '');
    const n = openFlags(p);
    row.innerHTML = `
      <div><div>Page ${p.pageNum}</div><div class="score-chip"></div></div>
      <div class="score-chip ${n ? 'peer-flag-chip' : ''}">${n ? `${n} flag${n === 1 ? '' : 's'}` : ''}</div>`;
    row.querySelector('.score-chip')!.textContent = p.reviewer ?? '(unassigned)';
    row.addEventListener('click', () => pres.update({ current: i }));
    root.appendChild(row);
  });
  root.scrollTop = scrollTop;
}

function renderSidebar(root: HTMLElement, page: PresPage, layout: PresLayout) {
  root.innerHTML = '';
  const { classList, pages, current } = pres.state;

  const name = document.createElement('div');
  name.className = 'name-panel';
  const crop = document.createElement('canvas');
  crop.className = 'name-crop';
  crop.width = page.nameCrop.width;
  crop.height = page.nameCrop.height;
  crop.getContext('2d')!.drawImage(page.nameCrop, 0, 0);
  name.appendChild(crop);

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'name-picker';
  input.placeholder = classList ? 'Reviewer…' : 'Load a class list to pick names';
  input.value = page.reviewer ?? '';
  input.setAttribute('list', 'peer-class-list');
  const dl = document.createElement('datalist');
  dl.id = 'peer-class-list';
  for (const n of classList ?? []) {
    const o = document.createElement('option');
    o.value = n;
    dl.appendChild(o);
  }
  input.addEventListener('change', () => {
    const v = input.value.trim();
    pres.setReviewer(current, v || null);
  });
  name.appendChild(input);
  name.appendChild(dl);

  const warnings: string[] = [];
  if (page.reviewer) {
    if (classList && !classList.includes(page.reviewer)) warnings.push('Not on the class list.');
    const dupes = pages.filter((p, i) => i !== current && p.reviewer === page.reviewer).map(p => p.pageNum);
    if (dupes.length) warnings.push(`Also assigned to page ${dupes.join(', ')}.`);
    const selfCol = layout.columns.findIndex(c => c.presenter === page.reviewer);
    if (selfCol >= 0 && page.edited.some(row => row[selfCol] != null)) {
      warnings.push('Scored their own presentation.');
    }
  }
  for (const w of [...warnings, ...page.notes]) {
    const d = document.createElement('div');
    d.className = 'small-note';
    d.textContent = w;
    if (warnings.includes(w)) d.style.color = 'var(--err)';
    name.appendChild(d);
  }
  root.appendChild(name);

  const tableWrap = document.createElement('div');
  tableWrap.className = 'answers-panel';
  const table = document.createElement('table');
  table.className = 'answers-table peer-table';
  const head = document.createElement('tr');
  head.innerHTML = '<th></th>';
  for (const c of layout.columns) {
    const th = document.createElement('th');
    th.textContent = c.presenter.split(' ')[0] ?? c.presenter;
    th.title = c.presenter;
    head.appendChild(th);
  }
  const thead = document.createElement('thead');
  thead.appendChild(head);
  table.appendChild(thead);
  const tbody = document.createElement('tbody');
  layout.questions.forEach((q, qi) => {
    const tr = document.createElement('tr');
    const th = document.createElement('td');
    th.textContent = label(q.id);
    tr.appendChild(th);
    layout.columns.forEach((_, ci) => {
      const td = document.createElement('td');
      td.className = 'letter-cell';
      const idx = page.edited[qi]![ci];
      td.textContent = idx == null ? '–' : String(q.values[idx]);
      const flag = page.flags[qi]![ci];
      if (flag && !page.touched.has(cellKey(qi, ci))) { td.classList.add('peer-flag'); td.title = flag; }
      if (idx !== page.detected[qi]![ci]) td.classList.add('peer-edited');
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  tableWrap.appendChild(table);
  const hint = document.createElement('p');
  hint.className = 'small-note';
  hint.textContent = 'Click a bubble on the sheet to set that score; click the selected one to clear it. Orange boxes need a look; a dashed red ring marks the original reading after an edit.';
  tableWrap.appendChild(hint);
  root.appendChild(tableWrap);

  const nav = document.createElement('div');
  nav.className = 'download-row';
  const prev = document.createElement('button');
  prev.className = 'secondary';
  prev.textContent = '← Prev';
  prev.disabled = current <= 0;
  prev.addEventListener('click', () => pres.update({ current: current - 1 }));
  const next = document.createElement('button');
  next.className = 'secondary';
  next.textContent = 'Next →';
  next.disabled = current >= pages.length - 1;
  next.addEventListener('click', () => pres.update({ current: current + 1 }));
  nav.append(prev, next);
  root.appendChild(nav);
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderSummary(root: HTMLElement) {
  const { layout, pages, classList } = pres.state;
  root.innerHTML = '';
  if (!layout || pages.length === 0) return;

  const panel = document.createElement('div');
  panel.className = 'panel';
  panel.style.marginTop = '16px';
  panel.innerHTML = '<h2>Summary &amp; download</h2>';

  const unassigned = pages.filter(p => !p.reviewer).length;
  const flags = pages.reduce((s, p) => s + openFlags(p), 0);
  const status = document.createElement('p');
  status.className = 'small-note';
  status.textContent = `${pages.length} sheets, ${unassigned} without a reviewer, ${flags} unresolved flag${flags === 1 ? '' : 's'}.`;
  panel.appendChild(status);
  if (classList) {
    const seen = new Set(pages.map(p => p.reviewer));
    const missing = classList.filter(n => !seen.has(n));
    if (missing.length) {
      const m = document.createElement('p');
      m.className = 'small-note';
      m.textContent = `No sheet assigned for: ${missing.join(', ')}`;
      panel.appendChild(m);
    }
  }

  const table = document.createElement('table');
  table.className = 'stats-table';
  const head = document.createElement('tr');
  for (const h of ['Presenter', 'n', ...layout.questions.map(q => label(q.id))]) {
    const th = document.createElement('th');
    th.textContent = h;
    head.appendChild(th);
  }
  table.appendChild(head);
  for (const s of summarize(layout, pages)) {
    const tr = document.createElement('tr');
    for (const v of [s.presenter, String(s.n), ...s.means.map(m => (m == null ? '–' : m.toFixed(2)))]) {
      const td = document.createElement('td');
      td.textContent = v;
      tr.appendChild(td);
    }
    table.appendChild(tr);
  }
  panel.appendChild(table);

  const row = document.createElement('div');
  row.className = 'download-row';
  const b1 = document.createElement('button');
  b1.className = 'primary';
  b1.textContent = 'Download reviews CSV';
  b1.addEventListener('click', () => download(`${layout.date}_peer_reviews.csv`, reviewsCsv(layout, pres.state.pages)));
  const b2 = document.createElement('button');
  b2.className = 'secondary';
  b2.textContent = 'Download summary CSV';
  b2.addEventListener('click', () => download(`${layout.date}_peer_summary.csv`, summaryCsv(layout, pres.state.pages)));
  row.append(b1, b2);
  panel.appendChild(row);
  const note = document.createElement('p');
  note.className = 'small-note';
  note.textContent = 'Reviews CSV: one row per reviewer x presenter (On final: 1 = yes, 0 = no). Summary: per-presenter means over reviewers who marked each item.';
  panel.appendChild(note);
  root.appendChild(panel);
}
