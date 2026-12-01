// Token Radar v2 model: a fitted, dual-blind-tested valuation of pre-token DeFi protocols.
//
// Everything in this file is deterministic: no clocks, no randomness, no network. The same
// snapshot bytes always produce the same board, the same audit numbers and the same page data.
//
// Pipeline, in order:
//   1. Lanes. Every protocol in the snapshot is partitioned into exactly one lane:
//      Farmable Watchlist / Monitor (the board), Excluded-Derivative (with a logged rule
//      code per exclusion) or Traded Benchmark (a token is already recorded for it).
//   2. Valuation. A Huber-IRLS ridge regression on log(mcap_usd) over the non-derivative
//      traded benchmarks. Candidate features are admitted only if they improve BOTH blind
//      tests: a deterministic 5-fold hash cross-validation and a chronological expanding
//      walk-forward. The naive 0.25 x TVL rule is the published baseline.
//   3. Bands. The final board value is the mean of the five out-of-fold models; the
//      [Low, High] band is the empirical [q10, q90] of the walk-forward log residuals.
//   4. Odds. P(token) is an empirical rate over the non-derivative universe, stratified
//      by category x TVL tier x age with hierarchical empirical-Bayes shrinkage, scored
//      out-of-fold with a Brier score, and converted to a 12-month probability with an
//      explicit age-survival hazard. The board ranks by risk-adjusted expected value.

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

/** Parse the sealed snapshot, tolerating only the shape the kit documents. */
export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot: protocols and watchlist must be arrays');
  }
  return raw;
}

/** FNV-1a 32-bit hash: the deterministic fold assignment for cross-validation. */
export function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

export const DAY_MS = 86_400_000;
export const YEAR_MS = 365.25 * DAY_MS;

/** Age in years from listed_at to the snapshot's as_of day; null when unlisted. */
export function ageYears(p: Protocol, asOfMs: number): number | null {
  if (p.listed_at === null) return null;
  const t = Date.parse(`${p.listed_at}T00:00:00Z`);
  if (Number.isNaN(t)) return null;
  return Math.max(0, (asOfMs - t) / YEAR_MS);
}

// ---------------------------------------------------------------------------
// Lanes: the derivative filter. Each exclusion carries the rule that fired.
// ---------------------------------------------------------------------------

export type Lane = 'farmable' | 'monitor' | 'excluded' | 'traded';

export interface Classified {
  protocol: Protocol;
  lane: Lane;
  /** Rule code for excluded protocols, e.g. D-CAT-LIQUID-STAKING; null otherwise. */
  rule: string | null;
  /** One-line human explanation of the rule, for the audit ledger. */
  ruleText: string | null;
}

/** Categories that are, by construction, a wrapped/staked/bridged claim on a traded token. */
const DERIVATIVE_CATEGORIES = new Map<string, string>([
  ['Liquid Staking', 'D-CAT-LIQUID-STAKING'],
  ['Liquid Restaking', 'D-CAT-LIQUID-RESTAKING'],
  ['Restaked BTC', 'D-CAT-RESTAKED-BTC'],
  ['Canonical Bridge', 'D-CAT-CANONICAL-BRIDGE'],
  ['Bridge', 'D-CAT-BRIDGE'],
  ['Cross Chain Bridge', 'D-CAT-CROSS-CHAIN-BRIDGE'],
  ['CEX', 'D-CAT-CEX-PRODUCT'],
  ['Anchor BTC', 'D-CAT-ANCHORED-BTC'],
  ['Decentralized BTC', 'D-CAT-WRAPPED-BTC'],
]);

const VERSION_NAME = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/** Strip a trailing version segment from a slug: "aera-v2" -> "aera", "foo-2.0" -> "foo". */
function parentSlugOf(slug: string): string | null {
  const s = slug.replace(/-(v\d+(\.\d+)?|\d+\.\d+)$/, '');
  return s === slug ? null : s;
}

/** TVL at or above this line (40% of the $50M watchlist floor) makes a protocol farmable. */
export const FARMABLE_TVL_USD = 20_000_000;

/**
 * Classify one protocol. A protocol records a token when gecko_id or symbol is present;
 * those are the traded lane and are never "pre-token", whatever their category. Among the
 * tokenless, the derivative rules fire in a fixed order so every exclusion logs one code.
 */
export function classify(p: Protocol, bySlug: Map<string, Protocol>): Classified {
  if (p.gecko_id !== null || p.symbol !== null) {
    return { protocol: p, lane: 'traded', rule: null, ruleText: null };
  }
  const catCode = p.category !== null ? DERIVATIVE_CATEGORIES.get(p.category) : undefined;
  if (catCode !== undefined) {
    return {
      protocol: p,
      lane: 'excluded',
      rule: catCode,
      ruleText: `category "${p.category}" is a wrapped, staked or bridged product of a token that already trades`,
    };
  }
  if (WRAPPED_WORD.test(p.name)) {
    return {
      protocol: p,
      lane: 'excluded',
      rule: 'D-NAME-WRAPPED-WORD',
      ruleText: 'name carries the whole word wrapped, staked or staking: a claim on a traded token, not a launch of its own',
    };
  }
  if (EXCHANGE_PREFIX.test(p.name)) {
    return {
      protocol: p,
      lane: 'excluded',
      rule: 'D-NAME-EXCHANGE-PREFIX',
      ruleText: 'name begins with an exchange name: an exchange product, not an independent pre-token protocol',
    };
  }
  if (VERSION_NAME.test(p.name)) {
    return {
      protocol: p,
      lane: 'excluded',
      rule: 'D-NAME-VERSION',
      ruleText: 'name ends in a version marker: a later pool of an existing product line; the launch being priced belongs to the line, not to this pool',
    };
  }
  const parentSlug = parentSlugOf(p.slug);
  if (parentSlug !== null && bySlug.has(parentSlug)) {
    const parent = bySlug.get(parentSlug)!;
    if (parent.gecko_id !== null || parent.symbol !== null) {
      return {
        protocol: p,
        lane: 'excluded',
        rule: 'D-PARENT-TRADED',
        ruleText: `versioned pool of "${parent.slug}", whose token already trades: the launch being priced is the parent's, not this pool's`,
      };
    }
    if (VERSION_NAME.test(p.name)) {
      return {
        protocol: p,
        lane: 'excluded',
        rule: 'D-PARENT-VERSION',
        ruleText: `version marker in the name and a parent protocol "${parent.slug}" in the snapshot: a later pool of an existing protocol, tracked with its parent`,
      };
    }
  }
  return {
    protocol: p,
    lane: p.tvl_usd >= FARMABLE_TVL_USD ? 'farmable' : 'monitor',
    rule: null,
    ruleText: null,
  };
}

