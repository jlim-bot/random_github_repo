import assert from "node:assert/strict";
import test from "node:test";
import {
  backoffMs,
  createFeed,
  createPacer,
  isRateLimit,
  mulberry32,
  nextFeedStep,
  normalizeRepo,
  packCards,
  packCardsExhaustive,
  searchUrl,
  sliderToStars,
  starsToSlider,
} from "../feed.js";

const NOW = () => new Date("2026-06-15T12:00:00Z");

function starFloor(query) {
  const match = query.match(/(?:^|\s)stars:(?:>=(\d+)|(\d+)\.\.(\d+))(?:\s|$)/);
  assert.ok(match, `missing star qualifier in: ${query}`);
  const floor = match[1] != null ? Number(match[1]) : Number(match[2]);
  const ceiling = match[3] != null ? Number(match[3]) : Infinity;
  assert.ok(ceiling >= floor);
  return floor;
}

test("filter cards pack into gaps instead of starting a new row", () => {
  const packed = packCards([
    { w: 100, h: 40 },
    { w: 200, h: 120 },
    { w: 80, h: 40 },
  ], 320, 10);
  assert.deepEqual(packed.placed[0], { x: 0, y: 0, w: 100, h: 40 });
  assert.equal(packed.placed[1].x, 110);
  assert.equal(packed.placed[1].y, 0);
  assert.equal(packed.placed[2].x, 0);
  assert.equal(packed.placed[2].y, 50);
  assert.equal(packed.height, 120);
  const row = packCards([
    { w: 100, h: 100 },
    { w: 200, h: 100 },
    { w: 150, h: 40 },
  ], 320, 10);
  assert.equal(row.placed[2].x, 0);
  assert.equal(row.placed[2].y, 110);
});

function assertValidPack(result, width, gap) {
  assert.equal(result.placed[0].x, 0);
  assert.equal(result.placed[0].y, 0);
  result.placed.forEach((item) => {
    assert.ok(item.x + item.w <= width + 0.5);
    assert.ok(item.y >= 0 && item.x >= 0);
  });
  for (let i = 0; i < result.placed.length; i += 1) {
    for (let j = i + 1; j < result.placed.length; j += 1) {
      const a = result.placed[i];
      const b = result.placed[j];
      const separated = a.x + a.w + gap <= b.x || b.x + b.w + gap <= a.x
        || a.y + a.h + gap <= b.y || b.y + b.h + gap <= a.y;
      assert.equal(separated, true);
    }
  }
  const height = result.placed.reduce((max, item) => Math.max(max, item.y + item.h), 0);
  assert.equal(result.height, height);
}

test("exhaustive packing is never taller than the greedy packer", () => {
  const rng = mulberry32(42);
  const samples = [
    [{ w: 100, h: 40 }, { w: 200, h: 120 }, { w: 80, h: 40 }],
    [{ w: 100, h: 100 }, { w: 200, h: 100 }, { w: 150, h: 40 }],
    [{ w: 142, h: 94 }, { w: 439, h: 214 }, { w: 219, h: 94 }, { w: 339, h: 124 }],
    [{ w: 142, h: 94 }, { w: 358, h: 262 }, { w: 219, h: 94 }, { w: 339, h: 124 }],
  ];
  const widths = [320, 375, 760, 768, 1120, 1200];
  for (let n = 0; n < 40; n += 1) {
    const count = 3 + Math.floor(rng() * 3);
    const sizes = [{ w: 80 + Math.floor(rng() * 80), h: 60 + Math.floor(rng() * 40) }];
    for (let i = 1; i < count; i += 1) {
      sizes.push({ w: 80 + Math.floor(rng() * 360), h: 50 + Math.floor(rng() * 220) });
    }
    samples.push(sizes);
  }
  for (const sizes of samples) {
    for (const width of widths) {
      const greedy = packCards(sizes, width, 12);
      const exhaustive = packCardsExhaustive(sizes, width, 12);
      assert.ok(exhaustive.height <= greedy.height, `${exhaustive.height} > ${greedy.height}`);
      assertValidPack(exhaustive, width, 12);
      assert.equal(exhaustive.placed.length, sizes.length);
    }
  }
});

