/**
 * Random public repositories via GitHub's unauthenticated search API.
 *
 * The "list public repositories" endpoint omits stars, language, and
 * description, so filling a card from it would cost a second request per
 * repo against a limit of about 60 per hour. Search returns full cards in
 * batches of 100, but only the first 1,000 hits of a query are readable and
 * unauthenticated search is capped at about 10 requests a minute.
 *
 * Each request therefore targets a different small slice: a star band at or
 * above the user's minimum, a random creation-time window, and often a
 * language or repository size. The window grows when a slice is empty and
 * shrinks when it is too large to page through, so scrolling can keep
 * revealing new repositories instead of stopping at one 1,000-result page.
 */

const SEARCH_URL = "https://api.github.com/search/repositories";
const SLIDER_MAX_STARS = 100_000;
const MIN_WINDOW_MINUTES = 1;
const MAX_WINDOW_MINUTES = 60 * 24 * 365 * 12;
const OMIT_CREATED_AFTER_MINUTES = 60 * 24 * 400;
const EARLIEST_MS = Date.UTC(2008, 0, 1);

const LANGUAGES = [
  "JavaScript", "Python", "TypeScript", "Java", "Go", "Rust", "C", "C++", "C#",
  "PHP", "Ruby", "Swift", "Kotlin", "Dart", "Shell", "HTML", "CSS", "Vue",
  "Lua", "Scala", "Haskell", "Elixir", "Zig", "Perl", "PowerShell",
  "Objective-C", "Jupyter Notebook", "Clojure", "OCaml", "Julia", "Groovy",
  "Erlang", "F#", "R", "Dockerfile", "SCSS", "TeX", "Astro", "Svelte",
];

export const FILTER_LANGUAGES = LANGUAGES;

const SIZE_BUCKETS = [
  "size:0..2",
  "size:3..20",
  "size:21..80",
  "size:81..300",
  "size:301..1500",
  "size:>=1501",
];

const YEAR_WEIGHTS = [
  [2008, 1], [2009, 2], [2010, 3], [2011, 4], [2012, 6],
  [2013, 10], [2014, 14], [2015, 20], [2016, 28], [2017, 36],
  [2018, 48], [2019, 64], [2020, 80], [2021, 100], [2022, 120],
  [2023, 140], [2024, 160], [2025, 180], [2026, 200], [2027, 210],
];

/**
 * Place content-sized cards in a row-width bin.
 * The first card stays at the top-left. Each later card uses the gap that
 * keeps the pack shortest, then the topmost, then the leftmost.
 */
export function packCards(sizes, containerWidth, gap = 0) {
  const width = Math.max(0, Number(containerWidth) || 0);
  const placed = [];
  sizes.forEach((size, index) => {
    const w = Math.min(Math.max(0, size.w), width || size.w);
    const h = Math.max(0, size.h);
    if (index === 0 || width === 0) {
      placed.push({ x: 0, y: 0, w, h });
      return;
    }
    const candidates = [{ x: 0, y: 0 }];
    for (const item of placed) {
      candidates.push({ x: item.x + item.w + gap, y: item.y });
      candidates.push({ x: item.x, y: item.y + item.h + gap });
      candidates.push({ x: 0, y: item.y + item.h + gap });
    }
    let best = null;
    for (const candidate of candidates) {
      if (candidate.x + w > width + 0.5) continue;
      if (overlaps(candidate.x, candidate.y, w, h, placed, gap)) continue;
      const used = placed.reduce((max, item) => Math.max(max, item.y + item.h), 0);
      const packHeight = Math.max(used, candidate.y + h);
      const better = !best
        || packHeight < best.packHeight
        || (packHeight === best.packHeight && candidate.y < best.y)
        || (packHeight === best.packHeight && candidate.y === best.y && candidate.x < best.x);
      if (better) best = { x: candidate.x, y: candidate.y, packHeight };
    }
    if (!best) {
      const y = placed.reduce((max, item) => Math.max(max, item.y + item.h), 0) + gap;
      best = { x: 0, y };
    }
    placed.push({ x: best.x, y: best.y, w, h });
  });
  const height = placed.reduce((max, item) => Math.max(max, item.y + item.h), 0);
  return { placed, height };
}

