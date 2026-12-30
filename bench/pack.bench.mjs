import { packCards, packCardsExhaustive } from "../feed.js";

const GAP = 12;
const RUNS = 200;

const realistic = {
  desktop: {
    width: 1200,
    sizes: [
      { w: 142, h: 94 },
      { w: 439, h: 214 },
      { w: 219, h: 94 },
      { w: 339, h: 124 },
    ],
  },
  medium: {
    width: 768,
    sizes: [
      { w: 142, h: 94 },
      { w: 439, h: 214 },
      { w: 219, h: 94 },
      { w: 339, h: 124 },
    ],
  },
  mobile: {
    width: 375,
    sizes: [
      { w: 142, h: 94 },
      { w: 358, h: 262 },
      { w: 219, h: 94 },
      { w: 339, h: 124 },
    ],
  },
};

function percentile(sorted, p) {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function summarize(samples) {
  const sorted = samples.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return {
    median: round(median),
    p95: round(percentile(sorted, 95)),
    max: round(sorted[sorted.length - 1]),
  };
}

function round(value) {
  return Math.round(value * 1000) / 1000;
}

function time(fn) {
  return timeMany([fn]);
}

function timeMany(fns) {
  for (const fn of fns) {
    for (let i = 0; i < 5; i += 1) fn();
  }
  const samples = [];
  for (let i = 0; i < RUNS; i += 1) {
    for (const fn of fns) {
      const started = performance.now();
      fn();
      samples.push(performance.now() - started);
    }
  }
  return summarize(samples);
}

function randomSizes(rng, count) {
  const sizes = [{ w: 120 + Math.floor(rng() * 40), h: 80 + Math.floor(rng() * 30) }];
  for (let i = 1; i < count; i += 1) {
    sizes.push({ w: 140 + Math.floor(rng() * 280), h: 70 + Math.floor(rng() * 180) });
  }
  return sizes;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rows = [];
for (const [name, fixture] of Object.entries(realistic)) {
  const greedyPack = packCards(fixture.sizes, fixture.width, GAP);
  const exhaustivePack = packCardsExhaustive(fixture.sizes, fixture.width, GAP);
  rows.push({
    case: name,
    width: fixture.width,
    greedyMs: time(() => packCards(fixture.sizes, fixture.width, GAP)),
    exhaustiveMs: time(() => packCardsExhaustive(fixture.sizes, fixture.width, GAP)),
    greedyHeight: greedyPack.height,
    exhaustiveHeight: exhaustivePack.height,
    savedPx: greedyPack.height - exhaustivePack.height,
    fixedOrderMs: time(() => packCardsExhaustive(fixture.sizes, fixture.width, GAP, { reorder: false })),
  });
}

const rng = mulberry32(7);
const randomCases = [];
for (let i = 0; i < 30; i += 1) {
  randomCases.push({
    width: 320 + Math.floor(rng() * 900),
    sizes: randomSizes(rng, 4),
  });
}
const randomGreedy = randomCases.map((item) => () => packCards(item.sizes, item.width, GAP));
const randomExhaustive = randomCases.map((item) => () => packCardsExhaustive(item.sizes, item.width, GAP));
const randomFixed = randomCases.map((item) => () => packCardsExhaustive(item.sizes, item.width, GAP, { reorder: false }));
rows.push({
  case: "random x30",
  width: "320-1220",
  greedyMs: timeMany(randomGreedy),
  exhaustiveMs: timeMany(randomExhaustive),
  fixedOrderMs: timeMany(randomFixed),
  note: "one sample per set; 30 widths and size sets",
});

const shaped = realistic.desktop.sizes.map((size, index) => {
  if (index === 1) return { variants: [size, { w: 280, h: 280 }] };
  if (index === 3) return { variants: [size, { w: 180, h: 180 }] };
  return size;
});
rows.push({
  case: "desktop + shape variants",
  width: 1200,
  exhaustiveMs: time(() => packCardsExhaustive(shaped, 1200, GAP)),
  note: "synthetic Stars and Last-push alternates; not used by the page",
});

console.log(JSON.stringify({ runs: RUNS, gap: GAP, rows }, null, 2));