// ---------------------------------------------------------------------------
// Linear algebra: a small dense solver and a Huber-IRLS ridge regression.
// ---------------------------------------------------------------------------

/** Solve A x = b by Gauss-Jordan elimination with partial pivoting. */
export function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[piv]![c]!)) piv = r;
    const tmp = M[c]!; M[c] = M[piv]!; M[piv] = tmp;
    const d = M[c]![c]! || 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r]![c]! / d;
      if (f === 0) continue;
      for (let k = c; k <= n; k++) M[r]![k]! -= f * M[c]![k]!;
    }
  }
  return M.map((row, i) => row[n]! / (M[i]![i]! || 1e-12));
}

export const RIDGE_LAMBDA = 5.0;
export const HUBER_DELTA = 1.5;

export interface FittedModel {
  beta: number[];
  predict: (features: number[]) => number;
}

/**
 * Ridge regression with Huber IRLS weights: fit, recompute residuals in log space,
 * down-weight any point past HUBER_DELTA, refit, until the weights settle. The
 * intercept (column 0) is never penalised.
 */
export function fitRidge(X: number[][], y: number[], lambda = RIDGE_LAMBDA, delta = HUBER_DELTA): FittedModel {
  const n = X.length;
  const d = X[0]!.length;
  let w = new Array<number>(n).fill(1);
  let beta = new Array<number>(d).fill(0);
  for (let iter = 0; iter < 40; iter++) {
    const A = Array.from({ length: d }, () => new Array<number>(d).fill(0));
    const b = new Array<number>(d).fill(0);
    for (let i = 0; i < n; i++) {
      const xi = X[i]!;
      for (let j = 0; j < d; j++) {
        b[j]! += w[i]! * xi[j]! * y[i]!;
        for (let k = 0; k < d; k++) A[j]![k]! += w[i]! * xi[j]! * xi[k]!;
      }
    }
    for (let j = 1; j < d; j++) A[j]![j]! += lambda;
    beta = solveLinear(A, b);
    const next = new Array<number>(n);
    let settled = true;
    for (let i = 0; i < n; i++) {
      let pred = 0;
      for (let j = 0; j < d; j++) pred += X[i]![j]! * beta[j]!;
      const r = Math.abs(y[i]! - pred);
      next[i] = r <= delta ? 1 : delta / r;
      if (Math.abs(next[i]! - w[i]!) > 1e-10) settled = false;
    }
    w = next;
    if (settled) break;
  }
  const coef = beta;
  return { beta: coef, predict: (f) => f.reduce((a, x, j) => a + x * coef[j]!, 0) };
}

// ---------------------------------------------------------------------------
// Valuation features. category_tier is a fixed snapshot statistic: the shrunk
// mean of log(mcap / TVL) per category across the traded benchmarks, shrunk
// toward the global mean with prior weight TIER_PRIOR. The blind tests below
// fit only the regression coefficients on top of these features.
// ---------------------------------------------------------------------------

export const TIER_PRIOR = 20;

export interface TierTable {
  global: number;
  byCategory: Map<string, number>;
}

export function buildTierTable(benchmarks: Protocol[]): TierTable {
  const global = benchmarks.reduce((a, p) => a + Math.log(p.mcap_usd! / p.tvl_usd), 0) / benchmarks.length;
  const acc = new Map<string, { s: number; n: number }>();
  for (const p of benchmarks) {
    const c = p.category ?? '—';
    const e = acc.get(c) ?? { s: 0, n: 0 };
    e.s += Math.log(p.mcap_usd! / p.tvl_usd);
    e.n += 1;
    acc.set(c, e);
  }
  const byCategory = new Map<string, number>();
  for (const [c, e] of acc) byCategory.set(c, (e.s + TIER_PRIOR * global) / (e.n + TIER_PRIOR));
  return { global, byCategory };
}

export type FeatureKey = 'log_tvl' | 'category_tier' | 'log_chains' | 'tvl_momentum_7d' | 'protocol_age';

export const FEATURE_LABELS: Record<FeatureKey, string> = {
  log_tvl: 'log TVL',
  category_tier: 'category tier (shrunk mean log Mcap/TVL)',
  log_chains: 'log(1 + chains)',
  tvl_momentum_7d: 'TVL momentum, 7d',
  protocol_age: 'protocol age, years',
};

export interface FeatureContext {
  tiers: TierTable;
  /** Fallback age for benchmarks with no listed_at: the training set's median age. */
  medianAge: number;
}

export function featureContext(train: Protocol[], tiers: TierTable, asOfMs: number): FeatureContext {
  const ages = train.map((p) => ageYears(p, asOfMs)).filter((a): a is number => a !== null).sort((a, b) => a - b);
  const medianAge = ages.length === 0 ? 3 : ages[Math.floor(ages.length / 2)]!;
  return { tiers, medianAge };
}