/**
 * Search every legal spot for the lowest pack. The first card stays at the
 * top-left. Cards after the first are also tried in every order when there
 * are at most six of them, unless `options.reorder` is false. `reorderLimit`
 * raises that cap. Optional `variants` on a card try alternate widths and
 * heights. `budgetMs` stops the search early; a stopped search is never
 * taller than the greedy pack. Ties prefer the topmost, then the leftmost.
 */
export function packCardsExhaustive(sizes, containerWidth, gap = 0, options = {}) {
  const width = Math.max(0, Number(containerWidth) || 0);
  const spacing = Math.max(0, gap);
  const items = sizes.map((size, index) => ({
    index,
    variants: cardVariants(size, width),
  }));
  if (items.length === 0) return { placed: [], height: 0, capped: false, nodes: 0 };
  const rest = items.slice(1);
  const reorderLimit = Number.isFinite(options.reorderLimit) ? options.reorderLimit : 6;
  const reorder = options.reorder !== false && rest.length <= reorderLimit;
  const orders = reorder ? permutations(rest) : [rest];
  const budgetMs = Number(options.budgetMs);
  const deadline = budgetMs > 0 ? performance.now() + budgetMs : Infinity;
  const stats = { nodes: 0, capped: false };
  let best = null;
  for (const order of orders) {
    if (stats.capped) break;
    const found = searchPlacement([items[0], ...order], width, spacing, best, deadline, stats);
    if (found && layoutBetter(found, best)) best = found;
  }
  if (stats.capped) {
    const greedy = packCards(sizes, width, spacing);
    if (!best || greedy.height < best.height) {
      return { ...greedy, capped: true, nodes: stats.nodes };
    }
  }
  if (!best) return { ...packCards(sizes, width, spacing), capped: stats.capped, nodes: stats.nodes };
  const placed = new Array(items.length);
  for (const item of best.placed) {
    placed[item.index] = { x: item.x, y: item.y, w: item.w, h: item.h };
  }
  return { placed, height: best.height, capped: stats.capped, nodes: stats.nodes };
}

function cardVariants(size, width) {
  const source = Array.isArray(size.variants) && size.variants.length ? size.variants : [size];
  return source.map((item) => ({
    w: Math.min(Math.max(0, item.w), width || item.w),
    h: Math.max(0, item.h),
  }));
}

function permutations(list) {
  if (list.length <= 1) return [list.slice()];
  const result = [];
  list.forEach((item, index) => {
    const rest = list.slice(0, index).concat(list.slice(index + 1));
    for (const order of permutations(rest)) result.push([item, ...order]);
  });
  return result;
}

function searchPlacement(sequence, width, gap, knownBest, deadline, stats) {
  let best = knownBest;
  const placed = [];
  const limited = deadline < Infinity;

  function visit(index) {
    stats.nodes += 1;
    if (limited && (stats.nodes & 63) === 0 && performance.now() > deadline) {
      stats.capped = true;
      return;
    }
    const used = placed.reduce((max, item) => Math.max(max, item.y + item.h), 0);
    if (best && used > best.height) return;
    if (index === sequence.length) {
      const layout = {
        height: used,
        placed: placed.map((item) => ({ ...item })),
      };
      if (layoutBetter(layout, best)) best = layout;
      return;
    }
    const spots = index === 0 ? [{ x: 0, y: 0 }] : candidateSpots(placed, gap);
    for (const variant of sequence[index].variants) {
      if (stats.capped) return;
      for (const spot of spots) {
        if (stats.capped) return;
        if (width && spot.x + variant.w > width + 0.5) continue;
        if (overlaps(spot.x, spot.y, variant.w, variant.h, placed, gap)) continue;
        const packHeight = Math.max(used, spot.y + variant.h);
        if (best && packHeight > best.height) continue;
        placed.push({
          index: sequence[index].index,
          x: spot.x,
          y: spot.y,
          w: variant.w,
          h: variant.h,
        });
        visit(index + 1);
        placed.pop();
        if (stats.capped) return;
      }
    }
  }

  visit(0);
  return best;
}

