// ==UserScript==
// @name         EBSi 맞춤대학 진단 - 합격예측 결과 덮어쓰기
// @namespace    local.ebsi.predict-overlay
// @version      1.1
// @description  진단 목록의 진단/점수를 [합격예측] 팝업 결과로 바꿔 표시
// @match        https://www.ebsi.co.kr/ebs/uea/ngf/retrievePassList.ebs*
// @grant        none
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/tak2-08/ebsi-predict-overlay/main/ebsi-predict-overlay.user.js
// @downloadURL  https://raw.githubusercontent.com/tak2-08/ebsi-predict-overlay/main/ebsi-predict-overlay.user.js
// ==/UserScript==

(() => {
  'use strict';

  const cache = new Map();               // 새로고침하면 비워짐
  let queue = Promise.resolve();         // 서버 부담을 줄이려고 한 건씩 요청
  const wait = ms => new Promise(r => setTimeout(r, ms));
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
    if (!cache.has(key)) {
      const job = queue.then(() => load(...args));
      queue = job.catch(() => {}).then(() => wait(300));
      cache.set(key, job);
      job.catch(() => cache.delete(key));
    }
    return cache.get(key);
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
        score.append(String(r.cut), em);
      }
      const note = document.createElement('small');
      note.textContent = '합격예측 기준';
      note.style.cssText = 'display:block;color:#999;font-size:11px';
      cell.replaceChildren(strong, score, note);
      cell.title = '원래 목록 표시: ' + original;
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
  const AUTO_LIMIT = 150;                // 이보다 많으면 버튼을 눌러야 시작
  let run = 0;

  const el = (tag, css, text) => {
    const e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text !== undefined) e.textContent = text;
    return e;
  };

  const status = el('div', 'position:fixed;left:12px;bottom:12px;z-index:99999;background:#222;color:#fff;padding:8px 12px;border-radius:6px;font-size:12px', '합격예측 스크립트 v1.1 작동 중');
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

  async function regroup(table, cells, gen) {
    const units = new Map();
    let shell = null;
    let missing = 0;

    for (const [i, c] of cells.entries()) {
      status.textContent = `모집단위 목록 읽는 중 ${i + 1}/${cells.length}`;
      let got = 0;
      for (let page = 1; got < c.count && page <= 20; page++) {
        const doc = await fetchList(c.code, c.gap, page);
        if (gen !== run) return;
        shell ||= doc;
        let added = 0;
        doc.querySelectorAll('.btn_predict').forEach(btn => {
          const a = args(btn);
          const row = btn.closest('div.tr');
          if (!a || !row || units.has(a.join('|'))) return;
          units.set(a.join('|'), { a, row, univ: c.univ });
          added++;
        });
        if (!added) break;
        got += added;
        await wait(200);
      }
      missing += Math.max(0, c.count - got);
    }

    const exam = document.querySelector('input[name=myExamCd]')?.value || '';
    let done = 0;
    for (const u of units.values()) {
      try { u.r = await get([...u.a, exam]); } catch (e) { u.r = { label: '확인 실패', level: '' }; }
      if (gen !== run) return;
      status.textContent = `합격예측 확인 중 ${++done}/${units.size}`;
    }

    render(table, [...units.values()], shell);
    status.textContent = `합격예측 기준 재분류 완료 (${units.size}건` + (missing ? `, 못 읽은 ${missing}건` : '') + ')';
  }

  function render(table, units, shell) {
    const groups = new Map();
    units.forEach(u => {
      if (!groups.has(u.r.label)) groups.set(u.r.label, { level: u.r.level, items: [] });
      groups.get(u.r.label).items.push(u);
    });
    // d-lvel 번호가 클수록 위험 → 원래 표처럼 위험한 쪽을 왼쪽에
    const ordered = [...groups].sort((a, b) => b[1].level.localeCompare(a[1].level));
    const colors = { '위험': '#e5483f', '상향': '#e8781f', '소신': '#1f9d45', '적정': '#c98a00', '안정': '#1a6fe0' };

    const box = el('div', 'display:flex;gap:4px;margin:8px 0;align-items:stretch');
    box.className = 'xp-summary';
    ordered.forEach(([label, g]) => {
      const color = colors[label] || '#555';
      const col = el('div', `flex:1;min-width:0;border-top:2px solid ${color};background:#fafafa`);
      col.append(el('div', `text-align:center;font-weight:bold;padding:12px;color:${color}`, `${label} (${g.items.length})`));
      const byUniv = new Map();
      g.items.forEach(u => byUniv.set(u.univ, [...(byUniv.get(u.univ) || []), u]));
      byUniv.forEach((list, univ) => {
        const b = el('button', 'display:flex;justify-content:space-between;width:100%;padding:10px 14px;border:0;border-top:1px solid #eee;background:none;cursor:pointer;color:#222');
        b.type = 'button';
        b.append(el('span', '', univ), el('em', 'color:#e5483f;font-style:normal', String(list.length)));
        b.addEventListener('click', () => show(list, shell));
        col.append(b);
      });
      box.append(col);
    });

    table.parentElement.querySelectorAll(':scope > .xp-summary').forEach(e => e.remove());
    table.before(box);
    table.style.display = 'none';
  }

  function show(list, shell) {
    const target = document.querySelector('#slctnList');
    if (!target || !shell) return;
    const copy = shell.body.cloneNode(true);
    copy.querySelectorAll('script, .list_short, .pagination').forEach(e => e.remove());
    const tbody = copy.querySelector('.tbody');
    if (!tbody) return;
    tbody.replaceChildren(...list.map(u => u.row.cloneNode(true)));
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
      status.textContent = '재분류 실패: 원래 표를 그대로 둡니다';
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