export function featureValue(key: FeatureKey, p: Protocol, ctx: FeatureContext, asOfMs: number): number {
  switch (key) {
    case 'log_tvl': return Math.log(p.tvl_usd);
    case 'category_tier': return ctx.tiers.byCategory.get(p.category ?? '—') ?? ctx.tiers.global;
    case 'log_chains': return Math.log(1 + p.chains.length);
    case 'tvl_momentum_7d': return p.change_7d ?? 0;
    case 'protocol_age': return ageYears(p, asOfMs) ?? ctx.medianAge;
  }
}

export function featureRow(keys: FeatureKey[], p: Protocol, ctx: FeatureContext, asOfMs: number): number[] {
  return [1, ...keys.map((k) => featureValue(k, p, ctx, asOfMs))];
}

export function fitOn(train: Protocol[], keys: FeatureKey[], tiers: TierTable, asOfMs: number): FittedModel & { ctx: FeatureContext } {
  const ctx = featureContext(train, tiers, asOfMs);
  const X = train.map((p) => featureRow(keys, p, ctx, asOfMs));
  const y = train.map((p) => Math.log(p.mcap_usd!));
  const model = fitRidge(X, y);
  return { ...model, ctx };
}

// ---------------------------------------------------------------------------
// The two blind tests. Both report the multiplicative error: exp of the mean
// absolute log error, so 4.4x reads "typically off by a factor of 4.4".
// ---------------------------------------------------------------------------

export function multiplicativeError(pairs: { pred: number; actual: number }[]): number {
  const s = pairs.reduce((a, q) => a + Math.abs(Math.log(q.pred / q.actual)), 0);
  return Math.exp(s / pairs.length);
}

export interface CvResult {
  error: number;
  pairs: { slug: string; pred: number; actual: number }[];
}

export function crossValidate(benchmarks: Protocol[], keys: FeatureKey[], tiers: TierTable, asOfMs: number): CvResult {
  const pairs: CvResult['pairs'] = [];
  for (let f = 0; f < 5; f++) {
    const test = benchmarks.filter((p) => fnv1a(p.slug) % 5 === f);
    const train = benchmarks.filter((p) => fnv1a(p.slug) % 5 !== f);
    const model = fitOn(train, keys, tiers, asOfMs);
    for (const p of test) pairs.push({ slug: p.slug, pred: Math.exp(model.predict(featureRow(keys, p, model.ctx, asOfMs))), actual: p.mcap_usd! });
  }
  pairs.sort((a, b) => (a.slug < b.slug ? -1 : 1));
  return { error: multiplicativeError(pairs), pairs };
}

export interface WfResult {
  error: number;
  pairs: { slug: string; pred: number; actual: number; listed_at: string }[];
  testCount: number;
}

export const WF_TEST_COUNT = 38;

/**
 * Chronological expanding walk-forward: undated legacy benchmarks are always in the
 * training set; dated ones enter in listed_at order; the newest WF_TEST_COUNT dated
 * benchmarks are each predicted by a model trained only on what came before them.
 */
export function walkForward(benchmarks: Protocol[], keys: FeatureKey[], tiers: TierTable, asOfMs: number): WfResult {
  const undated = benchmarks.filter((p) => p.listed_at === null);
  const dated = benchmarks
    .filter((p) => p.listed_at !== null)
    .sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : a.listed_at! > b.listed_at! ? 1 : a.slug < b.slug ? -1 : 1));
  const nTest = Math.min(WF_TEST_COUNT, Math.max(0, dated.length - 10));
  const train = [...undated, ...dated.slice(0, dated.length - nTest)];
  const pairs: WfResult['pairs'] = [];
  for (const p of dated.slice(dated.length - nTest)) {
    const model = fitOn(train, keys, tiers, asOfMs);
    pairs.push({ slug: p.slug, pred: Math.exp(model.predict(featureRow(keys, p, model.ctx, asOfMs))), actual: p.mcap_usd!, listed_at: p.listed_at! });
    train.push(p);
  }
  return { error: multiplicativeError(pairs), pairs, testCount: pairs.length };
}

/** The naive published baseline: implied value is a flat 0.25 x TVL. */
export function naiveErrors(benchmarks: Protocol[]): { cv: number; wf: number } {
  const all = benchmarks.map((p) => ({ pred: 0.25 * p.tvl_usd, actual: p.mcap_usd! }));
  const dated = benchmarks
    .filter((p) => p.listed_at !== null)
    .sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : a.listed_at! > b.listed_at! ? 1 : a.slug < b.slug ? -1 : 1));
  const test = dated.slice(Math.max(0, dated.length - WF_TEST_COUNT));
  return { cv: multiplicativeError(all), wf: multiplicativeError(test.map((p) => ({ pred: 0.25 * p.tvl_usd, actual: p.mcap_usd! }))) };
}

// ---------------------------------------------------------------------------
// Feature ablation: greedy forward selection gated on BOTH blind tests.
// ---------------------------------------------------------------------------

export interface AblationStep {
  candidate: FeatureKey;
  label: string;
  cvBefore: number;
  cvAfter: number;
  wfBefore: number;
  wfAfter: number;
  kept: boolean;
}

export interface Ablation {
  steps: AblationStep[];
  finalFeatures: FeatureKey[];
  cvError: number;
  wfError: number;
}

const CANDIDATE_ORDER: FeatureKey[] = ['category_tier', 'log_chains', 'tvl_momentum_7d', 'protocol_age'];

export function runAblation(benchmarks: Protocol[], tiers: TierTable, asOfMs: number): Ablation {
  let current: FeatureKey[] = ['log_tvl'];
  let cv = crossValidate(benchmarks, current, tiers, asOfMs).error;
  let wf = walkForward(benchmarks, current, tiers, asOfMs).error;
  const steps: AblationStep[] = [];
  for (const candidate of CANDIDATE_ORDER) {
    const trial = [...current, candidate];
    const cvAfter = crossValidate(benchmarks, trial, tiers, asOfMs).error;
    const wfAfter = walkForward(benchmarks, trial, tiers, asOfMs).error;
    const kept = cvAfter < cv && wfAfter < wf;
    steps.push({ candidate, label: FEATURE_LABELS[candidate], cvBefore: cv, cvAfter, wfBefore: wf, wfAfter, kept });
    if (kept) {
      current = trial;
      cv = cvAfter;
      wf = wfAfter;
    }
  }
  return { steps, finalFeatures: current, cvError: cv, wfError: wf };
}