function candidateSpots(placed, gap) {
  const spots = [{ x: 0, y: 0 }];
  const seen = new Set(["0,0"]);
  for (const item of placed) {
    const pair = [
      { x: item.x + item.w + gap, y: item.y },
      { x: item.x, y: item.y + item.h + gap },
      { x: 0, y: item.y + item.h + gap },
    ];
    for (const spot of pair) {
      const key = `${spot.x},${spot.y}`;
      if (seen.has(key)) continue;
      seen.add(key);
      spots.push(spot);
    }
  }
  return spots;
}

function layoutBetter(next, best) {
  if (!next) return false;
  if (!best) return true;
  if (next.height !== best.height) return next.height < best.height;
  const nextY = next.placed.reduce((sum, item) => sum + item.y, 0);
  const bestY = best.placed.reduce((sum, item) => sum + item.y, 0);
  if (nextY !== bestY) return nextY < bestY;
  const nextX = next.placed.reduce((sum, item) => sum + item.x, 0);
  const bestX = best.placed.reduce((sum, item) => sum + item.x, 0);
  return nextX < bestX;
}

function overlaps(x, y, w, h, placed, gap) {
  return placed.some((item) =>
    x < item.x + item.w + gap
    && x + w + gap > item.x
    && y < item.y + item.h + gap
    && y + h + gap > item.y
  );
}

export function normalizeMinStars(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(n, 10_000_000);
}

export function normalizeLanguage(value) {
  return LANGUAGES.includes(value) ? value : "";
}

export function normalizePushedSince(value, now = new Date()) {
  if (value == null || value === "") return null;
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const nowMs = now.getTime();
  if (date.getTime() > nowMs) return new Date(nowMs);
  if (date.getTime() < EARLIEST_MS) return new Date(EARLIEST_MS);
  return date;
}

export function sliderToStars(position) {
  const pos = clamp(Math.round(Number(position) || 0), 0, 100);
  if (pos <= 0) return 0;
  return Math.max(1, Math.round(SLIDER_MAX_STARS ** (pos / 100)));
}

export function starsToSlider(stars) {
  const n = normalizeMinStars(stars);
  if (n <= 0) return 0;
  const pos = Math.round((100 * Math.log(Math.min(n, SLIDER_MAX_STARS))) / Math.log(SLIDER_MAX_STARS));
  return clamp(pos, 1, 100);
}

/**
 * Decide the next step while filling the list.
 * `nearEnd` means the user can see, or is about to see, the bottom.
 * Buffered repositories are shown first. An empty buffer starts another search.
 */
export function nextFeedStep({ rendered, queued, nearEnd, exhausted, paused }) {
  if (paused) return "stop";
  const filling = rendered < 12 || nearEnd;
  if (!filling) return "stop";
  if (queued > 0) return "render";
  if (exhausted) return "done";
  return "fetch";
}

export function formatCount(value) {
  const n = Math.max(0, Math.floor(Number(value) || 0));
  return n.toLocaleString("en-US");
}

export function isRateLimit({ status, message = "", remaining = null } = {}) {
  if (status === 429) return true;
  if (status === 403 && remaining === 0) return true;
  if (status === 403 && /rate limit|abuse detection/i.test(String(message))) return true;
  return false;
}

export function backoffMs({
  status,
  message = "",
  remaining = null,
  resetEpochSec = null,
  retryAfter = null,
  now = Date.now(),
} = {}) {
  if (!isRateLimit({ status, message, remaining })) return 0;
  const retry = parseRetryAfter(retryAfter, now);
  if (retry != null) return Math.max(1000, retry);
  if (Number.isFinite(resetEpochSec)) {
    return Math.max(1000, resetEpochSec * 1000 - now + 1000);
  }
  if (/secondary|abuse/i.test(String(message))) return 30_000;
  return 15_000;
}

