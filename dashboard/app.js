(() => {
  const data = window.RADAR;
  if (!data) return;

  const fmtUsd = (n) => {
    if (n === null || n === undefined) return '—';
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  };

  const fmtPct = (n) => {
    if (n === null || n === undefined) return '—';
    const v = Number(n);
    return (v >= 0 ? '+' : '') + v.toFixed(1) + '%';
  };

  const defaultGw = data.model?.growth_weight ?? 0.45;
  const defaultCb = data.model?.chain_step ?? 0.04;

  const state = {
    view: 'radar',
    q: '',
    wlOnly: false,
    cat: '',
    chain: '',
    sort: 'implied',
    selectedSlug: null,
    baseOverride: 0,
    gw: defaultGw,
    cb: defaultCb,
  };

  const parseHash = () => {
    const h = location.hash.replace(/^#/, '');
    if (!h) return;
    const params = new URLSearchParams(h);
    if (params.get('filter') === 'watchlist') state.wlOnly = true;
    if (params.get('detail')) state.selectedSlug = params.get('detail');
    if (params.get('view')) state.view = params.get('view');
  };
  parseHash();

  document.getElementById('meta-line').textContent =
    `Snapshot ${data.as_of} · ${data.model_version || 'radar-3-calibrated'} · ${data.board_size} pre-token protocols · ${data.watchlist_size}/${data.watchlist_size} watchlist covered · ${data.live_size} live anchors`;

  const cats = [...new Set(data.rows.map((r) => r.category).filter(Boolean))].sort();
  const catSel = document.getElementById('cat-filter');
  cats.forEach((c) => {
    const opt = document.createElement('option');
    opt.value = c;
    opt.textContent = c;
    catSel.appendChild(opt);
  });

  const chains = [...new Set(data.rows.flatMap((r) => r.chains || []))].sort();
  const chainSel = document.getElementById('chain-filter');
  chains.forEach((c) => {
    const opt = document.createElement('option');
    opt.value = c;
    opt.textContent = c;
    chainSel.appendChild(opt);
  });

  document.getElementById('wl-only').checked = state.wlOnly;

  const computeRow = (r) => {
    const isDefaultSandbox =
      state.baseOverride === 0 &&
      Math.abs(state.gw - defaultGw) < 1e-6 &&
      Math.abs(state.cb - defaultCb) < 1e-6;
    const mult = state.baseOverride > 0 ? state.baseOverride : (r.peer_multiple ?? 0.25);
    const rate = r.airdrop_rate ?? 0.1;
    if (isDefaultSandbox) {
      return {
        ...r,
        calc_mult: mult,
        calc_implied: r.implied_value_usd,
        calc_bear: r.bear_usd ?? Math.max(1, Math.round(r.implied_value_usd * 0.65)),
        calc_bull: r.bull_usd ?? Math.max(1, Math.round(r.implied_value_usd * 1.55)),
        calc_airdrop: r.est_airdrop_usd ?? Math.max(1, Math.round(r.implied_value_usd * rate)),
      };
    }
    const rawG = r.change_7d ?? 0;
    const gPct = Math.min(120, Math.max(-60, rawG));
    const gMult = 1 + (gPct / 100) * state.gw;
    const cMult = 1 + Math.min(Math.max((r.chains?.length || 1) - 1, 0), 5) * state.cb;
    const mMult = r.maturity_multiplier ?? 0.8;
    const sMult = r.scale_multiplier ?? 1.0;
    const implied = Math.max(1, Math.round(r.tvl_usd * mult * sMult * gMult * mMult * cMult));
    return {
      ...r,
      calc_mult: mult,
      calc_implied: implied,
      calc_bear: Math.max(1, Math.round(implied * 0.65)),
      calc_bull: Math.max(1, Math.round(implied * 1.55)),
      calc_airdrop: Math.max(1, Math.round(implied * rate)),
    };
  };

  const renderKpis = (rows) => {
    const totalImplied = rows.reduce((sum, r) => sum + r.calc_implied, 0);
    const wlCount = rows.filter((r) => r.watchlist).length;
    const gMult = data.global_peer_multiple ?? 0.25;
    document.getElementById('kpi-bar').innerHTML = `
      <div class="kpi"><div class="kpi-val">${rows.length}</div><div class="kpi-lbl">Filtered Pre-Token Protocols</div></div>
      <div class="kpi"><div class="kpi-val">${wlCount} / ${data.watchlist_size}</div><div class="kpi-lbl">Watchlist Coverage (100% Base)</div></div>
      <div class="kpi"><div class="kpi-val">${fmtUsd(totalImplied)}</div><div class="kpi-lbl">Aggregate Implied Launch Value</div></div>
      <div class="kpi"><div class="kpi-val">${gMult.toFixed(2)}x</div><div class="kpi-lbl">Calibrated Market MCap/TVL</div></div>
    `;
  };

  const renderDetail = (row) => {
    const ws = document.getElementById('view-radar');
    const panel = document.getElementById('detail-panel');
    if (!row) {
      panel.hidden = true;
      ws.classList.remove('with-detail');
      return;
    }
    ws.classList.add('with-detail');
    panel.hidden = false;
    const stepsHtml = (row.farm_steps || []).map((s, i) => `
      <li class="step">
        <div><strong>Step ${i + 1}:</strong> ${s.text}</div>
        <div class="step-meta"><span>Cost: ${s.cost}</span><span>Time: ${s.time}</span></div>
      </li>
    `).join('');
    panel.innerHTML = `
      <div class="detail-head">
        <div>
          <div class="kicker">RANK #${row.rank} · ${(row.category || 'DeFi').toUpperCase()} · ${row.confidence || 'Medium'} CONFIDENCE</div>
          <h2>${row.name}</h2>
          <div class="sub">${(row.chains || []).join(', ')} · TVL ${fmtUsd(row.tvl_usd)}</div>
        </div>
        <button class="close-btn" id="close-detail">✕</button>
      </div>
      <div class="band-grid">
        <div class="band"><div class="band-lbl">Bear (0.65x)</div><div class="band-val">${fmtUsd(row.calc_bear)}</div></div>
        <div class="band"><div class="band-lbl">Base Implied</div><div class="band-val">${fmtUsd(row.calc_implied)}</div></div>
        <div class="band"><div class="band-lbl">Bull (1.55x)</div><div class="band-val">${fmtUsd(row.calc_bull)}</div></div>
      </div>
      <div class="factors">
        <div class="factor">Peer Multiple: <strong>${row.calc_mult.toFixed(2)}x</strong></div>
        <div class="factor">Scale Elasticity: <strong>${(row.scale_multiplier ?? 1).toFixed(2)}x</strong></div>
        <div class="factor">Growth / Chain: <strong>${(row.growth_multiplier ?? 1).toFixed(2)}x · ${(row.chain_multiplier ?? 1).toFixed(2)}x</strong></div>
        <div class="factor">Est. ${Math.round((row.airdrop_rate ?? 0.1) * 100)}% Airdrop: <strong>${fmtUsd(row.calc_airdrop)}</strong></div>
      </div>
      <h3 style="font-size:13px;margin-bottom:8px;">Actionable Farm Plan</h3>
      <ul class="steps">${stepsHtml}</ul>
    `;
    document.getElementById('close-detail').onclick = () => {
      state.selectedSlug = null;
      render();
    };
  };

  const render = () => {
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.view === state.view));
    document.getElementById('view-radar').hidden = state.view !== 'radar';
    document.getElementById('toolbar').hidden = state.view !== 'radar';
    document.getElementById('view-live').hidden = state.view !== 'live';
    document.getElementById('view-sandbox').hidden = state.view !== 'sandbox';

    let rows = data.rows.map(computeRow);
    if (state.wlOnly) rows = rows.filter((r) => r.watchlist);
    if (state.cat) rows = rows.filter((r) => r.category === state.cat);
    if (state.chain) rows = rows.filter((r) => (r.chains || []).includes(state.chain));
    if (state.q) {
      const q = state.q.toLowerCase();
      rows = rows.filter((r) =>
        r.name.toLowerCase().includes(q) ||
        r.slug.toLowerCase().includes(q) ||
        (r.category || '').toLowerCase().includes(q) ||
        (r.chains || []).some((c) => c.toLowerCase().includes(q))
      );
    }
    rows.sort((a, b) => {
      if (state.sort === 'tvl') return b.tvl_usd - a.tvl_usd;
      if (state.sort === 'growth') return (b.change_7d ?? -999) - (a.change_7d ?? -999);
      if (state.sort === 'airdrop') return b.calc_airdrop - a.calc_airdrop;
      return b.calc_implied - a.calc_implied;
    });

    renderKpis(rows);
    const tbody = document.getElementById('radar-body');
    tbody.innerHTML = rows.map((r) => `
      <tr data-slug="${r.slug}" class="${r.slug === state.selectedSlug ? 'selected' : ''}">
        <td>${r.rank}</td>
        <td><strong>${r.name}</strong> ${r.watchlist ? '<span class="badge wl">WL</span>' : ''}</td>
        <td><span class="badge">${r.category || 'DeFi'}</span></td>
        <td>${(r.chains || []).slice(0, 2).join(', ')}${(r.chains?.length || 0) > 2 ? ' +' + (r.chains.length - 2) : ''}</td>
        <td class="num">${fmtUsd(r.tvl_usd)}</td>
        <td class="num ${(r.change_7d ?? 0) >= 0 ? 'pos' : 'neg'}">${fmtPct(r.change_7d)}</td>
        <td class="num">${r.calc_mult.toFixed(2)}x</td>
        <td class="num"><strong>${fmtUsd(r.calc_implied)}</strong></td>
        <td class="num">${fmtUsd(r.calc_airdrop)}</td>
      </tr>
    `).join('');

    tbody.querySelectorAll('tr').forEach((tr) => {
      tr.onclick = () => {
        state.selectedSlug = tr.dataset.slug;
        render();
      };
    });

    const selRow = state.selectedSlug
      ? rows.find((r) => r.slug === state.selectedSlug) || data.rows.map(computeRow).find((r) => r.slug === state.selectedSlug)
      : null;
    renderDetail(selRow);

    document.getElementById('live-body').innerHTML = (data.live || []).map((l) => {
      const ratio = l.tvl_usd > 0 && l.mcap_usd ? (l.mcap_usd / l.tvl_usd).toFixed(2) + 'x' : '—';
      return `
        <tr>
          <td><strong>${l.name}</strong></td>
          <td><span class="badge">${l.category || 'DeFi'}</span></td>
          <td>${(l.chains || []).slice(0, 3).join(', ')}</td>
          <td class="num">${fmtUsd(l.tvl_usd)}</td>
          <td class="num"><strong>${fmtUsd(l.mcap_usd)}</strong></td>
          <td class="num">${ratio}</td>
          <td class="num ${(l.change_7d ?? 0) >= 0 ? 'pos' : 'neg'}">${fmtPct(l.change_7d)}</td>
        </tr>
      `;
    }).join('');
  };

  document.querySelectorAll('.tab').forEach((b) => {
    b.onclick = () => { state.view = b.dataset.view; render(); };
  });
  document.getElementById('q').oninput = (e) => { state.q = e.target.value; render(); };
  document.getElementById('wl-only').onchange = (e) => { state.wlOnly = e.target.checked; render(); };
  catSel.onchange = (e) => { state.cat = e.target.value; render(); };
  chainSel.onchange = (e) => { state.chain = e.target.value; render(); };
  document.getElementById('sort-by').onchange = (e) => { state.sort = e.target.value; render(); };
  document.getElementById('s-base').oninput = (e) => {
    state.baseOverride = parseFloat(e.target.value);
    document.getElementById('v-base').textContent = state.baseOverride === 0 ? '0.00x (Auto)' : state.baseOverride.toFixed(2) + 'x';
    render();
  };
  document.getElementById('s-gw').oninput = (e) => {
    state.gw = parseFloat(e.target.value);
    document.getElementById('v-gw').textContent = state.gw.toFixed(2);
    render();
  };
  document.getElementById('s-cb').oninput = (e) => {
    state.cb = parseFloat(e.target.value);
    document.getElementById('v-cb').textContent = (state.cb * 100).toFixed(1) + '%';
    render();
  };
  document.getElementById('reset-sandbox').onclick = () => {
    state.baseOverride = 0;
    state.gw = defaultGw;
    state.cb = defaultCb;
    document.getElementById('s-base').value = 0;
    document.getElementById('s-gw').value = defaultGw;
    document.getElementById('s-cb').value = defaultCb;
    document.getElementById('v-base').textContent = '0.00x';
    document.getElementById('v-gw').textContent = defaultGw.toFixed(2);
    document.getElementById('v-cb').textContent = (defaultCb * 100).toFixed(1) + '%';
    render();
  };

  render();
})();