test("a time budget never packs taller than the greedy placer", () => {
  const rng = mulberry32(9);
  const sizes = [];
  for (let i = 0; i < 14; i += 1) {
    sizes.push({ w: 90 + Math.floor(rng() * 480), h: 50 + Math.floor(rng() * 280) });
  }
  const greedy = packCards(sizes, 1200, 12);
  const limited = packCardsExhaustive(sizes, 1200, 12, { reorder: false, budgetMs: 1 });
  assert.ok(limited.height <= greedy.height);
  assert.equal(typeof limited.capped, "boolean");
  assertValidPack(limited, 1200, 12);
});

test("exhaustive search shortens a pack the greedy placer leaves tall", () => {
  const sizes = [
    { w: 130, h: 103 },
    { w: 260, h: 251 },
    { w: 298, h: 205 },
    { w: 185, h: 260 },
    { w: 264, h: 221 },
  ];
  const greedy = packCards(sizes, 641, 12);
  const fixed = packCardsExhaustive(sizes, 641, 12, { reorder: false });
  const reordered = packCardsExhaustive(sizes, 641, 12);
  assert.ok(fixed.height < greedy.height);
  assert.ok(reordered.height <= fixed.height);
  assertValidPack(fixed, 641, 12);
  assertValidPack(reordered, 641, 12);
});

test("the feed keeps fetching while the end of the list is in view", () => {
  assert.equal(nextFeedStep({ rendered: 20, queued: 0, nearEnd: true, exhausted: false, paused: false }), "fetch");
  assert.equal(nextFeedStep({ rendered: 12, queued: 4, nearEnd: true, exhausted: false, paused: false }), "render");
  assert.equal(nextFeedStep({ rendered: 18, queued: 40, nearEnd: true, exhausted: false, paused: false }), "render");
  assert.equal(nextFeedStep({ rendered: 40, queued: 10, nearEnd: false, exhausted: false, paused: false }), "stop");
  assert.equal(nextFeedStep({ rendered: 8, queued: 0, nearEnd: false, exhausted: false, paused: false }), "fetch");
  assert.equal(nextFeedStep({ rendered: 30, queued: 0, nearEnd: true, exhausted: true, paused: false }), "done");
  assert.equal(nextFeedStep({ rendered: 30, queued: 0, nearEnd: true, exhausted: false, paused: true }), "stop");
});

test("star slider is monotonic and round-trips the presets", () => {
  assert.equal(sliderToStars(0), 0);
  assert.equal(sliderToStars(100), 100_000);
  let previous = -1;
  for (let pos = 0; pos <= 100; pos += 1) {
    const stars = sliderToStars(pos);
    assert.ok(stars >= previous);
    previous = stars;
  }
  for (const stars of [0, 10, 100, 1000, 10_000, 100_000]) {
    assert.equal(sliderToStars(starsToSlider(stars)), stars);
  }
});

test("every generated query respects the star minimum", () => {
  for (const min of [0, 1, 10, 100, 1000, 12_345, 80_000]) {
    const feed = createFeed(min, { rng: mulberry32(min + 7), now: NOW });
    for (let i = 0; i < 40; i += 1) {
      const planned = feed.plan();
      assert.ok(starFloor(planned.q) >= min, planned.q);
      const total = i % 5 === 0 ? 0 : i % 5 === 1 ? 5000 : 40;
      feed.observe(planned, { total_count: total, items: [] });
    }
  }
});

