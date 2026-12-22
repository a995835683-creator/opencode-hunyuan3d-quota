(() => {
  const root = document.getElementById('root');
  function n(v) { const x = Number(v); return Number.isFinite(x) ? x : 0; }
  function f(v) { return Number(v || 0).toLocaleString('zh-CN', { maximumFractionDigits: 2 }); }
  window.__hunyuanQuota = function (snap) {
    root.textContent = '';
    if (!snap || !Array.isArray(snap.windows) || !snap.windows.length) {
      const p = document.createElement('div'); p.className = 'empty'; p.textContent = '暂无腾讯混元3D额度数据（尚未登录账号或还没拉到 /v1/magpie/quotas）'; root.appendChild(p); return;
    }
    const h = document.createElement('h2'); h.textContent = '腾讯混元3D 额度总览'; root.appendChild(h);
    const sub = document.createElement('div'); sub.className = 'sub'; sub.textContent = '已登录账号 ' + n(snap.accountCount) + ' 个 · 所有账号合计 · 更新 ' + (snap.generatedAt || ''); root.appendChild(sub);
    const cards = document.createElement('div'); cards.className = 'cards';
    for (const w of snap.windows) {
      const c = document.createElement('div'); c.className = 'card';
      const nm = document.createElement('div'); nm.className = 'name'; nm.textContent = w.name || '额度'; c.appendChild(nm);
      const num = document.createElement('div'); num.className = 'num'; num.textContent = f(w.remaining) + ' / ' + f(w.limit) + (w.unit ? ' ' + w.unit : ''); c.appendChild(num);
      const bar = document.createElement('div'); bar.className = 'bar'; const fill = document.createElement('div'); fill.className = 'fill'; fill.style.width = Math.max(0, Math.min(100, n(w.usedPercent))) + '%'; bar.appendChild(fill); c.appendChild(bar);
      const meta = document.createElement('div'); meta.className = 'meta'; meta.textContent = '已用 ' + f(w.amount) + '（' + (w.usedPercent == null ? '-' : w.usedPercent + '%') + '）' + (w.resetsAt ? ' · 重置 ' + w.resetsAt : ''); c.appendChild(meta);
      cards.appendChild(c);
    }
    root.appendChild(cards);
  };
  function loadLive() { const s = document.createElement('script'); s.src = 'live.js?t=' + Date.now(); s.onerror = function () {}; document.head.appendChild(s); }
  loadLive(); setInterval(loadLive, 8000);
})();