// ---------------------------------------------------------------------------
// Bands: empirical quantiles of the walk-forward log residuals.
// ---------------------------------------------------------------------------

export function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const at = q * (sorted.length - 1);
  const lo = Math.floor(at);
  const hi = Math.min(sorted.length - 1, lo + 1);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (at - lo);
}

export interface BandInfo {
  q10: number;
  q90: number;
  cvCoverage: number;
  wfCoverage: number;
}

export function bandInfo(wf: WfResult, cv: CvResult): BandInfo {
  const residuals = wf.pairs.map((q) => Math.log(q.actual / q.pred)).sort((a, b) => a - b);
  const q10 = quantile(residuals, 0.1);
  const q90 = quantile(residuals, 0.9);
  const cover = (pairs: { pred: number; actual: number }[]) =>
    pairs.filter((q) => {
      const r = Math.log(q.actual / q.pred);
      return r >= q10 && r <= q90;
    }).length / pairs.length;
  return { q10, q90, cvCoverage: cover(cv.pairs), wfCoverage: cover(wf.pairs) };
}

// ---------------------------------------------------------------------------
// Token odds: hierarchical empirical-Bayes rates over the non-derivative
// universe, validated out-of-fold, then a transparent age-survival hazard.
// ---------------------------------------------------------------------------

export type TvlTier = 't0' | 't1' | 't2' | 't3' | 't4';
export type AgeBand = 'a0' | 'a1' | 'a2' | 'a3' | 'aU';

export function tvlTier(p: Protocol): TvlTier {
  if (p.tvl_usd < 10_000_000) return 't0';
  if (p.tvl_usd < 25_000_000) return 't1';
  if (p.tvl_usd < 50_000_000) return 't2';
  if (p.tvl_usd < 150_000_000) return 't3';
  return 't4';
}

export function ageBand(p: Protocol, asOfMs: number): AgeBand {
  const a = ageYears(p, asOfMs);
  if (a === null) return 'aU';
  if (a < 1) return 'a0';
  if (a < 2) return 'a1';
  if (a < 4) return 'a2';
  return 'a3';
}

/**
 * Shrinkage priors per hierarchy level (age band, then category, then TVL tier).
 * Age leads because it is the strongest stratifier in the snapshot: the token share
 * runs from 0.36 for protocols listed within the last year to 0.89 for 4+ years,
 * while TVL tier alone barely moves it. Each level shrinks toward its parent rate.
 */
export const ODDS_PRIORS = [12, 12, 6];

export interface OddsModel {
  globalRate: number;
  /** P(token recorded) for any protocol, from the shrunk hierarchy. */
  rate: (p: Protocol) => number;
  /** Mean observed age of the protocol's finest stratum, for the hazard. */
  stratumMeanAge: (p: Protocol) => number;
  universeSize: number;
}

type OddsDim = 'age' | 'cat' | 'tier';
const ODDS_ORDER: OddsDim[] = ['age', 'cat', 'tier'];

function oddsDimValue(dim: OddsDim, p: Protocol, asOfMs: number): string {
  if (dim === 'age') return ageBand(p, asOfMs);
  if (dim === 'cat') return p.category ?? '—';
  return tvlTier(p);
}

/** Fit the hierarchy global -> age band -> + category -> + TVL tier, shrinking per level. */
export function fitOdds(universe: Protocol[], asOfMs: number): OddsModel {
  const y = (p: Protocol) => (p.gecko_id !== null || p.symbol !== null ? 1 : 0);
  const globalRate = universe.reduce((a, p) => a + y(p), 0) / universe.length;
  const keyOf = (p: Protocol, upto: number) => ODDS_ORDER.slice(0, upto).map((d) => oddsDimValue(d, p, asOfMs)).join('|');
  const levels: Map<string, number>[] = [];
  let parents = new Map<string, number>([['', globalRate]]);
  for (let li = 0; li < ODDS_ORDER.length; li++) {
    const groups = new Map<string, Protocol[]>();
    for (const p of universe) {
      const k = keyOf(p, li + 1);
      const arr = groups.get(k) ?? [];
      arr.push(p);
      groups.set(k, arr);
    }
    const rates = new Map<string, number>();
    for (const [k, members] of groups) {
      const parent = parents.get(keyOf(members[0]!, li)) ?? globalRate;
      rates.set(k, (members.reduce((a, p) => a + y(p), 0) + ODDS_PRIORS[li]! * parent) / (members.length + ODDS_PRIORS[li]!));
    }
    levels.push(rates);
    parents = rates;
  }
  const meanAge = new Map<string, number>();
  const finest = new Map<string, Protocol[]>();
  for (const p of universe) {
    const k = keyOf(p, ODDS_ORDER.length);
    const arr = finest.get(k) ?? [];
    arr.push(p);
    finest.set(k, arr);
  }
  const universeMeanAge = universe.reduce((a, p) => a + (ageYears(p, asOfMs) ?? 2), 0) / Math.max(1, universe.length);
  for (const [k, members] of finest) {
    meanAge.set(k, members.reduce((a, p) => a + (ageYears(p, asOfMs) ?? 2), 0) / members.length);
  }
  return {
    globalRate,
    rate: (p) => {
      for (let li = ODDS_ORDER.length; li >= 1; li--) {
        const r = levels[li - 1]!.get(keyOf(p, li));
        if (r !== undefined) return r;
      }
      return globalRate;
    },
    stratumMeanAge: (p) => meanAge.get(keyOf(p, ODDS_ORDER.length)) ?? universeMeanAge,
    universeSize: universe.length,
  };
}