test("empty slices widen the window and huge slices narrow it", () => {
  const feed = createFeed(0, { rng: mulberry32(4), now: NOW });
  const initial = feed.windowMinutes;
  const empty = feed.plan();
  feed.observe(empty, { total_count: 0, items: [] });
  assert.ok(feed.windowMinutes > initial);
  const wide = feed.windowMinutes;
  feed.observe(feed.plan(), { total_count: 8000, items: [] });
  assert.ok(feed.windowMinutes < wide);
});

test("moderate star filters keep a creation window after empty slices", () => {
  const feed = createFeed(1000, { rng: mulberry32(21), now: NOW });
  for (let i = 0; i < 8; i += 1) {
    feed.observe(feed.plan(), { total_count: 0, items: [] });
  }
  const query = feed.plan().q;
  assert.match(query, /created:/);
  assert.ok(starFloor(query) >= 1000);
  assert.ok(feed.windowMinutes <= 60 * 24 * 180);
});

test("high star minimums are not trapped in a short creation window", () => {
  const feed = createFeed(80_000, { rng: mulberry32(9), now: NOW });
  const query = feed.plan().q;
  assert.ok(starFloor(query) >= 80_000);
  assert.equal(query.includes("created:"), false);
});

test("creation windows stay in the past when they are present", () => {
  const now = NOW();
  const feed = createFeed(10, { rng: mulberry32(11), now: NOW });
  for (let i = 0; i < 25; i += 1) {
    const query = feed.plan().q;
    const match = query.match(/created:([^.\s]+)\.\.(\S+?)(?:\s|$)/);
    if (!match) continue;
    const start = Date.parse(match[1]);
    const end = Date.parse(match[2]);
    assert.ok(Number.isFinite(start) && Number.isFinite(end));
    assert.ok(start < end);
    assert.ok(end <= now.getTime());
    feed.observe(feed.plan(), { total_count: 12, items: [] });
  }
});

