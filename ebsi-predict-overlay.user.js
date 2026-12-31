// ==UserScript==
// @name         EBSi 맞춤대학 진단 - 합격예측 결과 덮어쓰기
// @namespace    local.ebsi.predict-overlay
// @version      1.4
// @description  진단 목록의 진단/점수를 [합격예측] 팝업 결과로 바꿔 표시
// @match        https://www.ebsi.co.kr/ebs/uea/ngf/retrievePassList.ebs*
// @grant        none
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/tak2-08/ebsi-predict-overlay/main/ebsi-predict-overlay.user.js
// @downloadURL  https://raw.githubusercontent.com/tak2-08/ebsi-predict-overlay/main/ebsi-predict-overlay.user.js
// ==/UserScript==

(() => {
  'use strict';

  const PARALLEL = 12;                   // 동시 요청 수 (18건은 더 빨라지지 않았음)
  const TTL = 12 * 60 * 60 * 1000;       // 저장한 결과의 유효 시간 (12시간)
  const STORE = 'xp-cache-v1';
  const pending = new Map();
  const wait = ms => new Promise(r => setTimeout(r, ms));

  // 성적이 바뀌면 지난 결과를 쓰지 않도록 성적표 내용을 지문으로 저장
  const fingerprint = () => [
    document.querySelector('input[name=myExamCd]')?.value || '',
    document.querySelector('.score-summary__table')?.textContent.replace(/\s+/g, ' ').trim() || '',
  ].join('|');

  let store;
  const db = () => {
    const fp = fingerprint();
    if (!store) {
      try { store = JSON.parse(localStorage.getItem(STORE)); } catch (e) { store = null; }
    }
    if (!store || store.fp !== fp || Date.now() - store.t > TTL) {
      store = { fp, t: Date.now(), popup: {}, list: {} };
    }
    return store;
  };

  let saveTimer;
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try { localStorage.setItem(STORE, JSON.stringify(store)); } catch (e) { console.warn('[합격예측 덮어쓰기] 캐시 저장 실패', e); }
    }, 300);
  };

  let active = 0;
  const waiting = [];
  async function limit(job) {
    while (active >= PARALLEL) await new Promise(r => waiting.push(r));
    active++;
    try { return await job(); } finally { active--; waiting.shift()?.(); }
  }
  const num = el => {
    const m = el && el.textContent.replace(/,/g, '').match(/\(\s*(-?[\d.]+)\s*\)/);
    return m ? Number(m[1]) : null;
  };

  async function load(y, yn, sk, exam) {
    const url = new URL('/ebs/uea/ngf/retrieveSlctnPopup.ebs', location.origin);
    url.search = new URLSearchParams({ param1: y, param2: yn, param3: sk, param4: exam });
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
    const diag = doc.querySelector('span.diagnose');
    if (!diag) throw new Error('진단 항목 없음');
    return {
      label: diag.textContent.trim(),
      level: [...diag.classList].find(c => /^d-lvel/.test(c)) || '',
      mine: num(doc.querySelector('.process_bar .process_value')),
      cut: num(doc.querySelector('.process_target .process_value')),
    };
  }

  function get(args) {
    const key = args.join('|');
    const hit = db().popup[key];
    if (hit) return Promise.resolve(hit);
    if (!pending.has(key)) {
      // 실패하면 1초 쉬고 한 번만 다시 시도
      pending.set(key, limit(() => load(...args).catch(() => wait(1000).then(() => load(...args))))
        .then(r => { db().popup[key] = r; save(); return r; })
        .finally(() => pending.delete(key)));
    }
    return pending.get(key);
  }

  async function apply(btn) {
    const cell = btn.closest('div.tr')?.querySelector('li.sub_td.colu');
    if (!cell || cell.dataset.predict) return;
    const m = (btn.getAttribute('onclick') || '')
      .match(/fnPopupSlctn\(\s*'([^']*)'\s*,\s*'([^']*)'\s*,\s*'([^']*)'/);
    if (!m) return;
    const exam = document.querySelector('input[name=myExamCd]')?.value || '';

    cell.dataset.predict = 'loading';
    const original = cell.textContent.replace(/\s+/g, ' ').trim();
    const badge = cell.querySelector('strong');
    if (badge) badge.style.opacity = '0.3';

    try {
      const r = await get([m[1], m[2], m[3], exam]);
      const strong = document.createElement('strong');
      strong.className = r.level;
      strong.textContent = r.label;
      const score = document.createElement('span');
      if (r.cut !== null && r.mine !== null) {
        const diff = Math.round((r.mine - r.cut) * 100) / 100;
        const em = document.createElement('em');
        em.textContent = `(${diff > 0 ? '+' : ''}${diff.toFixed(2)})`;
        em.style.color = diff >= 0 ? '#1a6fe0' : '#e5483f';
        score.append(String(Math.round(r.cut * 100) / 100), em);
      }
      cell.replaceChildren(strong, ' ', score);
      cell.title = '합격예측 기준 · 원래 목록 표시: ' + original;
      cell.dataset.predict = 'done';
    } catch (e) {
      if (badge) badge.style.opacity = '';
      const note = document.createElement('small');
      note.textContent = '합격예측 확인 실패 (원래 값)';
      note.style.cssText = 'display:block;color:#e5483f;font-size:11px';
      cell.append(note);
      cell.dataset.predict = 'fail';
      console.warn('[합격예측 덮어쓰기]', e);
    }
  }


  // ── '구간으로 보기' 표를 합격예측 결과로 다시 분류 ──
  const AUTO_LIMIT = 500;                // 이보다 많으면 버튼을 눌러야 시작
  let run = 0;

  const el = (tag, css, text) => {
    const e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text !== undefined) e.textContent = text;
    return e;
  };

  const status = el('div', 'position:fixed;left:12px;bottom:12px;z-index:99999;background:#222;color:#fff;padding:8px 12px;border-radius:6px;font-size:12px', '합격예측 스크립트 v1.4 작동 중');
  document.body.append(status);

  const args = btn => (btn.getAttribute('onclick') || '')
    .match(/fnPopupSlctn\(\s*'([^']*)'\s*,\s*'([^']*)'\s*,\s*'([^']*)'/)?.slice(1);

  async function fetchList(code, gap, page) {
    const body = new URLSearchParams(new FormData(document.querySelector('#schFrm')));
    body.set('schUnivCd', code);
    body.set('schGapInt', gap);
    body.set('pageNumSlctn', page);
    const res = await fetch('/ebs/uea/ngf/retrieveSlctnListAjax.ebs', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
      body,
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return new DOMParser().parseFromString(await res.text(), 'text/html');
  }

  const parse = html => new DOMParser().parseFromString(html, 'text/html');

  // 한 칸(대학 x 구간)의 모집단위 목록. 검색 조건이 같으면 저장본 사용
  async function cellList(c) {
    const form = new FormData(document.querySelector('#schFrm'));
    const cond = ['schSlctn', 'schMtk1', 'schKwd', 'schLwet1', 'schLwet2', 'schLwet3']
      .map(n => form.getAll(n).join(',')).join(';');
    const key = [c.code, c.gap, c.count, cond].join('|');
    const hit = db().list[key];
    if (hit) return hit;

    const rows = new Map();
    let shell = '';
    for (let page = 1; rows.size < c.count && page <= 20; page++) {
      const doc = await limit(() => fetchList(c.code, c.gap, page));
      const before = rows.size;
      doc.querySelectorAll('.btn_predict').forEach(btn => {
        const a = args(btn);
        const row = btn.closest('div.tr');
        if (a && row) rows.set(a.join('|'), { a, html: row.outerHTML });
      });
      if (!shell) {
        doc.querySelectorAll('script, .tbody > *').forEach(e => e.remove());
        shell = doc.body.innerHTML;
      }
      if (rows.size === before) break;
    }
    const result = { rows: [...rows.values()], shell };
    if (result.rows.length >= c.count) { db().list[key] = result; save(); }
    return result;
  }

  async function regroup(table, cells, gen) {
    const began = performance.now();
    status.textContent = '모집단위 목록 읽는 중';
    const lists = await Promise.all(cells.map(cellList));
    if (gen !== run) return;

    const units = new Map();
    let missing = 0;
    lists.forEach((l, i) => {
      missing += Math.max(0, cells[i].count - l.rows.length);
      l.rows.forEach(r => units.set(r.a.join('|'), { ...r, univ: cells[i].univ }));
    });

    const exam = document.querySelector('input[name=myExamCd]')?.value || '';
    let done = 0;
    let painted = 0;
    table.style.opacity = '0.6';         // 채우는 중에는 흐리게
    await Promise.all([...units.values()].map(async u => {
      try { u.r = await get([...u.a, exam]); } catch (e) { u.r = { label: '확인 실패', level: '' }; }
      if (gen !== run) return;
      status.textContent = `합격예측 확인 중 ${++done}/${units.size}`;
      // 0.5초마다 지금까지 받은 결과를 표에 반영
      if (performance.now() - painted > 500) {
        const ready = [...units.values()].filter(x => x.r?.level);
        if (ready.length) {
          painted = performance.now();
          render(table, ready, lists[0]?.shell);
        }
      }
    }));
    if (gen !== run) return;

    render(table, [...units.values()], lists[0]?.shell);
    table.style.opacity = '';
    const sec = ((performance.now() - began) / 1000).toFixed(1);
    status.textContent = `재분류 완료 ${units.size}건 · ${sec}초` + (missing ? ` · 못 읽은 ${missing}건` : '') + ' ';
    const again = el('button', 'margin-left:8px;border:1px solid #777;background:none;color:#fff;border-radius:4px;cursor:pointer;font-size:11px', '새로 확인');
    again.type = 'button';
    again.addEventListener('click', () => { clearTimeout(saveTimer); localStorage.removeItem(STORE); location.reload(); });
    status.append(again);
    setTimeout(() => {
      if (gen !== run) return;
      again.textContent = '↻';
      again.title = '합격예측 다시 확인';
      status.replaceChildren(again);
      status.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:99999;background:#222;border-radius:6px;padding:3px;opacity:.45';
      again.style.margin = '0';
    }, 5000);
  }

  // 원래 표(제목줄·칸·클래스)를 그대로 두고 칸 내용만 바꿔 끼움
  // 원래 표는 3칸이라 위험·상향 → 위험, 소신 → 소신, 적정·안정 → 안정
  const column = level => (level >= 'd-lvel04' ? 0 : level === 'd-lvel03' ? 1 : 2);

  function render(table, units, shell) {
    const cols = [...table.querySelectorAll('.grade-summary__result-col')];
    const sample = table.querySelector('.grade-summary__result-cell:not(.placeholder)');
    if (cols.length !== 3 || !sample) throw new Error('표 구조가 달라짐');

    const groups = [new Map(), new Map(), new Map()];
    units.filter(u => u.r.level).forEach(u => {
      const g = groups[column(u.r.level)];
      g.set(u.univ, [...(g.get(u.univ) || []), u]);
    });

    // 칸 수는 짝수(2열)이고, 원래보다 적어지지 않게
    const longest = Math.max(...groups.map(g => g.size), ...cols.map(c => c.children.length));
    const size = longest + (longest % 2);

    cols.forEach((col, k) => {
      const classes = [...col.children].map(c => c.className.replace(/\bplaceholder\b/, '').trim());
      const blank = col.querySelector('.placeholder')?.innerHTML || '';
      const entries = [...groups[k]].sort((a, b) => a[0].localeCompare(b[0], 'ko'));
      const cells = Array.from({ length: size }, (_, i) => {
        const cell = sample.cloneNode(true);
        cell.removeAttribute('onclick');
        cell.className = classes[Math.min(i, classes.length - 1)] || 'grade-summary__result-cell';
        const entry = entries[i];
        if (!entry) {
          cell.classList.add('placeholder');
          cell.innerHTML = blank;
          return cell;
        }
        const [univ, list] = entry;
        cell.querySelector('.grade-summary__result-univ').textContent = univ;
        cell.querySelector('.grade-summary__result-count').textContent = list.length;
        cell.addEventListener('click', e => { e.preventDefault(); show(list, shell); });
        return cell;
      });
      col.replaceChildren(...cells);
    });
  }

  function show(list, shell) {
    const target = document.querySelector('#slctnList');
    if (!target || !shell) return;
    const copy = parse(shell).body;
    copy.querySelectorAll('script, .list_short, .pagination').forEach(e => e.remove());
    const tbody = copy.querySelector('.tbody');
    if (!tbody) return;
    tbody.innerHTML = list.map(u => u.html).join('');
    const head = copy.querySelector('[class*="table-header"]');
    head?.querySelectorAll('*').forEach(e => {
      if (!e.children.length && /\d+\s*건/.test(e.textContent)) e.textContent = e.textContent.replace(/\d+(?=\s*건)/, list.length);
    });
    target.replaceChildren(...copy.childNodes);
    target.scrollIntoView({ behavior: 'smooth' });
  }

  function watchSummary() {
    const body = document.querySelector('.grade-summary__result-body');
    if (!body || body.dataset.xp) return;
    const cells = [...body.querySelectorAll('.grade-summary__result-cell')].map(c => {
      const m = (c.getAttribute('onclick') || '').match(/fnSchSlctnInit\(\s*'([^']*)'\s*,\s*'([^']*)'/);
      return m && {
        code: m[1], gap: m[2],
        univ: c.querySelector('.grade-summary__result-univ')?.textContent.trim() || m[1],
        count: Number(c.querySelector('.grade-summary__result-count')?.textContent) || 0,
      };
    }).filter(Boolean);
    if (!cells.length) return;
    body.dataset.xp = '1';
    const gen = ++run;
    // 제목줄(위험/소신/안정)까지 함께 감싸는 영역을 통째로 교체
    const table = body.parentElement;
    const total = cells.reduce((n, c) => n + c.count, 0);
    const start = () => regroup(table, cells, gen).catch(e => {
      table.style.opacity = '';
      status.textContent = '재분류 실패: 새로고침하면 원래 표가 보입니다';
      console.warn('[합격예측 덮어쓰기]', e);
    });
    if (total <= AUTO_LIMIT) return start();
    status.textContent = `${total}건: 여기를 누르면 재분류 시작`;
    status.style.cursor = 'pointer';
    status.onclick = () => { status.onclick = null; start(); };
  }

  const scan = () => {
    document.querySelectorAll('.btn_predict').forEach(apply);
    watchSummary();
  };
  new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
  scan();
})();