export interface OddsValidation {
  brier: number;
  baseBrier: number;
  skillPct: number;
  ecePp: number;
  bins: { lo: number; hi: number; count: number; meanPred: number; observed: number }[];
}

/** Out-of-fold scoring of the odds hierarchy on the same 5-fold hash split. */
export function validateOdds(universe: Protocol[], asOfMs: number): OddsValidation {
  const scored: { p: number; y: number; base: number }[] = [];
  for (let f = 0; f < 5; f++) {
    const test = universe.filter((p) => fnv1a(p.slug) % 5 === f);
    const train = universe.filter((p) => fnv1a(p.slug) % 5 !== f);
    const model = fitOdds(train, asOfMs);
    for (const p of test) {
      scored.push({ p: model.rate(p), y: p.gecko_id !== null || p.symbol !== null ? 1 : 0, base: model.globalRate });
    }
  }
  const brier = scored.reduce((a, s) => a + (s.p - s.y) ** 2, 0) / scored.length;
  const baseBrier = scored.reduce((a, s) => a + (s.base - s.y) ** 2, 0) / scored.length;
  const bins: OddsValidation['bins'] = [];
  let ece = 0;
  for (let b = 0; b < 5; b++) {
    const lo = b / 5;
    const hi = (b + 1) / 5;
    const members = scored.filter((s) => s.p >= lo && (b === 4 ? s.p <= hi : s.p < hi));
    const meanPred = members.length === 0 ? 0 : members.reduce((a, s) => a + s.p, 0) / members.length;
    const observed = members.length === 0 ? 0 : members.reduce((a, s) => a + s.y, 0) / members.length;
    bins.push({ lo, hi, count: members.length, meanPred, observed });
    ece += (members.length / scored.length) * Math.abs(meanPred - observed);
  }
  return { brier, baseBrier, skillPct: (1 - brier / baseBrier) * 100, ecePp: ece * 100, bins };
}

/**
 * Convert a stratum's P(token recorded) into P(token within 12 months) for a protocol
 * that still records none: assume a constant hazard lambda in the stratum, calibrated
 * so the stratum's observed token share is what that hazard produces over the
 * stratum's mean observed age. lambda = -ln(1 - r) / meanAge; p12 = 1 - exp(-lambda).
 */
export function pToken12m(model: OddsModel, p: Protocol): number {
  const r = Math.min(0.97, Math.max(0.02, model.rate(p)));
  const meanAge = Math.max(0.75, model.stratumMeanAge(p));
  const lambda = -Math.log(1 - r) / meanAge;
  return Math.min(0.85, Math.max(0.01, 1 - Math.exp(-lambda)));
}

// ---------------------------------------------------------------------------
// Farm plans: deterministic economics per protocol, stated as assumptions.
// ---------------------------------------------------------------------------

export type FarmClass = 'dex' | 'lending' | 'cdp' | 'yield' | 'curator' | 'rwa' | 'perps' | 'bridge' | 'payments' | 'default';

export function farmClass(category: string | null): FarmClass {
  switch (category) {
    case 'Dexs': return 'dex';
    case 'Lending': case 'Uncollateralized Lending': return 'lending';
    case 'CDP': case 'CDP Manager': return 'cdp';
    case 'Yield': case 'Yield Aggregator': case 'Farm': case 'Leveraged Farming': return 'yield';
    case 'Risk Curators': case 'Onchain Capital Allocator': case 'Collateral Management': case 'Collateral Markets': return 'curator';
    case 'RWA': return 'rwa';
    case 'Derivatives': case 'Options': case 'Options Vault': case 'Interest Rate Derivatives': return 'perps';
    case 'Bridge': case 'Canonical Bridge': case 'Cross Chain Bridge': return 'bridge';
    case 'Payments': case 'Crypto Card Issuer': return 'payments';
    default: return 'default';
  }
}

const WEEKLY_MINUTES: Record<FarmClass, number> = {
  dex: 90, lending: 75, cdp: 75, yield: 60, curator: 45, rwa: 40, perps: 90, bridge: 50, payments: 45, default: 60,
};
const AIRDROP_BASE: Record<FarmClass, number> = {
  dex: 0.07, lending: 0.06, cdp: 0.06, yield: 0.04, curator: 0.035, rwa: 0.04, perps: 0.07, bridge: 0.05, payments: 0.05, default: 0.05,
};
const LOCKUP: Record<FarmClass, { days: number; risk: string }> = {
  dex: { days: 0, risk: 'Low: LP positions exit any block; impermanent loss is the real cost' },
  lending: { days: 0, risk: 'Low: withdrawals are same-day unless utilisation spikes' },
  cdp: { days: 0, risk: 'Low: vault debt can be repaid and closed in one transaction' },
  yield: { days: 7, risk: 'Low-Medium: vault exit queues of up to a week in stressed markets' },
  curator: { days: 0, risk: 'Low: curator vaults redeem on demand; curator strategy risk instead' },
  rwa: { days: 30, risk: 'Medium: off-chain redemption queues run to about a month' },
  perps: { days: 0, risk: 'Medium: margin is at risk of liquidation while positions are open' },
  bridge: { days: 0, risk: 'Medium: bridge counterparty and message-passing risk on every hop' },
  payments: { days: 0, risk: 'Low: balances stay liquid; card spend is the activity' },
  default: { days: 0, risk: 'Low: no lockup assumed; verify per product before depositing' },
};

export const CAMPAIGN_WEEKS = 12;
export const OPPORTUNITY_APY = 0.045;

export function capitalFor(tvl: number): number {
  if (tvl >= 100_000_000) return 10_000;
  if (tvl >= 50_000_000) return 7_500;
  if (tvl >= 20_000_000) return 5_000;
  if (tvl >= 10_000_000) return 3_000;
  return 1_500;
}

