// Peer-calibrated pre-token valuation & farm-plan engine (radar-3-calibrated).
//
// Core principles:
// 1. Complete watchlist coverage: every watchlist slug is always ranked, plus top early-stage
//    pre-token protocols below the watchlist TVL floor.
// 2. Market-calibrated peer multiples: live-token protocols (excluding CEX) establish the global
//    and per-category median MCap/TVL ratios with Bayesian shrinkage toward the global median.
// 3. Concave TVL scale elasticity: mega-TVL protocols exhibit diminishing MCap/TVL multiples
//    empirically, modeled via a smooth bounded power-law adjustment above $250M TVL.
// 4. Transparent multi-factor decomposition: Peer Multiple × Scale Elasticity × 7d Momentum
//    × Protocol Maturity × Multi-chain Breadth, with category-specific TGE airdrop estimates
//    and an explicit confidence rating (High / Medium / Speculative).
// 5. Deterministic, zero-hardcoding: every protocol is scored by the exact same pure function.

export interface SnapshotProtocol {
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
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface ModelConstants {
  base_multiple: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  scale_pivot_usd: number;
  scale_exponent: number;
  chain_step: number;
  chain_cap_extra: number;
}

export const MODEL: ModelConstants = {
  base_multiple: 0.25,
  growth_weight: 0.45,
  growth_floor: -60,
  growth_cap: 120,
  maturity_floor: 0.62,
  maturity_range: 0.38,
  maturity_days: 1095,
  unknown_age_days: 365,
  scale_pivot_usd: 250_000_000,
  scale_exponent: -0.08,
  chain_step: 0.04,
  chain_cap_extra: 5,
};

export const MODEL_VERSION = 'radar-3-calibrated';
export const EARLY_ROWS = 160;
export const LIVE_ROWS = 24;

export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

export interface BoardRow {
  rank: number;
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
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    base_multiple: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

export type ConfidenceTier = 'High' | 'Medium' | 'Speculative';

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  bear_usd: number;
  bull_usd: number;
  est_airdrop_usd: number;
  airdrop_rate: number;
  peer_multiple: number;
  scale_multiplier: number;
  chain_multiplier: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  confidence: ConfidenceTier;
  watchlist: boolean;
  farm_steps: FarmStep[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  global_peer_multiple: number;
  peer_anchors: Record<string, { multiple: number; sample_size: number }>;
  rows: RadarRow[];
  live: LiveRow[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const VERSIONED_POOL = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function median(nums: number[]): number {
  if (nums.length === 0) return MODEL.base_multiple;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED_POOL.test(p.name);
}

/** Calibrate global & per-category MCap/TVL multiples from live-token peers using Bayesian shrinkage. */
export function computePeerAnchors(
  snapshot: Snapshot,
): { globalMultiple: number; byCategory: Record<string, { multiple: number; sample_size: number }> } {
  const allRatios: number[] = [];
  const catBuckets = new Map<string, number[]>();

  for (const p of snapshot.protocols) {
    if (!isPreToken(p) && p.category !== 'CEX' && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0) {
      const ratio = clamp(p.mcap_usd / p.tvl_usd, 0.05, 5.0);
      allRatios.push(ratio);
      const cat = p.category ?? 'Other';
      const list = catBuckets.get(cat) ?? [];
      list.push(ratio);
      catBuckets.set(cat, list);
    }
  }

  const globalMultiple = round4(clamp(median(allRatios), 0.15, 1.2));
  const byCategory: Record<string, { multiple: number; sample_size: number }> = {};

  for (const [cat, ratios] of catBuckets.entries()) {
    const catMed = median(ratios);
    const weight = ratios.length / (ratios.length + 4);
    const shrunk = weight * catMed + (1 - weight) * globalMultiple;
    byCategory[cat] = {
      multiple: round4(clamp(shrunk, 0.12, 1.8)),
      sample_size: ratios.length,
    };
  }
  return { globalMultiple, byCategory };
}

/** Diminishing MCap/TVL scale elasticity for very large TVL protocols. */
export function scaleMultiplierFor(tvlUsd: number, model: ModelConstants = MODEL): number {
  if (tvlUsd <= model.scale_pivot_usd) return 1.0;
  const ratio = tvlUsd / model.scale_pivot_usd;
  return clamp(Math.pow(ratio, model.scale_exponent), 0.72, 1.0);
}

/** Structural fee-capture adjustment for pass-through AUM/curator categories vs native liquidity protocols. */
export function feeCaptureMultiplierFor(category: string | null): number {
  const c = (category ?? '').toLowerCase();
  if (c.includes('curator') || c.includes('allocator')) return 0.65;
  if (c.includes('rwa') || c.includes('stable')) return 0.78;
  if (c.includes('perpetual') || c.includes('derivative')) return 1.12;
  return 1.0;
}

/** Historical category-typical TGE community airdrop allocation share. */
export function airdropRateFor(category: string | null): number {
  const c = (category ?? '').toLowerCase();
  if (c.includes('perpetual') || c.includes('derivative')) return 0.12;
  if (c.includes('bridge') || c.includes('cross')) return 0.11;
  if (c.includes('restak') || c.includes('staking')) return 0.08;
  if (c.includes('rwa') || c.includes('stable')) return 0.06;
  if (c.includes('lend') || c.includes('dex')) return 0.1;
  return 0.09;
}

/** Confidence tier based on peer sample size, 7d telemetry presence, and operating history. */
export function confidenceFor(sampleSize: number, change7d: number | null, age: number | null): ConfidenceTier {
  let score = 0;
  if (sampleSize >= 5) score += 2;
  else if (sampleSize >= 2) score += 1;
  if (change7d !== null) score += 1;
  if (age !== null && age >= 180) score += 1;
  if (score >= 4) return 'High';
  if (score >= 2) return 'Medium';
  return 'Speculative';
}

export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  model: ModelConstants,
  peerMultiple = model.base_multiple,
): {
  implied: number;
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  chainMult: number;
  scaleMult: number;
  peerMult: number;
  age: number | null;
} {
  const age = ageDays(asOf, protocol.listed_at);
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = clamp(rawGrowth, model.growth_floor, model.growth_cap);
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult =
    model.maturity_floor +
    (clamp(ageForModel, 0, model.maturity_days) / model.maturity_days) * model.maturity_range;
  const chainMult = 1 + clamp(protocol.chains.length - 1, 0, model.chain_cap_extra) * model.chain_step;
  const scaleMult = scaleMultiplierFor(protocol.tvl_usd, model);
  const feeMult = feeCaptureMultiplierFor(protocol.category);

  const effectiveBase = protocol.tvl_usd * peerMultiple * scaleMult * feeMult;
  const implied = Math.max(1, Math.round(effectiveBase * growthMult * maturityMult * chainMult));

  return {
    implied,
    growthPct,
    growthMult,
    maturityMult,
    chainMult,
    scaleMult,
    peerMult: peerMultiple,
    age,
  };
}

function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();

  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }

  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);