/**
 * Spaces searches so a long scrolling session stays under GitHub's
 * unauthenticated search budget instead of slamming into a hard 403.
 */
export function createPacer({
  now = Date.now,
  capacity = 6,
  intervalMs = 7_000,
  initialTokens = 4,
  minGapMs = 700,
} = {}) {
  let tokens = initialTokens;
  let updatedAt = now();
  let blockedUntil = 0;
  let lastStart = null;

  function refill(at) {
    if (at <= updatedAt) return;
    const gained = Math.floor((at - updatedAt) / intervalMs);
    if (gained > 0) {
      tokens = Math.min(capacity, tokens + gained);
      updatedAt += gained * intervalMs;
    }
  }

  return {
    tryConsume(at = now()) {
      refill(at);
      if (at < blockedUntil) return false;
      if (tokens < 1) return false;
      if (lastStart != null && at - lastStart < minGapMs) return false;
      tokens -= 1;
      lastStart = at;
      return true;
    },
    msUntilReady(at = now()) {
      refill(at);
      if (at < blockedUntil) return blockedUntil - at;
      if (tokens < 1) return Math.max(0, intervalMs - (at - updatedAt));
      if (lastStart != null && at - lastStart < minGapMs) return minGapMs - (at - lastStart);
      return 0;
    },
    blockUntil(epochMs) {
      blockedUntil = Math.max(blockedUntil, epochMs);
      tokens = 1;
      updatedAt = epochMs;
      lastStart = null;
    },
  };
}

export function searchUrl(query) {
  const url = new URL(SEARCH_URL);
  const perPage = clamp(query.perPage || 100, 1, 100);
  const maxPage = Math.max(1, Math.floor(1000 / perPage));
  const page = clamp(query.page || 1, 1, maxPage);
  url.searchParams.set("q", query.q);
  url.searchParams.set("per_page", String(perPage));
  url.searchParams.set("page", String(page));
  if (query.sort) {
    url.searchParams.set("sort", query.sort);
    url.searchParams.set("order", query.order === "asc" ? "asc" : "desc");
  }
  return url.toString();
}

export function createFeed(minStars, options = {}) {
  const min = normalizeMinStars(minStars);
  const rng = options.rng || Math.random;
  const now = options.now || (() => new Date());
  const language = normalizeLanguage(options.language);
  const clock = now();
  const bounds = pushBounds(options.pushedSince, options.pushedUntil, clock);
  const pushedSince = bounds.since;
  const pushedUntil = bounds.until;
  const state = {
    windowMinutes: initialWindowMinutes(min, pushedSince, pushedUntil, clock),
    maxWindowMinutes: dateSpanMinutes(pushedSince, pushedUntil, clock) || maxWindowMinutes(min),
    preferWideStars: false,
    preferNarrowStars: false,
    extraChance: min >= 1000 ? 0.25 : min >= 10 ? 0.4 : 0.7,
    recent: [],
  };
  const seen = new Set();
  let followUp = null;
  let emptyStreak = 0;
  let dupStreak = 0;
  let exhausted = false;

  function plan() {
    if (followUp) {
      const next = followUp;
      followUp = null;
      return next;
    }
    let query = buildQuery(min, state, rng, now(), language, pushedSince, pushedUntil);
    for (let attempt = 0; attempt < 4 && state.recent.includes(query.q); attempt += 1) {
      query = buildQuery(min, state, rng, now(), language, pushedSince, pushedUntil);
    }
    state.recent.push(query.q);
    if (state.recent.length > 24) state.recent.shift();
    return query;
  }

  function restore(query) {
    if (!followUp && query && query.page > 1) followUp = query;
  }

  function observe(query, payload) {
    const total = Number(payload && payload.total_count) || 0;
    const items = Array.isArray(payload && payload.items) ? payload.items : [];
    adapt(state, total);
    const fresh = [];
    for (const repo of shuffle(items, rng)) {
      const normalized = normalizeRepo(repo);
      if (!accepts(normalized, min, language, pushedSince, pushedUntil) || seen.has(normalized.id)) continue;
      seen.add(normalized.id);
      fresh.push(normalized);
    }
    if (fresh.length === 0) {
      emptyStreak += 1;
      const covered = total > 0 && total <= 1000 && seen.size >= Math.min(total, 1000) * 0.9;
      dupStreak = covered ? dupStreak + 1 : 0;
    } else {
      emptyStreak = 0;
      dupStreak = 0;
    }
    if (dupStreak >= 6 && seen.size > 0) exhausted = true;
    if (query && query.page === 1 && total > (query.perPage || 100) && fresh.length > 0) {
      const pages = Math.min(10, Math.ceil(Math.min(total, 1000) / (query.perPage || 100)));
      if (pages > 1) {
        followUp = { ...query, page: 2 + Math.floor(rng() * (pages - 1)) };
      }
    }
    return fresh;
  }

  function retry() {
    emptyStreak = 0;
    dupStreak = 0;
    exhausted = false;
    state.preferWideStars = true;
    state.extraChance = Math.max(0, state.extraChance - 0.15);
    state.windowMinutes = clamp(state.windowMinutes * 2, MIN_WINDOW_MINUTES, state.maxWindowMinutes);
  }

  return {
    get minStars() { return min; },
    get language() { return language; },
    get pushedSince() { return pushedSince; },
    get pushedUntil() { return pushedUntil; },
    get emptyStreak() { return emptyStreak; },
    get exhausted() { return exhausted; },
    get seenCount() { return seen.size; },
    get windowMinutes() { return state.windowMinutes; },
    plan,
    restore,
    observe,
    retry,
  };
}