export function airdropPct(p: Protocol): number {
  const base = AIRDROP_BASE[farmClass(p.category)];
  const scale = p.tvl_usd >= 100_000_000 ? 0.7 : p.tvl_usd >= 25_000_000 ? 0.85 : 1;
  return Math.round(base * scale * 1000) / 1000;
}

export interface FarmPlan {
  capital_usd: number;
  gas_usd: number;
  weekly_minutes: number;
  total_hours: number;
  dilution_pct: number;
  lockup_days: number;
  lockup_risk: string;
  opportunity_cost_usd: number;
  airdrop_pct: number;
  steps: string[];
}

const fmtUsd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

export function farmPlan(p: Protocol): FarmPlan {
  const cls = farmClass(p.category);
  const capital = capitalFor(p.tvl_usd);
  const nChains = Math.max(1, p.chains.length);
  const gas = Math.round(Math.min(400, (40 + 25 * (nChains - 1)) * (p.chains.includes('Ethereum') ? 2.2 : 1)));
  const weekly = WEEKLY_MINUTES[cls] + 5 * (nChains - 1);
  const hours = Math.round(((weekly * CAMPAIGN_WEEKS) / 60) * 10) / 10;
  const dilution = Math.round(Math.min(80, Math.max(10, 25 + 30 * Math.log10(p.tvl_usd / 1_000_000) - 10 * Math.log10(capital / 1000))));
  const lock = LOCKUP[cls];
  const opp = Math.round(capital * OPPORTUNITY_APY * (CAMPAIGN_WEEKS / 52));
  const pct = airdropPct(p);
  const chainList = p.chains.slice(0, 3).join(', ') || 'its home chain';
  const mainChain = p.chains[0] ?? 'its home chain';
  const steps = buildSteps(cls, p, { capital, gas, weekly, chainList, mainChain });
  return {
    capital_usd: capital,
    gas_usd: gas,
    weekly_minutes: weekly,
    total_hours: hours,
    dilution_pct: dilution,
    lockup_days: lock.days,
    lockup_risk: lock.risk,
    opportunity_cost_usd: opp,
    airdrop_pct: pct,
    steps,
  };
}

function buildSteps(
  cls: FarmClass,
  p: Protocol,
  v: { capital: number; gas: number; weekly: number; chainList: string; mainChain: string },
): string[] {
  const name = p.name;
  const cap = fmtUsd(v.capital);
  const gas = fmtUsd(v.gas);
  const tvl = fmtUsd(p.tvl_usd);
  const open = `Open ${name} on ${v.mainChain} and connect a fresh wallet dedicated to this farm; the protocol records ${tvl} of TVL and no token yet, so every action below is pre-launch activity.`;
  const fund = `Fund the wallet with ${cap} of working capital plus about ${gas} for gas and bridging across the campaign; ${name} is live on ${v.chainList}, so split funds only where you will actually transact.`;
  const cadence = `Keep a ${v.weekly}-minute weekly session for ${CAMPAIGN_WEEKS} weeks: repeat the core action, vary amounts and timing like a real user, and log every transaction hash so the history is provably organic.`;
  const exit = `From week 10, stage the exit: unwind positions gradually, keep the account active with small genuine transactions, and watch ${name}'s official channels for a snapshot or points announcement before moving capital out.`;
  switch (cls) {
    case 'dex':
      return [
        open,
        fund,
        `Swap ${cap} through ${name}'s main pairs on ${v.mainChain} in realistic sizes, then provide two-sided liquidity with half the capital in its deepest pool; rebalance weekly as prices move.`,
        cadence,
      ];
    case 'lending':
      return [
        open,
        fund,
        `Supply ${cap} of a major asset to ${name}'s core market on ${v.mainChain}, then borrow 30-40% against it and re-supply the borrow; keep the health factor above 2.0 at all times.`,
        cadence,
      ];
    case 'cdp':
      return [
        open,
        fund,
        `Open a vault on ${name} with ${cap} of collateral on ${v.mainChain}, mint its stablecoin at a conservative 200%+ collateral ratio, and put the minted amount to work in the protocol's own ecosystem.`,
        cadence,
      ];
    case 'yield':
      return [
        open,
        fund,
        `Deposit ${cap} into ${name}'s flagship vault on ${v.mainChain}; if it offers several vaults, spread across two strategies so the activity history is not a single one-off deposit.`,
        cadence,
      ];
    case 'curator':
      return [
        open,
        fund,
        `Allocate ${cap} across two of ${name}'s curated vaults on ${v.mainChain}; curators track engaged capital, so rotate a small share between vaults monthly rather than parking it untouched.`,
        cadence,
      ];
    case 'rwa':
      return [
        open,
        fund,
        `Complete ${name}'s onboarding or KYC if its market requires it, then subscribe ${cap} to its shortest-duration product on ${v.mainChain}; hold to maturity at least once so the position reads as investment, not churn.`,
        cadence,
      ];
    case 'perps':
      return [
        open,
        fund,
        `Post ${cap} as margin on ${name} (${v.mainChain}) and trade its two most liquid markets with modest size and real holding periods; volume and open interest over time are what a points program can see.`,
        cadence,
      ];
    case 'bridge':
      return [
        open,
        fund,
        `Route transfers through ${name} between ${v.chainList} in both directions, in amounts a real user would move; bridge volume with varied corridors is the measurable activity here.`,
        cadence,
      ];
    case 'payments':
      return [
        open,
        fund,
        `Activate ${name}'s card or payment account, load ${cap} over the campaign in tranches, and route genuine everyday spend through it on ${v.mainChain}; consistent real usage is the signal.`,
        cadence,
      ];
    default:
      return [
        open,
        fund,
        `Use ${name}'s core product on ${v.mainChain} with ${cap} of capital in its primary flow (deposit, stake or transact as the product intends), repeating weekly so the wallet builds a real usage history.`,
        cadence,
      ];
  }
}