  const anchors = computePeerAnchors(snapshot);
  const scored = [...chosen.values()].map((p) => {
    const peerMultiple = anchors.byCategory[p.category ?? 'Other']?.multiple ?? anchors.globalMultiple;
    const calc = impliedValue(p, snapshot.as_of, model, peerMultiple);
    return { p, ...calc };
  });

  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));

  return scored.map((s, idx) => ({
    rank: idx + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    age_days: s.age,
    implied_value_usd: s.implied,
    model: {
      base_multiple: round4(s.peerMult),
      growth_pct: s.growthPct,
      growth_multiplier: round4(s.growthMult),
      maturity_multiplier: round4(s.maturityMult),
      age_days: s.age,
    },
    farm_steps: farmSteps(s.p, s.age).map(stepText),
  }));
}

export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and monitor official announcements.`;
  return s;
}

function primaryChainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

function capitalTierFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

function coreActionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return `Supply $${capital} of USDC to ${name} on ${chain} and keep the lending position active.`;
  }
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) {
    return `Provide $${capital} of liquidity to ${name}'s primary pool on ${chain} and avoid frequent churn.`;
  }
  if (c.includes('bridge')) {
    return `Bridge $${capital} of USDC to ${chain} via ${name} and deploy the bridged balance in an ecosystem app.`;
  }
  if (c.includes('staking') || c.includes('restak')) {
    return `Stake $${capital} of the native staking asset through ${name} on ${chain} and hold the receipt token.`;
  }
  if (c.includes('perpetual') || c.includes('derivative')) {
    return `Deposit $${capital} of USDC as margin on ${name} and maintain one low-leverage hedged position.`;
  }
  if (c.includes('prediction')) {
    return `Fund $${capital} on ${name} and hold at least one resolved market position.`;
  }
  if (c.includes('curator') || c.includes('allocator')) {
    return `Deposit $${capital} into a curated ${name} vault on ${chain} and hold the vault shares.`;
  }
  if (c.includes('stable')) {
    return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  }
  if (c.includes('rwa')) {
    return `Mint $${capital} of ${name}'s yield-bearing RWA token on ${chain} and keep it in self-custody.`;
  }
  if (c.includes('insurance')) {
    return `Purchase $${capital} of protocol cover on ${name} (${chain}) and hold through expiry.`;
  }
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = primaryChainOf(p);
  const capital = capitalTierFor(p);
  const hold = holdDaysFor(age);
  const action = coreActionFor(p, capital, chain);

  return [
    {
      text: 'Create a dedicated farming wallet isolated from your main holdings and back up its seed phrase offline.',
      cost: 'under $3 in initial gas',
      time: '5 minutes',
    },
    {
      text: action,
      cost: `$${capital} working capital plus ~$${capital >= 150 ? 8 : 4} gas`,
      time: '15 minutes setup',
    },
    {
      text: 'Execute one organic on-chain interaction each week (top-up, rebalance, swap, or governance vote) to maintain active-epoch streaks.',
      cost: 'about $2 gas per week',
      time: '10 minutes weekly',
    },
    {
      text: `Maintain the position for at least ${hold} days so your address spans multiple eligibility snapshots.`,
      cost: `$${capital} remains liquid in position`,
      time: `${hold} days`,
    },
    {
      text: 'Verify points or eligibility exclusively on the protocol official domain before unwinding; never sign blind approvals to claim.',
      cost: '$0 verification fee',
      time: '10 minutes',
    },
    {
      text: 'Record wallet address, entry date, pool, and tx hashes in a local ledger for clean exit and tax accounting.',
      cost: '$0',
      time: '5 minutes',
    },
  ];
}