function dateSpanMinutes(since, until, now) {
  if (!since && !until) return 0;
  const lower = since ? since.getTime() : EARLIEST_MS;
  const upper = until ? until.getTime() : now.getTime();
  return Math.max(1, (upper - lower) / 60_000);
}

function pushBounds(sinceValue, untilValue, now) {
  let since = normalizePushedSince(sinceValue, now);
  let until = normalizePushedSince(untilValue, now);
  if (since && until && since.getTime() > until.getTime()) {
    const swap = since;
    since = until;
    until = swap;
  }
  return { since, until };
}

function initialWindowMinutes(min, pushedSince, pushedUntil, now) {
  const span = dateSpanMinutes(pushedSince, pushedUntil, now);
  if (span) return clamp(Math.max(60, span / 12), 1, span);
  if (min >= 50_000) return 60 * 24 * 365 * 6;
  if (min >= 20_000) return 60 * 24 * 365 * 2;
  if (min >= 10_000) return 60 * 24 * 400;
  if (min >= 1000) return 60 * 24 * 90;
  if (min >= 100) return 60 * 24 * 21;
  if (min >= 10) return 60 * 24 * 2;
  if (min >= 1) return 60 * 12;
  return 4;
}

function maxWindowMinutes(min) {
  if (min >= 20_000) return MAX_WINDOW_MINUTES;
  if (min >= 5_000) return 60 * 24 * 365 * 3;
  if (min >= 1000) return 60 * 24 * 180;
  if (min >= 100) return 60 * 24 * 60;
  if (min >= 10) return 60 * 24 * 21;
  if (min >= 1) return 60 * 24 * 4;
  return 60 * 12;
}

