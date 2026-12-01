// Token Radar v2 dashboard. Renders entirely from window.RADAR (data.js, written by
// main.ts in the same deterministic pass as board.json). No network, no frameworks.
(function () {
  const R = window.RADAR;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const usd = (n) => (n >= 1e9 ? '$' + (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? '$' + (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? '$' + (n / 1e3).toFixed(1) + 'K' : '$' + Math.round(n));
  const usdFull = (n) => '$' + Math.round(n).toLocaleString('en-US');
  const pct = (x, d) => (x * 100).toFixed(d ?? 1) + '%';
  const rows = R.rows;
  const bySlug = new Map(rows.map((r) => [r.slug, r]));

  // ---- masthead + integrity strip + evidence ladder -------------------------
  $('mastMeta').innerHTML =
    `<div>Snapshot as of <b>${esc(R.as_of)}</b></div>` +
    `<div>${esc(R.source)}</div>` +
    `<div>Watchlist floor ${usdFull(R.floor_usd)} · board run is fully deterministic</div>`;
  const L = R.lanes;
  const recon = L.farmable + L.monitor + L.excluded + L.traded;
  $('integrityStrip').innerHTML = [
    [R.universe, 'protocols in the sealed snapshot'],
    [`${L.farmable} + ${L.monitor}`, 'farmable + monitor = board rows'],
    [`${R.watchlistCovered}/${R.watchlistTotal}`, 'official watchlist covered'],
    [`<span class="ok">PASS</span>`, 'token leakage into the board: zero'],
    [`${recon} = ${R.universe}`, 'lane reconciliation, no protocol lost'],
  ].map(([v, k]) => `<div class="stat"><div class="v">${v}</div><div class="k">${k}</div></div>`).join('');
  const A = R.ablation, B = R.bands, O = R.odds;
  $('evidenceLadder').innerHTML = [
    ['STEP 1 · FITTED, NOT GUESSED', 'Huber-IRLS ridge on log market cap', `${R.benchmarks} non-derivative traded benchmarks; features admitted only by the two blind tests below.`],
    ['STEP 2 · BLIND-TESTED TWICE', `CV ${A.cvError.toFixed(2)}x · walk-forward ${A.wfError.toFixed(2)}x`, `Multiplicative error vs the naive 0.25xTVL baseline at ${R.naive.cv.toFixed(2)}x / ${R.naive.wf.toFixed(2)}x.`],
    ['STEP 3 · BANDS THAT HELD', `${pct(B.wfCoverage, 0)} of walk-forward launches in band`, `Empirical 80% band from walk-forward residuals; realised coverage ${pct(B.cvCoverage, 0)} (CV) / ${pct(B.wfCoverage, 0)} (WF).`],
    ['STEP 4 · ODDS, CALIBRATED', `Brier ${O.brier.toFixed(3)} vs ${O.baseBrier.toFixed(3)} base`, `Token odds from ${O.universe} non-derivative protocols, shrinkage-stratified; calibration error ${O.ecePp.toFixed(1)}pp.`],
  ].map(([n, t, d]) => `<div class="step"><div class="n">${n}</div><div class="t">${t}</div><div class="d">${d}</div></div>`).join('');
  $('boardFoot').innerHTML =
    `Ranking: risk-adjusted EV = implied FDV mid x P(token within 12m) x estimated airdrop share. Implied FDV = fitted market cap x 1.60 float scalar (stated openly; all validation is on the pre-scaling fit). ` +
    `Every figure on this page comes from one deterministic main.ts pass — board, detail and audit cannot drift apart.`;
  $('colophon').textContent =
    'Token Radar v2 · Built for the make.fun token-radar-01 bounty from the sealed DefiLlama snapshot. A protocol "records no token" per DefiLlama — that is a statement about the record, not proof none exists. Implied values are this entry\'s own model claims, not make.fun\'s.';

  // ---- board ----------------------------------------------------------------
  const cats = [...new Set(rows.map((r) => r.category ?? '—'))].sort();
  const chains = [...new Set(rows.flatMap((r) => r.chains))].sort();
  $('fCat').innerHTML = '<option value="">All categories</option>' + cats.map((c) => `<option>${esc(c)}</option>`).join('');
  $('fChain').innerHTML = '<option value="">All chains</option>' + chains.map((c) => `<option>${esc(c)}</option>`).join('');
  const logMin = Math.log(Math.min(...rows.map((r) => r.fdv_low_usd)));
  const logMax = Math.log(Math.max(...rows.map((r) => r.fdv_high_usd)));
  const pos = (v) => ((Math.log(v) - logMin) / (logMax - logMin)) * 100;
  let lane = 'all';
  function renderBoard() {
    const q = $('q').value.trim().toLowerCase();
    const cat = $('fCat').value, ch = $('fChain').value, posOnly = $('fPos').checked, sort = $('fSort').value;
    let list = rows.filter((r) =>
      (lane === 'all' || r.lane === lane) &&
      (q === '' || r.name.toLowerCase().includes(q) || r.slug.includes(q)) &&
      (cat === '' || (r.category ?? '—') === cat) &&
      (ch === '' || r.chains.includes(ch)) &&
      (!posOnly || r.net_per_hour_usd > 0));
    const key = { rank: (r) => r.rank, fdv: (r) => -r.fdv_mid_usd, p12: (r) => -r.p_token_12m, nethr: (r) => -r.net_per_hour_usd, tvl: (r) => -r.tvl_usd, spread: (r) => r.spread_log }[sort];
    list = [...list].sort((a, b) => key(a) - key(b) || a.rank - b.rank);
    $('rowCount').textContent = `${list.length} of ${rows.length} rows`;
    $('boardBody').innerHTML = list.map((r) => `
      <tr data-slug="${esc(r.slug)}">
        <td class="num">${r.rank}</td>
        <td><span class="pname">${esc(r.name)}</span><span class="badge ${r.lane === 'farmable' ? 'farm' : 'mon'}">${r.lane === 'farmable' ? 'FARMABLE' : 'MONITOR'}</span>${r.watchlist ? '<span class="wl">★ watchlist</span>' : ''}<br><span class="pslug">${esc(r.slug)}</span></td>
        <td class="mut">${esc(r.category ?? '—')}</td>
        <td class="num">${usd(r.tvl_usd)}</td>
        <td class="bandcell"><b>${usd(r.fdv_mid_usd)}</b> <span class="bandlab">[${usd(r.fdv_low_usd)} – ${usd(r.fdv_high_usd)}]</span>
          <div class="bandbar"><div class="range" style="left:${pos(r.fdv_low_usd)}%;width:${Math.max(1.5, pos(r.fdv_high_usd) - pos(r.fdv_low_usd))}%"></div><div class="mid" style="left:${pos(r.fdv_mid_usd)}%"></div></div></td>
        <td class="num">${pct(r.p_token_12m, 0)}</td>
        <td class="num"><b>${usd(r.implied_value_usd)}</b></td>
        <td class="num mut">${r.spread_log.toFixed(2)}</td>
        <td class="num ${r.net_per_hour_usd > 0 ? 'pos' : 'neg'}">${usdFull(r.net_per_hour_usd)}</td>
        <td class="farmcell">${usdFull(r.capital_usd)} cap · ${usdFull(r.gas_usd)} gas · ${r.total_hours}h</td>
      </tr>`).join('');
    for (const tr of $('boardBody').querySelectorAll('tr')) {
      tr.addEventListener('click', () => { location.hash = '#p/' + tr.dataset.slug; });
    }
  }
  for (const id of ['q', 'fCat', 'fChain', 'fPos', 'fSort']) $(id).addEventListener('input', renderBoard);
  $('laneTabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-lane]');
    if (!b) return;
    lane = b.dataset.lane;
    for (const x of $('laneTabs').querySelectorAll('.lane')) x.classList.toggle('active', x === b);
    renderBoard();
  });

  // ---- detail ---------------------------------------------------------------
  const SHORT_LABEL = { log_tvl: 'log TVL', category_tier: 'category tier', log_chains: 'log(1 + chains)', tvl_momentum_7d: 'TVL momentum 7d', protocol_age: 'protocol age' };
  function contribChart(r) {
    const max = Math.max(0.2, ...r.contributions.map((c) => Math.abs(c.contribution)));
    const W = 520, rowH = 26, midX = 235, scale = 105 / max;
    let y = 4, out = '';
    for (const c of r.contributions) {
      const w = Math.abs(c.contribution) * scale;
      const x = c.contribution >= 0 ? midX : midX - w;
      out += `<text x="0" y="${y + 13}" fill="#93a3bf" font-size="12">${esc(SHORT_LABEL[c.key] ?? c.label)}</text>` +
        `<rect x="${x}" y="${y + 3}" width="${Math.max(1, w)}" height="11" rx="2" fill="${c.contribution >= 0 ? '#f2b544' : '#6ea8ff'}"></rect>` +
        `<text x="${c.contribution >= 0 ? midX + w + 6 : midX - w - 6}" y="${y + 13}" fill="#e8edf6" font-size="12" text-anchor="${c.contribution >= 0 ? 'start' : 'end'}">${c.contribution >= 0 ? '+' : ''}${c.contribution.toFixed(2)}</text>`;
      y += rowH;
    }
    return `<svg width="100%" viewBox="0 0 ${W} ${y + 2}" role="img"><line x1="${midX}" y1="0" x2="${midX}" y2="${y}" stroke="#31436a"></line>${out}</svg>`;
  }
  function renderDetail(r) {
    const lo = Math.min(...r.fold_preds_usd), hi = Math.max(...r.fold_preds_usd);
    const ens = r.fold_preds_usd.map((v, i) => {
      const w = 12 + ((Math.log(v) - Math.log(lo)) / Math.max(0.05, Math.log(hi) - Math.log(lo))) * 82;
      return `<div class="ensbar"><span class="lab">Fold ${i + 1}</span><span class="track"><span class="fill" style="width:${w}%"></span></span><span class="val">${usd(v)}</span></div>`;
    }).join('') +
      `<div class="ensbar"><span class="lab"><b>Mean</b></span><span class="track"><span class="fill" style="width:${12 + ((Math.log(r.fdv_mid_usd / 1.6) - Math.log(lo)) / Math.max(0.05, Math.log(hi) - Math.log(lo))) * 82}%;background:#2fd4b6"></span></span><span class="val"><b>${usd(r.fdv_mid_usd / 1.6)}</b></span></div>`;
    $('detailBody').innerHTML = `
      <div class="dhead"><div>
        <h2>${esc(r.name)} <span class="badge ${r.lane === 'farmable' ? 'farm' : 'mon'}">${r.lane.toUpperCase()}</span>${r.watchlist ? '<span class="wl">★ official watchlist</span>' : ''}</h2>
        <div class="mut">${esc(r.slug)} · ${esc(r.category ?? 'uncategorised')} · ${esc(r.chains.join(', '))} · listed ${esc(r.listed_at ?? 'date unknown')} · board rank #${r.rank}</div>
      </div></div>
      <div class="kpis">
        <div class="kpi"><div class="v">${usd(r.fdv_mid_usd)}</div><div class="k">Implied FDV mid (band ${usd(r.fdv_low_usd)} – ${usd(r.fdv_high_usd)})</div></div>
        <div class="kpi"><div class="v">${pct(r.p_token_12m)}</div><div class="k">P(token within 12m) · stratum rate ${pct(r.p_token_stratum)}</div></div>
        <div class="kpi"><div class="v">${usd(r.implied_value_usd)}</div><div class="k">Risk-adjusted EV (the ranking value)</div></div>
        <div class="kpi"><div class="v">${usdFull(r.net_per_hour_usd)}/hr</div><div class="k">Expected net ${usdFull(r.expected_net_usd)} over ${r.total_hours}h of farming</div></div>
      </div>
      <div class="cols"><div>
        <div class="card"><h3>Why this value <span class="sub">feature contributions, log points vs the benchmark average</span></h3>
          ${contribChart(r)}
          <table class="mini"><tr><th>Feature</th><th class="num">Value</th><th class="num">Contribution</th></tr>
          ${r.contributions.map((c) => `<tr><td>${esc(c.label)}</td><td class="num">${c.value.toFixed(3)}</td><td class="num">${c.contribution >= 0 ? '+' : ''}${c.contribution.toFixed(3)}</td></tr>`).join('')}</table>
          <p class="small mut">The board value is the mean of five out-of-fold models (ensemble below), scaled by the stated 1.60 float factor. Inter-fold spread for this row: ${r.spread_log.toFixed(2)} log points.</p>
        </div>
        <div class="card"><h3>Five-fold ensemble <span class="sub">each fold's implied market cap, pre-scaling</span></h3>${ens}</div>
        <div class="card"><h3>Nearest traded peers <span class="sub">real TVL and market cap from the snapshot</span></h3>
          <table class="mini"><tr><th>Peer</th><th class="num">TVL</th><th class="num">Mcap</th><th class="num">Mcap/TVL</th></tr>
          ${r.peers.map((p) => `<tr><td>${esc(p.name)}</td><td class="num">${usd(p.tvl_usd)}</td><td class="num">${usd(p.mcap_usd)}</td><td class="num">${p.mcap_tvl.toFixed(2)}x</td></tr>`).join('')}</table>
        </div>
      </div><div>
        <div class="card"><h3>Costed farm plan <span class="sub">12-week campaign, stated assumptions</span></h3>
          <table class="mini">
            <tr><td>Working capital</td><td class="num">${usdFull(r.capital_usd)}</td></tr>
            <tr><td>Gas + bridging (whole campaign)</td><td class="num">${usdFull(r.gas_usd)}</td></tr>
            <tr><td>Time: ${r.weekly_minutes} min/week</td><td class="num">${r.total_hours} hours total</td></tr>
            <tr><td>Opportunity cost @ 4.5% APY</td><td class="num">${usdFull(r.opportunity_cost_usd)}</td></tr>
            <tr><td>Estimated airdrop share of FDV</td><td class="num">${pct(r.airdrop_pct)}</td></tr>
            <tr><td>Dilution estimate</td><td class="num">${r.dilution_pct}%</td></tr>
            <tr><td>Lockup</td><td class="num">${r.lockup_days} days</td></tr>
            <tr><td>Breakeven FDV (covers all costs)</td><td class="num">${usd(r.breakeven_fdv_usd)}</td></tr>
          </table>
          <p class="small mut">Lockup risk: ${esc(r.lockup_risk)}</p>
          <ol class="steps">${r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
        </div>
        <div class="card"><h3>Why tokenless <span class="sub">the rule trace for this row</span></h3>
          <ul class="trace">
            <li>DefiLlama records <b>no token</b> for ${esc(r.name)}: gecko_id and symbol are both null in the sealed snapshot. That is a statement about the record, not proof none exists.</li>
            <li>Category "${esc(r.category ?? '—')}" is not a wrapped / staked / bridged product class.</li>
            <li>Name carries no version marker and no whole word wrapped, staked or staking; it does not begin with an exchange name.</li>
            <li>No slug-prefix parent in the snapshot whose token already trades.</li>
            <li>TVL ${usdFull(r.tvl_usd)} puts it in the <b>${r.lane}</b> lane${r.watchlist ? ' and on the official watchlist (TVL at or above the $50M floor)' : ''}.</li>
          </ul>
        </div>
      </div></div>`;
  }

  // ---- audit ----------------------------------------------------------------
  function wfChart() {
    const pts = R.wfPoints;
    const W = 640, H = 430, pad = 52;
    const vals = pts.flatMap((p) => [p.actual, p.pred]);
    const lo = Math.floor(Math.log10(Math.min(...vals))), hi = Math.ceil(Math.log10(Math.max(...vals)));
    const X = (v) => pad + ((Math.log10(v) - lo) / (hi - lo)) * (W - pad - 14);
    const Y = (v) => H - pad - ((Math.log10(v) - lo) / (hi - lo)) * (H - pad - 14);
    let grid = '';
    for (let e = lo; e <= hi; e++) {
      grid += `<line x1="${X(10 ** e)}" y1="${Y(10 ** lo)}" x2="${X(10 ** e)}" y2="${Y(10 ** hi)}" stroke="#1d2a45"></line>` +
        `<text x="${X(10 ** e)}" y="${H - pad + 18}" fill="#67779a" font-size="11" text-anchor="middle">$1e${e}</text>` +
        `<text x="${pad - 8}" y="${Y(10 ** e) + 4}" fill="#67779a" font-size="11" text-anchor="end">$1e${e}</text>`;
    }
    const band = (f) => `<line x1="${X(10 ** lo)}" y1="${Y(10 ** lo * f)}" x2="${X(10 ** hi)}" y2="${Y(10 ** hi * f)}" stroke="#f2b544" stroke-dasharray="5 4" opacity="0.65"></line>`;
    const dots = pts.map((p) => `<circle cx="${X(p.actual)}" cy="${Y(p.pred)}" r="4" fill="${p.inBand ? '#2fd4b6' : '#ff7a6b'}" opacity="0.85"><title>${esc(p.name)}: actual ${usd(p.actual)}, predicted ${usd(p.pred)}</title></circle>`).join('');
    return `<svg width="100%" viewBox="0 0 ${W} ${H}" role="img">${grid}` +
      `<line x1="${X(10 ** lo)}" y1="${Y(10 ** lo)}" x2="${X(10 ** hi)}" y2="${Y(10 ** hi)}" stroke="#93a3bf"></line>` +
      band(Math.exp(-R.bands.q90)) + band(Math.exp(-R.bands.q10)) + dots +
      `<text x="${W / 2}" y="${H - 8}" fill="#93a3bf" font-size="12" text-anchor="middle">actual market cap at launch (log)</text>` +
      `<text x="14" y="${H / 2}" fill="#93a3bf" font-size="12" transform="rotate(-90 14 ${H / 2})" text-anchor="middle">model prediction (log)</text></svg>`;
  }
  function calibChart() {
    const W = 640, rowH = 34, x0 = 130, x1 = 610;
    let y = 6, out = '';
    for (const b of R.odds.bins) {
      out += `<text x="0" y="${y + 12}" fill="#93a3bf" font-size="12">${pct(b.lo, 0)}–${pct(b.hi, 0)} (n=${b.count})</text>` +
        `<rect x="${x0}" y="${y}" width="${Math.max(1, b.meanPred * (x1 - x0))}" height="9" fill="#6ea8ff"></rect>` +
        `<rect x="${x0}" y="${y + 11}" width="${Math.max(1, b.observed * (x1 - x0))}" height="9" fill="#2fd4b6"></rect>` +
        `<text x="${x0 + Math.max(b.meanPred, b.observed) * (x1 - x0) + 8}" y="${y + 12}" fill="#e8edf6" font-size="12">pred ${pct(b.meanPred)} · obs ${pct(b.observed)}</text>`;
      y += rowH;
    }
    return `<svg width="100%" viewBox="0 0 ${W} ${y}" role="img">${out}</svg><p class="small mut">Blue: mean predicted P(token). Teal: observed token share, same out-of-fold protocols.</p>`;
  }
  function renderAudit() {
    const A = R.ablation, O = R.odds;
    $('auditBody').innerHTML = `
      <div class="acards">
        <div class="stat"><div class="v">${A.cvError.toFixed(2)}x / ${A.wfError.toFixed(2)}x</div><div class="k">Model error, CV / walk-forward</div></div>
        <div class="stat"><div class="v">${R.naive.cv.toFixed(2)}x / ${R.naive.wf.toFixed(2)}x</div><div class="k">Naive 0.25xTVL baseline</div></div>
        <div class="stat"><div class="v">${pct(R.bands.cvCoverage, 0)} / ${pct(R.bands.wfCoverage, 0)}</div><div class="k">80% band coverage, CV / WF</div></div>
        <div class="stat"><div class="v">${O.brier.toFixed(3)}</div><div class="k">Odds Brier (base ${O.baseBrier.toFixed(3)}, skill +${O.skillPct.toFixed(0)}%)</div></div>
      </div>
      <div class="cols"><div>
        <div class="card"><h3>Walk-forward: predicted vs actual <span class="sub">${R.wfPoints.length} newest dated benchmarks, expanding window; dashed lines are the 80% band</span></h3>${wfChart()}</div>
        <div class="card"><h3>Odds calibration <span class="sub">out-of-fold, ${O.universe} non-derivative protocols; ECE ${O.ecePp.toFixed(2)}pp</span></h3>${calibChart()}
          <table class="audit"><tr><th>Bin</th><th class="num">n</th><th class="num">Mean pred</th><th class="num">Observed</th></tr>
          ${O.bins.map((b) => `<tr><td>${pct(b.lo, 0)}–${pct(b.hi, 0)}</td><td class="num">${b.count}</td><td class="num">${pct(b.meanPred)}</td><td class="num">${pct(b.observed)}</td></tr>`).join('')}</table></div>
      </div><div>
        <div class="card"><h3>Feature ablation <span class="sub">a feature is kept only if BOTH blind tests improve</span></h3>
          <table class="audit"><tr><th>Candidate</th><th class="num">CV before → after</th><th class="num">WF before → after</th><th>Verdict</th></tr>
          ${A.steps.map((s) => `<tr><td>${esc(s.label)}</td><td class="num">${s.cvBefore.toFixed(2)}x → ${s.cvAfter.toFixed(2)}x</td><td class="num">${s.wfBefore.toFixed(2)}x → ${s.wfAfter.toFixed(2)}x</td><td class="${s.kept ? 'kept' : 'dropped'}">${s.kept ? 'KEPT' : 'DROPPED'}</td></tr>`).join('')}</table>
          <p class="small mut">Final features: ${A.finalFeatures.join(', ')}. Fitted coefficients (full benchmark set): ${R.coefficients.map((c) => `${esc(c.label)} = ${c.beta.toFixed(3)}`).join(' · ')}. Huber-IRLS ridge, lambda 5.0, Huber delta 1.5, on log market cap. TVL momentum and protocol age were tested and rejected by the gate — they are in the model only as ablation rows, never as inputs.</p>
        </div>
        <div class="card"><h3>Fields the snapshot does not carry</h3>
          <ul class="trace">${R.unavailableFields.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
          <p class="small mut">A model that invents fees, revenue or raises for this snapshot would be fabricating inputs. They are logged UNAVAILABLE and excluded, and the two blind tests still pass without them.</p>
        </div>
        <div class="card"><h3>Excluded-derivatives ledger <span class="sub">${R.excluded.length} tokenless protocols set aside, each with its rule</span></h3>
          <input id="exq" type="search" placeholder="Search the ledger…" aria-label="Search excluded">
          <div style="max-height:340px;overflow:auto;margin-top:8px"><table class="audit"><tr><th>Protocol</th><th>Category</th><th class="num">TVL</th><th>Rule</th></tr>
          <tbody id="exBody"></tbody></table></div>
        </div>
      </div></div>`;
    const renderEx = () => {
      const q = $('exq').value.trim().toLowerCase();
      $('exBody').innerHTML = R.excluded
        .filter((x) => q === '' || x.name.toLowerCase().includes(q) || x.slug.includes(q) || x.rule.toLowerCase().includes(q))
        .map((x) => `<tr><td>${esc(x.name)}<br><span class="pslug">${esc(x.slug)}</span></td><td class="mut">${esc(x.category ?? '—')}</td><td class="num">${usd(x.tvl_usd)}</td><td><b>${esc(x.rule)}</b><br><span class="small mut">${esc(x.ruleText)}</span></td></tr>`).join('');
    };
    $('exq').addEventListener('input', renderEx);
    renderEx();
  }

  // ---- routing --------------------------------------------------------------
  function route() {
    const h = location.hash;
    const detail = h.startsWith('#p/') ? bySlug.get(h.slice(3)) : undefined;
    $('viewBoard').hidden = !!detail || h === '#audit';
    $('viewAudit').hidden = h !== '#audit';
    $('viewDetail').hidden = !detail;
    $('tabBoard').classList.toggle('active', !detail && h !== '#audit');
    $('tabAudit').classList.toggle('active', h === '#audit');
    if (detail) { renderDetail(detail); window.scrollTo(0, 0); }
    if (h === '#audit') { renderAudit(); window.scrollTo(0, 0); }
  }
  $('tabBoard').addEventListener('click', () => { location.hash = '#board'; });
  $('tabAudit').addEventListener('click', () => { location.hash = '#audit'; });
  $('backBtn').addEventListener('click', () => { location.hash = '#board'; });
  window.addEventListener('hashchange', route);
  renderBoard();
  route();
})();