test("language and last-push filters stay in every query and result", () => {
  const since = new Date("2026-06-01T00:00:00Z");
  const until = new Date("2026-06-20T00:00:00Z");
  const feed = createFeed(10, {
    language: "Python",
    pushedSince: until,
    pushedUntil: since,
    rng: mulberry32(4),
    now: NOW,
  });
  const repo = (id, language, pushedAt, stars) => ({
    id,
    name: `repo-${id}`,
    full_name: `owner/repo-${id}`,
    html_url: `https://github.com/owner/repo-${id}`,
    stargazers_count: stars,
    language,
    pushed_at: pushedAt,
    owner: { login: "owner" },
  });
  for (let i = 0; i < 12; i += 1) {
    const planned = feed.plan();
    assert.ok(starFloor(planned.q) >= 10);
    const languages = [...planned.q.matchAll(/language:(?:"([^"]+)"|(\S+))/g)].map((match) => match[1] || match[2]);
    assert.deepEqual(languages, ["Python"]);
    const pushed = planned.q.match(/pushed:(\S+?)\.\.(\S+?)(?:\s|$)/);
    assert.ok(pushed, planned.q);
    assert.ok(Date.parse(pushed[1]) >= since.getTime() - 1000);
    assert.ok(Date.parse(pushed[2]) <= until.getTime() + 1000);
    if (i === 0) {
      const fresh = feed.observe(planned, {
        total_count: 4,
        items: [
          repo(1, "Python", "2026-06-10T00:00:00Z", 20),
          repo(2, "Go", "2026-06-10T00:00:00Z", 20),
          repo(3, "Python", "2020-01-01T00:00:00Z", 20),
          repo(4, "Python", "2026-06-10T00:00:00Z", 3),
          repo(5, "Python", "2026-06-25T00:00:00Z", 30),
        ],
      });
      assert.deepEqual(fresh.map((item) => item.id), [1]);
    } else {
      feed.observe(planned, { total_count: 2, items: [] });
    }
  }
});

test("results below the minimum and duplicates are dropped", () => {
  const feed = createFeed(10, { rng: mulberry32(3), now: NOW });
  const repo = (id, stars) => ({
    id,
    name: `repo-${id}`,
    full_name: `owner/repo-${id}`,
    html_url: `https://github.com/owner/repo-${id}`,
    stargazers_count: stars,
    description: "A sample",
    language: "Go",
    owner: { login: "owner", avatar_url: "https://avatars.githubusercontent.com/u/1?v=4" },
  });
  const first = feed.observe(feed.plan(), {
    total_count: 3,
    items: [repo(1, 10), repo(2, 3), repo(1, 50)],
  });
  assert.deepEqual(first.map((item) => item.id), [1]);
  assert.equal(first[0].stars, 10);
  assert.equal(first[0].url, "https://github.com/owner/repo-1");
  const second = feed.observe(feed.plan(), {
    total_count: 2,
    items: [repo(1, 12), repo(3, 40)],
  });
  assert.deepEqual(second.map((item) => item.id), [3]);
});

test("repository links and avatars that are not GitHub are discarded", () => {
  const normalized = normalizeRepo({
    id: 5,
    name: "widget",
    full_name: "ada/widget",
    html_url: "javascript:alert(1)",
    stargazers_count: 2,
    owner: { login: "ada", avatar_url: "https://evil.example/a.png" },
  });
  assert.equal(normalized.url, "https://github.com/ada/widget");
  assert.equal(normalized.avatar, "");
});

test("search requests cannot ask for a page past the 1,000-result cap", () => {
  const url = new URL(searchUrl({ q: "stars:>=10", page: 40, perPage: 100, sort: "stars", order: "asc" }));
  assert.equal(url.searchParams.get("page"), "10");
  assert.equal(url.searchParams.get("per_page"), "100");
  assert.equal(url.searchParams.get("q"), "stars:>=10");
  assert.equal(url.searchParams.get("order"), "asc");
});

test("rate-limit responses produce a wait and other 403s do not", () => {
  assert.equal(isRateLimit({ status: 403, message: "Resource not accessible" }), false);
  assert.equal(backoffMs({ status: 200, now: 0 }), 0);
  assert.equal(backoffMs({ status: 403, message: "nope", now: 0 }), 0);
  assert.equal(backoffMs({ status: 429, retryAfter: "5", now: 1000 }), 5000);
  assert.equal(backoffMs({
    status: 403,
    message: "API rate limit exceeded for this IP",
    resetEpochSec: 100,
    now: 90_000,
  }), 11_000);
  assert.equal(isRateLimit({ status: 403, remaining: 0, message: "" }), true);
});

test("the pacer blocks until GitHub's reset and then allows another search", () => {
  let clock = 0;
  const pacer = createPacer({
    now: () => clock,
    capacity: 2,
    intervalMs: 1000,
    initialTokens: 2,
    minGapMs: 100,
  });
  assert.equal(pacer.tryConsume(), true);
  clock = 50;
  assert.equal(pacer.tryConsume(), false);
  clock = 100;
  assert.equal(pacer.tryConsume(), true);
  clock = 200;
  assert.equal(pacer.tryConsume(), false);
  pacer.blockUntil(5000);
  assert.equal(pacer.msUntilReady(), 4800);
  clock = 5000;
  assert.equal(pacer.tryConsume(), true);
});

test("repeated duplicate pages eventually end a small result set", () => {
  const feed = createFeed(100_000, { rng: mulberry32(6), now: NOW });
  const repo = {
    id: 9,
    name: "famous",
    full_name: "octo/famous",
    html_url: "https://github.com/octo/famous",
    stargazers_count: 200_000,
    owner: { login: "octo" },
  };
  const first = feed.observe(feed.plan(), { total_count: 1, items: [repo] });
  assert.equal(first.length, 1);
  for (let i = 0; i < 6; i += 1) {
    feed.observe(feed.plan(), { total_count: 1, items: [repo] });
  }
  assert.equal(feed.exhausted, true);
});