function buildQuery(min, state, rng, now, language, pushedSince, pushedUntil) {
  const parts = [starQualifier(min, state, rng)];
  const windowMinutes = clamp(state.windowMinutes, MIN_WINDOW_MINUTES, state.maxWindowMinutes);
  if (pushedSince || pushedUntil) {
    const lower = pushedSince || new Date(EARLIEST_MS);
    const upper = pushedUntil || new Date(now.getTime() - 60_000);
    const range = randomPushedRange(lower, upper, windowMinutes, rng);
    if (range) parts.push(`pushed:${stamp(range.start)}..${stamp(range.end)}`);
  } else {
    // Only the very top of the star range is small enough to page as one set.
    // Everything else keeps a creation window so a scroll can leave the first 1,000 hits.
    const omitCreated = min >= 20_000 && windowMinutes >= OMIT_CREATED_AFTER_MINUTES;
    if (!omitCreated) {
      const start = randomStart(rng, now, windowMinutes);
      const endMs = Math.min(now.getTime() - 60_000, start.getTime() + windowMinutes * 60_000);
      const end = new Date(endMs);
      if (end.getTime() > start.getTime()) {
        parts.push(`created:${stamp(start)}..${stamp(end)}`);
      }
    }
  }
  if (language) parts.push(languageQualifier(language));
  else if (rng() < state.extraChance) parts.push(languageQualifier(pick(rng, LANGUAGES)));
  if (rng() < state.extraChance * 0.7) parts.push(pick(rng, SIZE_BUCKETS));
  parts.push(rng() < 0.82 ? "fork:false" : "fork:true");
  if (rng() < 0.8) parts.push("archived:false");

  let sort = null;
  let order = "desc";
  const sortRoll = rng();
  if (sortRoll < 0.34) {
    sort = "stars";
    order = rng() < 0.5 ? "asc" : "desc";
  } else if (sortRoll < 0.55) {
    sort = "updated";
    order = "desc";
  }
  return { q: parts.join(" "), page: 1, perPage: 100, sort, order };
}

function starQualifier(min, state, rng) {
  if (state.preferWideStars) {
    state.preferWideStars = false;
    return `stars:>=${min}`;
  }
  if (state.preferNarrowStars) {
    state.preferNarrowStars = false;
    if (min === 0) return "stars:1..40";
    const hi = min + Math.max(2, Math.round(min * (0.2 + rng() * 0.5)));
    return `stars:${min}..${hi}`;
  }
  const roll = rng();
  if (min === 0) {
    if (roll < 0.45) return "stars:>=0";
    if (roll < 0.75) return "stars:1..80";
    if (roll < 0.9) return "stars:10..400";
    return "stars:>=50";
  }
  if (roll < 0.5) return `stars:>=${min}`;
  if (roll < 0.85) {
    const hi = min + Math.max(1, Math.round(min * (0.3 + rng())));
    return `stars:${min}..${hi}`;
  }
  return `stars:${min}..${min}`;
}

function randomPushedRange(lower, upper, windowMinutes, rng) {
  const sinceMs = lower.getTime();
  const latest = upper.getTime();
  if (latest <= sinceMs) return null;
  const span = latest - sinceMs;
  const windowMs = Math.min(span, Math.max(60_000, windowMinutes * 60_000));
  const startMs = sinceMs + Math.floor(rng() * (span - windowMs + 1));
  const endMs = Math.min(latest, startMs + windowMs);
  if (endMs <= startMs) return null;
  return { start: new Date(startMs), end: new Date(endMs) };
}

function accepts(repo, min, language, pushedSince, pushedUntil) {
  if (!repo || repo.stars < min) return false;
  if (language && repo.language !== language) return false;
  if (pushedSince || pushedUntil) {
    const when = Date.parse(repo.updatedAt);
    if (!Number.isFinite(when)) return false;
    if (pushedSince && when < pushedSince.getTime()) return false;
    if (pushedUntil && when > pushedUntil.getTime()) return false;
  }
  return true;
}

function adapt(state, total) {
  const cap = state.maxWindowMinutes;
  if (total <= 0) {
    state.windowMinutes = clamp(state.windowMinutes * 2.5, MIN_WINDOW_MINUTES, cap);
    state.preferWideStars = true;
    state.extraChance = Math.max(0, state.extraChance - 0.2);
    return;
  }
  if (total > 1000) {
    state.windowMinutes = clamp(state.windowMinutes * 0.42, MIN_WINDOW_MINUTES, cap);
    state.preferNarrowStars = true;
    state.extraChance = Math.min(0.95, state.extraChance + 0.12);
    return;
  }
  if (total < 5) {
    state.windowMinutes = clamp(state.windowMinutes * 1.7, MIN_WINDOW_MINUTES, cap);
    state.extraChance = Math.max(0, state.extraChance - 0.08);
  }
}

