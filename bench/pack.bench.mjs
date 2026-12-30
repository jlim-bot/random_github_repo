import { packCards, packCardsExhaustive } from "../feed.js";

const GAP = 12;
const COUNTS = [4, 6, 8, 10, 12, 16];
const WIDTHS = [375, 768, 1200];
const DISTS = ["uniform", "small-large", "tall-narrow", "wide-short", "near-full"];
const TRIALS = Number(process.env.TRIALS || 40);
const BUDGET_MS = Number(process.env.BUDGET_MS || 100);
const ALL_ORDERS_MAX = 6;

const realistic = {
  desktop: { width: 1200, sizes: [{ w: 142, h: 94 }, { w: 439, h: 214 }, { w: 219, h: 94 }, { w: 339, h: 124 }] },
  medium: { width: 768, sizes: [{ w: 142, h: 94 }, { w: 439, h: 214 }, { w: 219, h: 94 }, { w: 339, h: 124 }] },
  mobile: { width: 375, sizes: [{ w: 142, h: 94 }, { w: 358, h: 262 }, { w: 219, h: 94 }, { w: 339, h: 124 }] },
};

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function irand(rng, lo, hi) {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

function makeSizes(rng, count, width, dist) {
  const sizes = [];
  for (let i = 0; i < count; i += 1) {
    let w;
    let h;
    if (dist === "small-large") {
      if (rng() < 0.75) {
        w = irand(rng, 80, 180);
        h = irand(rng, 40, 120);
      } else {
        w = irand(rng, 300, 600);
        h = irand(rng, 180, 400);
      }
    } else if (dist === "tall-narrow") {
      w = irand(rng, 80, 160);
      h = irand(rng, 180, 400);
    } else if (dist === "wide-short") {
      w = irand(rng, 280, 600);
      h = irand(rng, 40, 100);
    } else if (dist === "near-full") {
      w = irand(rng, Math.max(80, Math.round(width * 0.72)), width);
      h = irand(rng, 40, 200);
    } else {
      w = irand(rng, 80, 600);
      h = irand(rng, 40, 400);
    }
    sizes.push({ w: Math.min(w, width), h });
  }
  return sizes;
}

function percentile(sorted, p) {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function summarize(samples) {
  if (!samples.length) return null;
  const sorted = samples.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return {
    median: round(median, 3),
    p95: round(percentile(sorted, 95), 3),
    max: round(sorted[sorted.length - 1], 3),
  };
}

function mean(samples) {
  if (!samples.length) return null;
  return round(samples.reduce((sum, value) => sum + value, 0) / samples.length, 1);
}

function round(value, digits) {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

function factorial(n) {
  let value = 1;
  for (let i = 2; i <= n; i += 1) value *= i;
  return value;
}

function timeCall(fn) {
  const started = performance.now();
  const result = fn();
  return { ms: performance.now() - started, result };
}

function blank() {
  return { times: [], heights: [], savedPct: [], shorter: 0, capped: 0, trials: 0 };
}

function finish(bucket) {
  const saved = bucket.savedPct;
  return {
    ms: summarize(bucket.times),
    meanHeight: mean(bucket.heights),
    meanSavedPct: mean(saved),
    maxSavedPct: saved.length ? round(Math.max(...saved), 1) : null,
    shorterPct: bucket.trials ? round((100 * bucket.shorter) / bucket.trials, 1) : null,
    cappedPct: bucket.trials ? round((100 * bucket.capped) / bucket.trials, 1) : null,
    trials: bucket.trials,
  };
}

function record(bucket, ms, height, greedyHeight, capped) {
  bucket.trials += 1;
  bucket.times.push(ms);
  bucket.heights.push(height);
  const saved = greedyHeight > 0 ? (100 * (greedyHeight - height)) / greedyHeight : 0;
  bucket.savedPct.push(saved);
  if (height < greedyHeight) bucket.shorter += 1;
  if (capped) bucket.capped += 1;
}

const rng = mulberry32(20261230);
const cells = [];

for (const dist of DISTS) {
  for (const count of COUNTS) {
    for (const width of WIDTHS) {
      const greedy = blank();
      const fixed = blank();
      const all = blank();
      for (let trial = 0; trial < TRIALS; trial += 1) {
        const sizes = makeSizes(rng, count, width, dist);
        const g = timeCall(() => packCards(sizes, width, GAP));
        record(greedy, g.ms, g.result.height, g.result.height, false);
        const f = timeCall(() => packCardsExhaustive(sizes, width, GAP, {
          reorder: false,
          budgetMs: BUDGET_MS,
        }));
        record(fixed, f.ms, f.result.height, g.result.height, f.result.capped);
        if (count <= ALL_ORDERS_MAX) {
          const a = timeCall(() => packCardsExhaustive(sizes, width, GAP, { budgetMs: BUDGET_MS }));
          record(all, a.ms, a.result.height, g.result.height, a.result.capped);
        }
      }
      cells.push({
        dist,
        count,
        width,
        perms: factorial(count - 1),
        allOrders: count <= ALL_ORDERS_MAX ? "measured" : "impractical",
        greedy: finish(greedy),
        fixed: finish(fixed),
        all: count <= ALL_ORDERS_MAX ? finish(all) : null,
      });
      process.stderr.write(`cell ${dist} n=${count} w=${width}\n`);
    }
  }
}

function growthSizes(seed, count, width) {
  return makeSizes(mulberry32(seed), count, width, "uniform");
}

const growth = [];
for (const count of [4, 6, 7, 8, 10, 12, 16, 20]) {
  for (const width of WIDTHS) {
    const samples = count >= 8 ? 4 : 8;
    const fixedTimes = [];
    const fixedNodes = [];
    let fixedCapped = 0;
    const allTimes = [];
    let allCapped = 0;
    for (let trial = 0; trial < samples; trial += 1) {
      const sizes = growthSizes(1000 + count * 100 + width + trial * 17, count, width);
      const fixedRun = timeCall(() => packCardsExhaustive(sizes, width, GAP, {
        reorder: false,
        budgetMs: 1500,
      }));
      fixedTimes.push(fixedRun.ms);
      fixedNodes.push(fixedRun.result.nodes);
      if (fixedRun.result.capped) fixedCapped += 1;
      if (count <= 8) {
        const allRun = timeCall(() => packCardsExhaustive(sizes, width, GAP, {
          reorderLimit: count - 1,
          budgetMs: count <= 6 ? 1500 : 2000,
        }));
        allTimes.push(allRun.ms);
        if (allRun.result.capped) allCapped += 1;
      }
    }
    const perms = factorial(count - 1);
    const fixedMs = summarize(fixedTimes);
    const allMs = summarize(allTimes);
    growth.push({
      count,
      width,
      samples,
      perms,
      fixedMs,
      medianNodes: summarize(fixedNodes)?.median ?? null,
      fixedCappedPct: round((100 * fixedCapped) / samples, 1),
      allMs,
      allCappedPct: allTimes.length ? round((100 * allCapped) / samples, 1) : null,
      allOrders: count <= 8 ? "measured" : "impractical",
      allEstimateMs: count > 7 && fixedMs
        ? round(fixedMs.median * perms, 1)
        : null,
    });
    process.stderr.write(`growth n=${count} w=${width}\n`);
  }
}

function crosses(ms) {
  if (ms == null) return null;
  if (ms > 50) return ">50ms";
  if (ms > 16) return ">16ms";
  if (ms > 1) return ">1ms";
  return "<1ms";
}

const filterCards = [];
for (const [name, fixture] of Object.entries(realistic)) {
  const greedyTimes = [];
  const fixedTimes = [];
  const allTimes = [];
  for (let i = 0; i < 40; i += 1) {
    greedyTimes.push(timeCall(() => packCards(fixture.sizes, fixture.width, GAP)).ms);
    fixedTimes.push(timeCall(() => packCardsExhaustive(fixture.sizes, fixture.width, GAP, { reorder: false })).ms);
    allTimes.push(timeCall(() => packCardsExhaustive(fixture.sizes, fixture.width, GAP)).ms);
  }
  const greedyPack = packCards(fixture.sizes, fixture.width, GAP);
  const fixedPack = packCardsExhaustive(fixture.sizes, fixture.width, GAP, { reorder: false });
  const allPack = packCardsExhaustive(fixture.sizes, fixture.width, GAP);
  filterCards.push({
    case: name,
    width: fixture.width,
    greedyMs: summarize(greedyTimes),
    fixedMs: summarize(fixedTimes),
    allMs: summarize(allTimes),
    greedyHeight: greedyPack.height,
    fixedHeight: fixedPack.height,
    allHeight: allPack.height,
  });
}

const report = {
  trials: TRIALS,
  budgetMs: BUDGET_MS,
  gap: GAP,
  note: "Matrix exhaustive calls stop at budgetMs. A stopped call is never taller than greedy, and its height is a lower bound on the saving. Growth calls stop at 1500ms for fixed order and 2000ms for all-orders. All-orders past 6 cards is not run in the matrix. allEstimateMs is fixed-order median times (n-1)!, an upper-bound sketch that ignores cross-order pruning.",
  filterCards,
  cells,
  growth: growth.map((row) => ({ ...row, fixedBand: crosses(row.fixedMs?.median), allBand: crosses(row.allMs?.median) })),
};

console.log(JSON.stringify(report));
