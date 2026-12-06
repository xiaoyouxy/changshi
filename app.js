(() => {
  'use strict';

  const KEY = 'csxb-v2';
  const DAILY_GOAL = 20;
  const DAILY_SIZE = 10;
  const RING_C = 2 * Math.PI * 52;
  const Q = window.QUESTIONS;
  const BOOKS = window.BOOKS;
  const byId = Object.fromEntries(Q.map((q) => [q.id, q]));
  const bookName = (id) => BOOKS.find((b) => b.id === id).name;
  const TYPE = { single: '单选', judge: '判断', fill: '填空' };
  const MARK = { updated: '法规/数据更新', fixed: '已修订', disputed: '存疑' };
  const WEEKDAY = ['日', '一', '二', '三', '四', '五', '六'];
  const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = (sel) => document.querySelector(sel);

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const norm = (s) => String(s).replace(/[\s《》“”"'‘’（）()。，,.]/g, '').toLowerCase();
  const shuffle = (arr) => {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };

  // ---------- 数据：只存 log 和 theme，其余全部由 derive(log) 得出 ----------

  const state = load();
  function load() {
    const base = { log: [], theme: 'light' };
    try {
      const d = JSON.parse(localStorage.getItem(KEY));
      if (d && Array.isArray(d.log)) return { log: d.log, theme: d.theme === 'dark' ? 'dark' : 'light' };
    } catch { /* 无记录或损坏，用空状态 */ }
    return base;
  }
  const save = () => localStorage.setItem(KEY, JSON.stringify(state));

  const dayKey = (t) => {
    const d = new Date(t);
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  };

  function derive(log) {
    const last = {};
    const days = {};
    let ok = 0;
    for (const a of log) {
      if (!byId[a.id]) continue;
      last[a.id] = a.ok;
      const k = dayKey(a.t);
      days[k] = (days[k] || 0) + 1;
      if (a.ok) ok += 1;
    }
    const status = {};
    const byBook = Object.fromEntries(BOOKS.map((b) => [b.id, { total: 0, mastered: 0, wrong: 0 }]));
    const mastered = [];
    const wrong = [];
    for (const q of Q) {
      const st = last[q.id] === undefined ? 'new' : last[q.id] ? 'mastered' : 'wrong';
      status[q.id] = st;
      byBook[q.book].total += 1;
      if (st === 'mastered') { mastered.push(q.id); byBook[q.book].mastered += 1; }
      if (st === 'wrong') { wrong.push(q.id); byBook[q.book].wrong += 1; }
    }
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const todayCount = days[dayKey(today)] || 0;
    const week = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
      week.push({ n: days[dayKey(d)] || 0, wd: d.getDay(), today: i === 0 });
    }
    let streak = 0;
    const cur = new Date(today);
    if (!todayCount) cur.setDate(cur.getDate() - 1);
    while (days[dayKey(cur)]) { streak += 1; cur.setDate(cur.getDate() - 1); }
    const attempts = Object.values(days).reduce((a, n) => a + n, 0);
    return {
      status, byBook, mastered, wrong, todayCount, streak, week, attempts,
      accuracy: attempts ? Math.round((ok / attempts) * 100) : null,
    };
  }

  // ---------- 练习模式注册表 ----------

  const scope = (book, f = () => true) => Q.filter((q) => (!book || q.book === book) && f(q));
  const ids = (list) => shuffle(list).map((q) => q.id);
  const MODES = [
    { id: 'quiz', name: '刷题', desc: '单选与判断，答完即看解析', pool: (d, b) => ids(scope(b, (q) => q.type !== 'fill')) },
    { id: 'flash', name: '翻卡自测', desc: '先在心里答，再翻面自评', pool: (d, b) => ids(scope(b)) },
    { id: 'fill', name: '填空默写', desc: '默写关键词，自动比对', pool: (d, b) => ids(scope(b, (q) => q.type === 'fill')) },
    { id: 'wrong', name: '错题重练', desc: '答对一次即移出错题本', pool: (d, b) => ids(scope(b, (q) => d.status[q.id] === 'wrong')) },
    // 首页入口：错题 → 新题 → 已掌握，各组内乱序，取前 10 题
    { id: 'daily', name: '今日一组', hidden: true, size: DAILY_SIZE,
      pool: (d) => ['wrong', 'new', 'mastered'].flatMap((st) => ids(Q.filter((q) => d.status[q.id] === st))) },
  ];
  const MODE = Object.fromEntries(MODES.map((m) => [m.id, m]));

  // ---------- 视图 ----------

  let tab = 'books';
  let bookId = null;
  let session = null;
  let filter = 'all';

  const markCount = (kind) => Q.filter((q) => q.mark && q.mark.kind === kind).length;

  function answerText(q) {
    if (q.type === 'single') return `${'ABCD'[q.answer]}. ${q.options[q.answer]}`;
    if (q.type === 'judge') return q.answer ? '对' : '错';
    return q.answer[0];
  }

  function ring(p) {
    const v = Math.max(0, Math.min(1, p));
    const c = RING_C.toFixed(1);
    return `<svg class="ring" viewBox="0 0 120 120" aria-hidden="true">
      <circle class="trk" cx="60" cy="60" r="52"/>
      <circle class="val" cx="60" cy="60" r="52" style="--c:${c};stroke-dasharray:${c};stroke-dashoffset:${(RING_C * (1 - v)).toFixed(1)}${v ? '' : ';opacity:0'}"/>
    </svg>`;
  }

  function bookRow(b, i, d, tappable) {
    const s = d.byBook[b.id];
    const inner = `
      <span class="book-no">${String(i + 1).padStart(2, '0')}</span>
      <span class="book-main"><b>${esc(b.name)}</b><small>${esc(b.desc)}</small>
        <span class="bar"><i class="m" style="width:${(s.mastered / s.total) * 100}%"></i><i class="w" style="width:${(s.wrong / s.total) * 100}%"></i></span></span>
      <span class="book-count">${s.mastered}/${s.total}</span>`;
    return tappable
      ? `<li><button class="book" data-act="book" data-arg="${b.id}">${inner}</button></li>`
      : `<li><div class="book">${inner}</div></li>`;
  }

  function viewBooks(d) {
    const met = d.todayCount >= DAILY_GOAL;
    return `
      <section class="card today">
        <div class="today-top">
          <div class="ring-wrap sm">${ring(d.todayCount / DAILY_GOAL)}
            <span class="ring-c"><b>${d.todayCount}</b><small>/ ${DAILY_GOAL}</small></span></div>
          <div class="today-side">
            <div class="kv"><small>连续打卡</small><b>${d.streak}<i> 天</i></b></div>
            <div class="kv"><small>已掌握</small><b>${d.mastered.length}<i> / ${Q.length}</i></b></div>
          </div>
        </div>
        <button class="btn primary block" data-act="daily">${met ? '再来一组' : '开始今日一组'}</button>
      </section>
      <button class="strip" data-act="tab" data-arg="errata">
        <span class="strip-t">勘误</span>
        ${Object.keys(MARK).map((k) => `<span class="strip-i"><i class="dot ${k}"></i>${MARK[k]} <b>${markCount(k)}</b></span>`).join('')}
      </button>
      <h2 class="sec">题册 <span>${BOOKS.length} 册</span></h2>
      <ul class="books">${BOOKS.map((b, i) => bookRow(b, i, d, true)).join('')}</ul>`;
  }

  function modeList(book, d) {
    return `<div class="modes">${MODES.filter((m) => !m.hidden).map((m) => {
      const n = m.pool(d, book).length;
      return `<button class="mode" data-act="start" data-arg="${m.id}" ${n ? '' : 'disabled'}>
        <span><b>${m.name}</b><small>${m.desc}</small></span>
        <span class="mode-n">${n} 题</span>
      </button>`;
    }).join('')}</div>`;
  }

  function viewBook(d) {
    const b = BOOKS.find((x) => x.id === bookId);
    const s = d.byBook[b.id];
    return `
      <button class="back" data-act="back">← 全部题册</button>
      <p class="eyebrow">共 ${s.total} 题 · 已掌握 ${s.mastered}</p>
      <h1>${esc(b.name)}</h1>
      <p class="lede">${esc(b.desc)}</p>
      ${modeList(bookId, d)}`;
  }

  function viewPractice(d) {
    return `
      <p class="eyebrow">全部题册混合出题</p>
      <h1>练习</h1>
      <p class="lede">想按册练习，去「题册」里点进对应的一册。</p>
      ${modeList(null, d)}`;
  }

  function markBox(q) {
    const m = q.mark;
    return `<div class="mark mark-${m.kind}">
      <span class="tag tag-${m.kind}">${MARK[m.kind]}</span>
      <p>${esc(m.note)}</p>
      <p class="basis">依据：${esc(m.basis)}</p>
    </div>`;
  }
  const detail = (q) => `<p class="explain">${esc(q.explain)}</p>${q.mark ? markBox(q) : ''}`;

  const TICK = '<svg class="tick" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7" pathLength="1"/></svg>';

  function answerBody(q, s) {
    const done = s.phase === 'answered';
    const dis = done ? 'disabled' : '';
    const cls = (isRight, isPicked) => (done ? (isRight ? 'right' : isPicked ? 'wrong' : 'dim') : '');
    let input;
    if (q.type === 'single') {
      input = `<div class="opts">${q.options.map((o, i) => `
        <button class="opt ${cls(i === q.answer, i === s.pick)}" data-act="pick" data-arg="${i}" ${dis}>
          <span class="k">${'ABCD'[i]}</span><span>${esc(o)}</span>${TICK}
        </button>`).join('')}</div>`;
    } else if (q.type === 'judge') {
      input = `<div class="judge">${[[true, '对'], [false, '错']].map(([v, t]) => `
        <button class="opt ${cls(v === q.answer, v === s.pick)}" data-act="pick" data-arg="${v ? 1 : 0}" ${dis}><span>${t}</span>${TICK}</button>`).join('')}</div>`;
    } else if (done) {
      input = `<p class="your ${s.ok ? 'ok' : 'bad'}">你的答案　${esc(s.pick)}</p>`;
    } else {
      input = `<form class="fill" id="fillForm"><input name="a" autocomplete="off" placeholder="输入答案" aria-label="答案"><button class="btn primary">提交</button></form>`;
    }
    const result = done ? `
      <div class="expand"><div class="expand-in"><div class="result">
        <p class="verdict ${s.ok ? 'ok' : 'bad'}">${s.ok ? '答对了' : '答错了'}<span>　正确答案　${esc(answerText(q))}</span></p>
        ${detail(q)}
      </div></div></div>` : '';
    return input + result;
  }

  function flashCard(q, s, enter) {
    const meta = `${esc(bookName(q.book))} · ${TYPE[q.type]}`;
    return `<div class="flash ${enter ? 'enter' : ''}"><div class="flip-inner" data-act="flip" role="button" aria-label="翻面">
      <div class="face card front"><p class="q-meta">${meta}</p><p class="q">${esc(q.q)}</p><p class="hint">点一下翻面</p></div>
      <div class="face card back"><p class="q-meta">答案</p><p class="ans-big">${esc(answerText(q))}</p>${detail(q)}</div>
    </div></div>`;
  }

  function viewSession(d, fx) {
    const s = session;
    if (s.phase === 'done') return viewSummary(d);
    const m = MODE[s.mode];
    const q = byId[s.list[s.i]];
    const flash = s.mode === 'flash';
    const segs = s.list.map((_, i) => {
      const r = s.results[i];
      const c = r === true ? 'ok' : r === false ? 'bad' : i === s.i ? 'cur' : '';
      return `<i class="seg ${c} ${fx.popSeg === i ? 'pop' : ''}"></i>`;
    }).join('');
    const body = flash
      ? flashCard(q, s, fx.enter)
      : `<article class="card q-card ${fx.enter ? 'enter' : ''}">
          <p class="q-meta">${esc(bookName(q.book))} · ${TYPE[q.type]}</p>
          <p class="q">${esc(q.q)}</p>
          ${answerBody(q, s)}
        </article>`;
    let dock = '';
    if (flash) {
      dock = `<div class="dock">
        <button class="btn primary block before" data-act="flip">翻面看答案</button>
        <div class="row after"><button class="btn" data-act="self" data-arg="0">没记住</button><button class="btn primary" data-act="self" data-arg="1">记住了</button></div>
      </div>`;
    } else if (s.phase === 'answered') {
      dock = `<div class="dock rise"><button class="btn primary block" data-act="next">${s.i + 1 < s.list.length ? '下一题' : '看结果'}</button></div>`;
    }
    return `<div class="sess ${s.flipped ? 'flipped' : ''}">
      <div class="sess-head">
        <button class="x" data-act="quit" aria-label="退出"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
        <span class="count">${s.i + 1} / ${s.list.length}</span>
      </div>
      <div class="segs">${segs}</div>
      <div class="sess-sub"><span>${m.name}</span>${s.combo >= 2 ? `<span class="combo ${fx.popCombo ? 'pop' : ''}">连对 ${s.combo}</span>` : ''}</div>
      ${body}
      ${dock}
    </div>`;
  }

  function sumStats(d) {
    const s = session;
    const total = s.list.length;
    const right = s.results.filter((r) => r === true).length;
    return {
      total, right,
      acc: Math.round((right / total) * 100),
      newly: d.mastered.filter((id) => !s.masteredBefore.has(id)).length,
      crossed: s.todayBefore < DAILY_GOAL && d.todayCount >= DAILY_GOAL,
      perfect: right === total,
    };
  }

  function viewSummary(d) {
    const s = session;
    const st = sumStats(d);
    const cheer = st.crossed ? '今日目标达成' : st.perfect ? '全部答对' : '';
    return `<section class="summary">
      <p class="eyebrow">本轮结束 · ${MODE[s.mode].name}</p>
      <div class="ring-wrap lg" id="sumRing">${ring(st.right / st.total)}
        <span class="ring-c"><b id="sumNum">${reduced() ? st.right : 0}</b><small>/ ${st.total}</small></span></div>
      <p class="sum-acc">正确率 ${st.acc}%</p>
      <p class="cheer">${cheer}</p>
      <dl class="sum-lines">
        <div><dt>最高连对</dt><dd>${s.bestCombo}</dd></div>
        <div><dt>新掌握</dt><dd>${st.newly}<i> 题</i></dd></div>
        <div><dt>今日</dt><dd>${d.todayCount}<i> / ${DAILY_GOAL}</i></dd></div>
      </dl>
      <div class="row">
        <button class="btn" data-act="quit">返回</button>
        <button class="btn primary" data-act="again">再来一组</button>
      </div>
    </section>`;
  }

  function viewErrata() {
    const marked = Q.filter((q) => q.mark);
    const items = marked.filter((q) => filter === 'all' || q.mark.kind === filter);
    const chip = (k, label, n) => `<button class="chip ${filter === k ? 'on' : ''}" data-act="filter" data-arg="${k}">${label} ${n}</button>`;
    return `
      <p class="eyebrow">需要特别说明的题</p>
      <h1>勘误</h1>
      <p class="lede">存疑题按教材通行说法给答案，同时写明分歧在哪。</p>
      <div class="chips">
        ${chip('all', '全部', marked.length)}
        ${Object.keys(MARK).map((k) => chip(k, MARK[k], markCount(k))).join('')}
      </div>
      <div class="list">${items.map((q) => `
        <article class="erratum">
          <div class="erratum-top"><span class="tag tag-${q.mark.kind}">${MARK[q.mark.kind]}</span><span>${esc(bookName(q.book))}</span></div>
          <p class="q">${esc(q.q)}</p>
          <p class="ans">答案：${esc(answerText(q))}</p>
          <p class="note">${esc(q.mark.note)}</p>
          <p class="basis">依据：${esc(q.mark.basis)}</p>
        </article>`).join('')}</div>`;
  }

  function viewMe(d) {
    const max = Math.max(1, ...d.week.map((x) => x.n));
    const stat = (n, unit, label) => `<div class="stat"><b>${n}${unit ? `<i>${unit}</i>` : ''}</b><small>${label}</small></div>`;
    return `
      <p class="eyebrow">学习记录</p>
      <h1>我的</h1>
      <div class="stats">
        ${stat(d.streak, ' 天', '连续打卡')}
        ${stat(d.mastered.length, ` / ${Q.length}`, '已掌握')}
        ${stat(d.accuracy === null ? '—' : d.accuracy, d.accuracy === null ? '' : '%', '正确率')}
        ${stat(d.attempts, ' 次', '累计作答')}
      </div>
      <h2 class="sec">最近 7 天 <span>每日作答数</span></h2>
      <div class="chart card">${d.week.map((x, i) => `
        <div class="col ${x.today ? 'is-today' : ''}">
          <span class="v">${x.n}</span>
          <i class="b" style="height:${x.n ? Math.max(4, (x.n / max) * 88) : 2}px;--i:${i}"></i>
          <span class="d">${x.today ? '今天' : '周' + WEEKDAY[x.wd]}</span>
        </div>`).join('')}</div>
      <h2 class="sec">各册进度 <span>已掌握 / 总数</span></h2>
      <ul class="books">${BOOKS.map((b, i) => bookRow(b, i, d, false)).join('')}</ul>
      <div class="actions"><button class="btn danger" data-act="reset">清空做题记录</button></div>
      <p class="fine">记录只保存在这台设备的浏览器里，换设备或清除浏览器数据会丢失。</p>`;
  }

  function applyTheme() {
    document.documentElement.dataset.theme = state.theme;
    $('#themeBtn').textContent = state.theme === 'dark' ? '浅色' : '深色';
  }

  // fx: { fade, enter, keep, popSeg, popCombo } 一次性的动画与滚动提示
  function render(fx = {}) {
    const d = derive(state.log);
    const view = $('#view');
    applyTheme();
    $('#tabbar').hidden = !!session;
    $('#topbar').hidden = !!session;
    view.classList.toggle('in-sess', !!session);
    $('#tabbar').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.arg === tab));
    const views = { books: viewBooks, practice: viewPractice, errata: viewErrata, me: viewMe };
    view.innerHTML = session ? viewSession(d, fx) : bookId ? viewBook(d) : views[tab](d);
    if (fx.fade) {
      view.classList.remove('fade');
      void view.offsetWidth;
      view.classList.add('fade');
    }
    if (!fx.keep) window.scrollTo(0, 0);
    const panel = view.querySelector('.expand');
    if (panel) { void panel.offsetHeight; panel.classList.add('open'); }
    if (session) {
      if (session.phase === 'done') mountSummary(d);
      else if (fx.enter && session.mode === 'fill') view.querySelector('#fillForm input')?.focus({ preventScroll: true });
    }
  }

  function mountSummary(d) {
    const st = sumStats(d);
    const num = $('#sumNum');
    if (reduced()) return;
    const t0 = performance.now();
    const tick = (t) => {
      const p = Math.min(1, (t - t0) / 700);
      num.textContent = Math.round(st.right * (1 - Math.pow(1 - p, 3)));
      if (p < 1 && num.isConnected) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    if (st.crossed || st.perfect) setTimeout(() => burst($('#sumRing')), 650);
  }

  function burst(host) {
    if (!host) return;
    const n = 22;
    const sparks = Array.from({ length: n }, (_, i) => {
      const el = document.createElement('i');
      el.className = `spark${i % 2 ? ' dot' : ''}`;
      el.style.setProperty('--a', `${(360 / n) * i + (Math.random() * 10 - 5)}deg`);
      el.style.setProperty('--r1', `${104 + Math.random() * 26}px`);
      host.appendChild(el);
      return el;
    });
    setTimeout(() => sparks.forEach((el) => el.remove()), 1000);
  }

  // ---------- 交互 ----------

  function start(modeId) {
    const d = derive(state.log);
    const m = MODE[modeId];
    const list = m.pool(d, bookId).slice(0, m.size || Infinity);
    if (!list.length) return;
    session = {
      mode: modeId, list, i: 0, phase: 'asking', flipped: false, pick: null, ok: null,
      results: list.map(() => null), combo: 0, bestCombo: 0,
      masteredBefore: new Set(d.mastered), todayBefore: d.todayCount,
    };
    render({ fade: true, enter: true });
  }

  // 记录一次作答，更新连对与结果；返回本次动画提示
  function settle(ok, pick) {
    const s = session;
    s.results[s.i] = ok;
    s.pick = pick;
    s.ok = ok;
    s.combo = ok ? s.combo + 1 : 0;
    s.bestCombo = Math.max(s.bestCombo, s.combo);
    state.log.push({ id: s.list[s.i], ok, t: Date.now() });
    save();
    navigator.vibrate?.(ok ? 12 : [8, 40, 8]);
    return { popSeg: s.i, popCombo: ok && s.combo >= 2 };
  }

  function answer(pick, ok) {
    const s = session;
    if (s.phase !== 'asking') return;
    s.phase = 'answered';
    render({ ...settle(ok, pick), keep: true });
  }

  function next(fx = {}) {
    const s = session;
    if (s.i + 1 >= s.list.length) {
      s.phase = 'done';
      render({ fade: true });
      return;
    }
    Object.assign(s, { i: s.i + 1, phase: 'asking', flipped: false, pick: null, ok: null });
    render({ ...fx, enter: true });
  }

  function flip() {
    const s = session;
    if (s.mode !== 'flash' || s.phase !== 'asking') return;
    s.flipped = !s.flipped;
    $('.sess').classList.toggle('flipped', s.flipped);
  }

  function rate(ok) {
    if (session.mode !== 'flash' || !session.flipped) return;
    next(settle(ok, null));
  }

  function choose(v) {
    const q = byId[session.list[session.i]];
    answer(v, v === q.answer);
  }

  const actions = {
    tab(arg) { tab = arg; bookId = null; session = null; render({ fade: true }); },
    book(arg) { bookId = arg; render({ fade: true }); },
    back() { bookId = null; render({ fade: true }); },
    start,
    daily() { bookId = null; start('daily'); },
    pick(arg) {
      const q = byId[session.list[session.i]];
      choose(q.type === 'judge' ? arg === '1' : Number(arg));
    },
    flip,
    self(arg) { rate(arg === '1'); },
    next() { next(); },
    again() { start(session.mode); },
    quit() { session = null; render({ fade: true }); },
    filter(arg) { filter = arg; render({ keep: true }); },
    theme() { state.theme = state.theme === 'dark' ? 'light' : 'dark'; save(); applyTheme(); },
    reset() {
      if (!confirm('清空全部做题记录和错题本？此操作不能撤销。')) return;
      state.log = [];
      save();
      render({ keep: true });
    },
  };

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (el && !el.disabled) actions[el.dataset.act](el.dataset.arg);
  });

  document.addEventListener('submit', (e) => {
    if (e.target.id !== 'fillForm') return;
    e.preventDefault();
    const val = e.target.elements.a.value.trim();
    if (!val) return;
    const q = byId[session.list[session.i]];
    answer(val, q.answer.some((a) => norm(a) === norm(val)));
  });

  // 键盘：1–4 / A–D 选项；J、1 = 对，F、2 = 错；Enter 下一题；Space 翻卡
  document.addEventListener('keydown', (e) => {
    const s = session;
    if (!s || s.phase === 'done' || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
    if (e.target.closest('input, textarea, button')) return;
    const k = e.key.toLowerCase();
    const q = byId[s.list[s.i]];
    if (s.mode === 'flash') {
      if (k === ' ' || (k === 'enter' && !s.flipped)) { e.preventDefault(); flip(); }
      else if (s.flipped && (k === '1' || k === '2')) rate(k === '2');
      return;
    }
    if (s.phase === 'answered') {
      if (k === 'enter') { e.preventDefault(); next(); }
      return;
    }
    if (q.type === 'single') {
      const i = '1234'.indexOf(k) >= 0 ? '1234'.indexOf(k) : 'abcd'.indexOf(k);
      if (k.length === 1 && i >= 0 && i < q.options.length) choose(i);
    } else if (q.type === 'judge') {
      if (k === 'j' || k === '1') choose(true);
      else if (k === 'f' || k === '2') choose(false);
    } else if (k === 'enter') {
      $('#fillForm input')?.focus();
    }
  });

  render();
})();