function randomStart(rng, now, windowMinutes) {
  const maxYear = now.getUTCFullYear();
  const year = weightedYear(rng, maxYear);
  const month = Math.floor(rng() * 12);
  const day = 1 + Math.floor(rng() * 28);
  const hour = Math.floor(rng() * 24);
  const minute = Math.floor(rng() * 60);
  let startMs = Date.UTC(year, month, day, hour, minute, 0);
  const latest = now.getTime() - windowMinutes * 60_000 - 60_000;
  if (startMs > latest) startMs = latest;
  if (startMs < EARLIEST_MS) startMs = EARLIEST_MS;
  return new Date(startMs);
}

function weightedYear(rng, maxYear) {
  const rows = YEAR_WEIGHTS.filter(([year]) => year <= maxYear);
  const usable = rows.length ? rows : [[maxYear, 1]];
  const total = usable.reduce((sum, [, weight]) => sum + weight, 0);
  let ticket = rng() * total;
  for (const [year, weight] of usable) {
    ticket -= weight;
    if (ticket <= 0) return year;
  }
  return usable[usable.length - 1][0];
}

function languageQualifier(lang) {
  return /[^A-Za-z0-9]/.test(lang) ? `language:"${lang}"` : `language:${lang}`;
}

export function normalizeRepo(repo) {
  if (!repo || typeof repo !== "object" || repo.id == null) return null;
  const owner = repo.owner && repo.owner.login ? String(repo.owner.login) : "";
  const name = repo.name ? String(repo.name) : "";
  const fullName = repo.full_name
    ? String(repo.full_name)
    : (owner && name ? `${owner}/${name}` : name);
  if (!fullName) return null;
  const stars = Number(repo.stargazers_count);
  const description = typeof repo.description === "string" ? repo.description.trim() : "";
  const topics = Array.isArray(repo.topics)
    ? repo.topics.filter((topic) => typeof topic === "string" && topic.length <= 40).slice(0, 3)
    : [];
  return {
    id: repo.id,
    fullName,
    name: name || fullName,
    owner: owner || fullName.split("/")[0],
    avatar: safeAvatar(repo.owner && repo.owner.avatar_url),
    url: safeRepoUrl(fullName, repo.html_url),
    description: description.length > 280 ? `${description.slice(0, 277).trimEnd()}…` : description,
    stars: Number.isFinite(stars) ? stars : 0,
    language: typeof repo.language === "string" ? repo.language : "",
    fork: Boolean(repo.fork),
    archived: Boolean(repo.archived),
    updatedAt: typeof repo.pushed_at === "string" ? repo.pushed_at : (typeof repo.updated_at === "string" ? repo.updated_at : ""),
    topics,
  };
}

function safeRepoUrl(fullName, htmlUrl) {
  try {
    const url = new URL(htmlUrl);
    if (url.protocol === "https:" && url.hostname === "github.com") return url.toString();
  } catch {
    /* Ignore unusable API URLs and fall back to the repository name. */
  }
  if (typeof fullName === "string" && /^[\w.-]+\/[\w.-]+$/.test(fullName)) {
    return `https://github.com/${fullName}`;
  }
  return "https://github.com";
}

function safeAvatar(value) {
  try {
    const url = new URL(value);
    const host = url.hostname;
    if (url.protocol === "https:" && (host === "avatars.githubusercontent.com" || host.endsWith(".githubusercontent.com"))) {
      return url.toString();
    }
  } catch {
    /* Avatars are decorative; a missing one falls back to an initial. */
  }
  return "";
}

function shuffle(list, rng) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function pick(rng, list) {
  return list[Math.floor(rng() * list.length)];
}

function stamp(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

function parseRetryAfter(value, now) {
  if (value == null || value === "") return null;
  if (/^\d+(\.\d+)?$/.test(String(value).trim())) return Number(value) * 1000;
  const when = Date.parse(value);
  if (Number.isFinite(when)) return Math.max(0, when - now);
  return null;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