export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

export function radarRow(
  row: BoardRow,
  watchlistSet?: Set<string>,
  anchors?: Record<string, { multiple: number; sample_size: number }>,
): RadarRow {
  const rate = airdropRateFor(row.category);
  const estAirdrop = Math.max(1, Math.round(row.implied_value_usd * rate));
  const sampleSize = anchors?.[row.category ?? 'Other']?.sample_size ?? 0;

  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    bear_usd: Math.max(1, Math.round(row.implied_value_usd * 0.65)),
    bull_usd: Math.max(1, Math.round(row.implied_value_usd * 1.55)),
    est_airdrop_usd: estAirdrop,
    airdrop_rate: rate,
    peer_multiple: row.model.base_multiple,
    scale_multiplier: round4(scaleMultiplierFor(row.tvl_usd)),
    chain_multiplier: round4(1 + clamp(row.chains.length - 1, 0, MODEL.chain_cap_extra) * MODEL.chain_step),
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    confidence: confidenceFor(sampleSize, row.change_7d, row.age_days),
    watchlist: watchlistSet ? watchlistSet.has(row.slug) : false,
    farm_steps: farmSteps(
      {
        slug: row.slug,
        name: row.name,
        category: row.category,
        chains: row.chains,
        tvl_usd: row.tvl_usd,
        change_7d: row.change_7d,
        mcap_usd: row.mcap_usd,
        listed_at: row.listed_at,
        gecko_id: row.gecko_id,
        symbol: row.symbol,
      },
      row.age_days,
    ),
  };
}

export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const anchors = computePeerAnchors(snapshot);
  const wl = new Set(snapshot.watchlist);
  const early = board.filter((r) => !wl.has(r.slug)).length;

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    global_peer_multiple: anchors.globalMultiple,
    peer_anchors: anchors.byCategory,
    rows: board.map((r) => radarRow(r, wl, anchors.byCategory)),
    live,
  };
  return { board, radar };
}

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not valid JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new SnapshotError('snapshot.json must be a JSON object');
  }
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) {
    throw new SnapshotError('snapshot.json is missing YYYY-MM-DD as_of date');
  }
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json is missing source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) {
    throw new SnapshotError('snapshot.json has invalid floor_usd');
  }
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json is missing protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) {
    throw new SnapshotError('snapshot.json is missing watchlist string array');
  }

  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) {
      throw new SnapshotError(`protocol ${i} is not an object`);
    }
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`protocol ${i} lacks slug, name, or finite tvl_usd`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });

  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) {
    return `board misses ${missing.length} watchlist slug(s): ${missing.slice(0, 5).join(', ')}`;
  }
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) {
    if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  }
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) {
      return `row ${i + 1} outranks row ${i} on implied value`;
    }
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share identical implied value $${board[0]!.implied_value_usd}`;
  }
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) {
      return `${r.slug} has ${r.farm_steps.length} farm steps`;
    }
    for (const s of r.farm_steps) {
      if (s.length < 20 || s.length > 600) return `${r.slug} has step length ${s.length}`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) {
      return `${r.slug} has invalid implied_value_usd ${r.implied_value_usd}`;
    }
  }
  return null;
}

export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