// ---------------------------------------------------------------------------
// Assembly: benchmarks, ablation, ensemble, bands, odds, board, audit data.
// ---------------------------------------------------------------------------

/** Categories that are derivative claims on a traded token: never regression benchmarks. */
const BENCHMARK_EXCLUDED = new Set([
  'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'Canonical Bridge', 'Bridge', 'Cross Chain Bridge', 'CEX',
]);

/** Explicit float scalar: implied FDV = fitted market cap x K_FDV. Stated openly. */
export const K_FDV = 1.6;

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  lane: Lane;
  watchlist: boolean;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_years: number | null;
  fdv_low_usd: number;
  fdv_mid_usd: number;
  fdv_high_usd: number;
  spread_log: number;
  fold_preds_usd: number[];
  p_token_12m: number;
  p_token_stratum: number;
  airdrop_pct: number;
  expected_net_usd: number;
  net_per_hour_usd: number;
  breakeven_fdv_usd: number;
  capital_usd: number;
  gas_usd: number;
  weekly_minutes: number;
  total_hours: number;
  dilution_pct: number;
  lockup_days: number;
  lockup_risk: string;
  opportunity_cost_usd: number;
  contributions: { key: string; label: string; value: number; contribution: number }[];
  peers: { slug: string; name: string; tvl_usd: number; mcap_usd: number; mcap_tvl: number }[];
}

export interface Radar {
  as_of: string;
  source: string;
  floor_usd: number;
  universe: number;
  lanes: Record<Lane, number>;
  watchlistTotal: number;
  watchlistCovered: number;
  benchmarks: number;
  naive: { cv: number; wf: number };
  ablation: Ablation;
  bands: BandInfo;
  odds: OddsValidation & { universe: number; globalRate: number };
  rows: BoardRow[];
  wfPoints: { slug: string; name: string; listed_at: string; actual: number; pred: number; inBand: boolean }[];
  excluded: { slug: string; name: string; category: string | null; tvl_usd: number; rule: string; ruleText: string }[];
  coefficients: { key: string; label: string; beta: number }[];
  unavailableFields: string[];
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: Radar } {
  const asOfMs = Date.parse(`${snapshot.as_of}T00:00:00Z`);
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const classified = snapshot.protocols.map((p) => classify(p, bySlug));
  const lanes: Record<Lane, number> = { farmable: 0, monitor: 0, excluded: 0, traded: 0 };
  for (const c of classified) lanes[c.lane] += 1;

  const benchmarks = snapshot.protocols.filter(
    (p) => p.mcap_usd !== null && p.mcap_usd > 0 && !BENCHMARK_EXCLUDED.has(p.category ?? ''),
  );
  const tiers = buildTierTable(benchmarks);
  const naive = naiveErrors(benchmarks);
  const ablation = runAblation(benchmarks, tiers, asOfMs);
  const keys = ablation.finalFeatures;
  const cv = crossValidate(benchmarks, keys, tiers, asOfMs);
  const wf = walkForward(benchmarks, keys, tiers, asOfMs);
  const bands = bandInfo(wf, cv);

  // Ensemble: one model per CV fold; the board prediction is their mean in log space.
  const foldModels: (FittedModel & { ctx: FeatureContext })[] = [];
  for (let f = 0; f < 5; f++) {
    foldModels.push(fitOn(benchmarks.filter((p) => fnv1a(p.slug) % 5 !== f), keys, tiers, asOfMs));
  }
  const fullModel = fitOn(benchmarks, keys, tiers, asOfMs);
  const featureMeans = keys.map((k) => benchmarks.reduce((a, p) => a + featureValue(k, p, fullModel.ctx, asOfMs), 0) / benchmarks.length);

  // Odds universe: board lanes plus traded protocols outside the derivative categories.
  const laneBySlug = new Map(classified.map((c) => [c.protocol.slug, c.lane]));
  const oddsUniverse = snapshot.protocols.filter((p) => {
    const lane = laneBySlug.get(p.slug)!;
    if (lane === 'farmable' || lane === 'monitor') return true;
    if (lane === 'traded') return !DERIVATIVE_CATEGORIES.has(p.category ?? '');
    return false;
  });
  const oddsModel = fitOdds(oddsUniverse, asOfMs);
  const oddsValidation = validateOdds(oddsUniverse, asOfMs);

  const watchlist = new Set(snapshot.watchlist);
  const boardClassified = classified.filter((c) => c.lane === 'farmable' || c.lane === 'monitor');
  const rows: BoardRow[] = [];
  for (const c of boardClassified) {
    const p = c.protocol;
    const foldLogPreds = foldModels.map((m) => m.predict(featureRow(keys, p, m.ctx, asOfMs)));
    const ensLog = foldLogPreds.reduce((a, x) => a + x, 0) / foldLogPreds.length;
    const spread = Math.sqrt(foldLogPreds.reduce((a, x) => a + (x - ensLog) ** 2, 0) / foldLogPreds.length);
    const fdvMid = Math.exp(ensLog) * K_FDV;
    const fdvLow = Math.exp(ensLog + bands.q10) * K_FDV;
    const fdvHigh = Math.exp(ensLog + bands.q90) * K_FDV;
    const p12 = pToken12m(oddsModel, p);
    const plan = farmPlan(p);
    const ev = fdvMid * p12 * plan.airdrop_pct;
    const expectedNet = ev - plan.gas_usd - plan.opportunity_cost_usd;
    const netPerHour = expectedNet / Math.max(0.1, plan.total_hours);
    const breakeven = (plan.gas_usd + plan.opportunity_cost_usd) / Math.max(1e-6, p12 * plan.airdrop_pct);
    const contributions = keys.map((k, j) => ({
      key: k,
      label: FEATURE_LABELS[k],
      value: Math.round(featureValue(k, p, fullModel.ctx, asOfMs) * 10000) / 10000,
      contribution: Math.round(fullModel.beta[j + 1]! * (featureValue(k, p, fullModel.ctx, asOfMs) - featureMeans[j]!) * 10000) / 10000,
    }));
    const peers = benchmarks
      .map((b) => ({ b, d: Math.abs(Math.log(b.tvl_usd / p.tvl_usd)) + ((b.category ?? '') === (p.category ?? '') ? 0 : 0.35) }))
      .sort((a, z) => a.d - z.d || (a.b.slug < z.b.slug ? -1 : 1))
      .slice(0, 5)
      .map(({ b }) => ({ slug: b.slug, name: b.name, tvl_usd: b.tvl_usd, mcap_usd: b.mcap_usd!, mcap_tvl: Math.round((b.mcap_usd! / b.tvl_usd) * 1000) / 1000 }));
    rows.push({
      slug: p.slug,
      name: p.name,
      rank: 0,
      implied_value_usd: Math.max(1, Math.round(ev)),
      farm_steps: plan.steps,
      lane: c.lane,
      watchlist: watchlist.has(p.slug),
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      listed_at: p.listed_at,
      age_years: ageYears(p, asOfMs) === null ? null : Math.round(ageYears(p, asOfMs)! * 100) / 100,
      fdv_low_usd: Math.round(fdvLow),
      fdv_mid_usd: Math.round(fdvMid),
      fdv_high_usd: Math.round(fdvHigh),
      spread_log: Math.round(spread * 10000) / 10000,
      fold_preds_usd: foldLogPreds.map((x) => Math.round(Math.exp(x) * K_FDV)),
      p_token_12m: Math.round(p12 * 10000) / 10000,
      p_token_stratum: Math.round(oddsModel.rate(p) * 10000) / 10000,
      airdrop_pct: plan.airdrop_pct,
      expected_net_usd: Math.round(expectedNet),
      net_per_hour_usd: Math.round(netPerHour * 100) / 100,
      breakeven_fdv_usd: Math.round(breakeven),
      capital_usd: plan.capital_usd,
      gas_usd: plan.gas_usd,
      weekly_minutes: plan.weekly_minutes,
      total_hours: plan.total_hours,
      dilution_pct: plan.dilution_pct,
      lockup_days: plan.lockup_days,
      lockup_risk: plan.lockup_risk,
      opportunity_cost_usd: plan.opportunity_cost_usd,
      contributions,
      peers,
    });
  }
  rows.sort((a, b) => b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1));
  rows.forEach((r, i) => { r.rank = i + 1; });

  const wfPoints = wf.pairs.map((q) => {
    const proto = bySlug.get(q.slug)!;
    const r = Math.log(q.actual / q.pred);
    return { slug: q.slug, name: proto.name, listed_at: q.listed_at, actual: q.actual, pred: Math.round(q.pred), inBand: r >= bands.q10 && r <= bands.q90 };
  });
  const excluded = classified
    .filter((c) => c.lane === 'excluded')
    .map((c) => ({
      slug: c.protocol.slug,
      name: c.protocol.name,
      category: c.protocol.category,
      tvl_usd: c.protocol.tvl_usd,
      rule: c.rule!,
      ruleText: c.ruleText!,
    }));

  const radar: Radar = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    universe: snapshot.protocols.length,
    lanes,
    watchlistTotal: snapshot.watchlist.length,
    watchlistCovered: rows.filter((r) => r.watchlist).length,
    benchmarks: benchmarks.length,
    naive,
    ablation,
    bands,
    odds: { ...oddsValidation, universe: oddsUniverse.length, globalRate: oddsModel.globalRate },
    rows,
    wfPoints,
    excluded,
    coefficients: keys.map((k, j) => ({ key: k, label: FEATURE_LABELS[k], beta: Math.round(fullModel.beta[j + 1]! * 10000) / 10000 })),
    unavailableFields: [
      'fees / revenue: not a field of the sealed snapshot schema (10 fields per protocol) — logged UNAVAILABLE, never estimated',
      'fundraising / raises: not a field of the sealed snapshot schema — logged UNAVAILABLE, never estimated',
      'parent protocol: DefiLlama records it, the snapshot does not carry it — parent links are inferred from slug and name rules only',
    ],
  };
  return { board: rows, radar };
}

