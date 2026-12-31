// ==UserScript==
// @name         EBSi 맞춤대학 진단 - 합격예측 결과 덮어쓰기
// @namespace    local.ebsi.predict-overlay
// @version      1.0
// @description  진단 목록의 진단/점수를 [합격예측] 팝업 결과로 바꿔 표시
// @match        https://www.ebsi.co.kr/ebs/uea/ngf/retrievePassList.ebs*
// @grant        none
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

  const scan = () => document.querySelectorAll('.btn_predict').forEach(apply);
  new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
  scan();
})();