/** The gate's board checks, restated: returns the first refusal reason, or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, outside 100..4000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  const ranks = new Set<number>();
  for (const row of board) {
    if (!slugs.has(row.slug)) return `row slug ${row.slug} is not in the snapshot`;
    if (seen.has(row.slug)) return `slug ${row.slug} appears twice`;
    seen.add(row.slug);
    if (!row.name) return `row ${row.slug} has an empty name`;
    if (!Number.isInteger(row.rank) || row.rank < 1) return `row ${row.slug} has a bad rank`;
    ranks.add(row.rank);
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd < 1 || row.implied_value_usd > 100_000_000_000_000) {
      return `row ${row.slug} has an implied value outside the gate's range`;
    }
    if (!Array.isArray(row.farm_steps) || row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `row ${row.slug} must carry 3..12 farm steps`;
    }
    for (const step of row.farm_steps) {
      const t = step.trim();
      if (t.length < 20 || t.length > 600) return `row ${row.slug} has a farm step of ${t.length} characters, outside 20..600`;
    }
  }
  if (ranks.size !== board.length) return 'ranks are not exactly 1..N once each';
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 1; i < byRank.length; i++) {
    if (byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) return 'implied value rises as rank ascends';
  }
  if (board.every((r) => r.implied_value_usd === board[0]!.implied_value_usd)) return 'every implied value is the same';
  for (const slug of snapshot.watchlist) if (!seen.has(slug)) return `watchlist slug ${slug} is missing from the board`;
  return null;
}

/** The dashboard's data file: one deterministic JSON payload behind window.RADAR. */
export function dataScript(radar: Radar): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
