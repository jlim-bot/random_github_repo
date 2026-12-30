import {
  backoffMs,
  FILTER_LANGUAGES,
  createFeed,
  createPacer,
  formatCount,
  isRateLimit,
  nextFeedStep,
  normalizeLanguage,
  normalizeMinStars,
  packCardsExhaustive,
  searchUrl,
  sliderToStars,
  starsToSlider,
} from "./feed.js";

const PRESETS = [0, 10, 100, 1000, 10_000, 50_000];
const LANGUAGE_COLORS = {
  JavaScript: "#f1e05a",
  TypeScript: "#3178c6",
  Python: "#3572a5",
  Go: "#00add8",
  Rust: "#dea584",
  Ruby: "#701516",
  Java: "#b07219",
  "C++": "#f34b7d",
  C: "#8aa0b4",
  "C#": "#178600",
  PHP: "#4f5d95",
  Swift: "#f05138",
  Kotlin: "#a97bff",
  Dart: "#00b4ab",
  HTML: "#e34c26",
  CSS: "#8260b0",
  Shell: "#89e051",
  Vue: "#41b883",
  "Jupyter Notebook": "#da5b0b",
};

const grid = document.querySelector("#grid");
const countEl = document.querySelector("#count");
const statusText = document.querySelector("#status-text");
const spinner = document.querySelector("#spinner");
const statusLive = document.querySelector("#status-live");
const statusAction = document.querySelector("#status-action");
const slider = document.querySelector("#star-slider");
const starValue = document.querySelector("#star-value");
const numberInput = document.querySelector("#star-number");
const newWalk = document.querySelector("#new-walk");
const languageSelect = document.querySelector("#language");
const dateFrom = document.querySelector("#date-from");
const dateTo = document.querySelector("#date-to");
const dateFromButton = document.querySelector("#date-from-button");
const dateToButton = document.querySelector("#date-to-button");
const calendar = document.querySelector("#calendar");
const calendarTitle = document.querySelector("#calendar-title");
const calendarDays = document.querySelector("#calendar-days");
const presetButtons = [...document.querySelectorAll("[data-stars]")];

const pacer = createPacer();
const sessions = new Map();
let active = null;
let commitTimer = 0;
let statusKind = "";
let filterLayoutFrame = 0;
let filterLayoutKey = "";
let calendarAnchor = null;
let calendarInput = null;
let calendarMonth = new Date();

for (const language of FILTER_LANGUAGES) {
  const option = document.createElement("option");
  option.value = language;
  option.textContent = language;
  languageSelect.append(option);
}
applyInitialQuery();
syncDateButtons();
activate(readFilters());

slider.addEventListener("input", () => {
  const stars = sliderToStars(slider.value);
  syncControls(stars, "slider");
  scheduleCommit();
});

numberInput.addEventListener("input", () => {
  if (numberInput.value.trim() === "") return;
  const stars = normalizeMinStars(numberInput.value);
  syncControls(stars, "number");
  scheduleCommit();
});

numberInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    commitFilters();
  }
});

for (const button of presetButtons) {
  button.addEventListener("click", () => {
    numberInput.value = button.dataset.stars;
    syncControls(normalizeMinStars(button.dataset.stars), "number");
    commitFilters();
  });
}

languageSelect.addEventListener("change", () => commitFilters());
dateFromButton.addEventListener("click", () => openCalendar(dateFrom, dateFromButton));
dateToButton.addEventListener("click", () => openCalendar(dateTo, dateToButton));
calendar.addEventListener("click", onCalendarClick);
document.addEventListener("click", (event) => {
  if (calendar.hidden) return;
  if (calendar.contains(event.target) || event.target.closest(".date-button")) return;
  closeCalendar();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeCalendar();
});
window.addEventListener("resize", () => {
  scheduleFilterLayout();
  if (!calendar.hidden && calendarAnchor) placeCalendar(calendarAnchor);
});

newWalk.addEventListener("click", () => {
  if (!active) return;
  sessions.delete(sessionKey(readFilters()));
  active = null;
  activate(readFilters());
});

document.querySelector("#filter").addEventListener("submit", (event) => {
  event.preventDefault();
  commitFilters();
});

// IntersectionObserver does not fire again when the sentinel is already
// inside its root margin, which is exactly the state after the first screen
// of cards. Scroll, resize, and layout changes all ask the pump to look again.
let pumpQueued = false;
function schedulePump() {
  if (pumpQueued) return;
  pumpQueued = true;
  requestAnimationFrame(() => {
    pumpQueued = false;
    pump();
  });
}
window.addEventListener("scroll", schedulePump, { passive: true });
window.addEventListener("resize", schedulePump);
if ("ResizeObserver" in window) {
  new ResizeObserver(() => schedulePump()).observe(document.documentElement);
}

function applyInitialQuery() {
  const params = new URLSearchParams(location.search);
  const stars = params.has("min") ? normalizeMinStars(params.get("min")) : 0;
  syncControls(stars, "init");
  languageSelect.value = normalizeLanguage(params.get("lang") || "");
  const updated = params.get("updated") || "";
  if (updated === "7" || updated === "30" || updated === "365") {
    dateFrom.value = inputDate(new Date(Date.now() - Number(updated) * 86_400_000));
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(updated)) {
    dateFrom.value = updated;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(params.get("from") || "")) dateFrom.value = params.get("from");
  if (/^\d{4}-\d{2}-\d{2}$/.test(params.get("to") || "")) dateTo.value = params.get("to");
}

function syncDateButtons() {
  dateFromButton.textContent = dateFrom.value ? displayDate(dateFrom.value) : "Any";
  dateToButton.textContent = dateTo.value ? displayDate(dateTo.value) : "Any";
  scheduleFilterLayout();
}

function scheduleFilterLayout() {
  cancelAnimationFrame(filterLayoutFrame);
  filterLayoutFrame = requestAnimationFrame(layoutFilterCards);
}

function layoutFilterCards() {
  const grid = document.querySelector(".filter-grid");
  if (!grid) return;
  const cards = [...grid.children].filter((element) => element.classList.contains("filter-card"));
  const containerWidth = grid.clientWidth;
  if (!containerWidth || cards.length === 0) return;
  const measured = cards.map((card) => {
    card.style.width = "max-content";
    card.style.height = "auto";
    const w = Math.min(Math.ceil(card.getBoundingClientRect().width) + 1, containerWidth);
    card.style.width = `${w}px`;
    return { w, h: Math.ceil(card.getBoundingClientRect().height) };
  });
  const key = `${containerWidth}|${measured.map((size) => `${size.w}x${size.h}`).join(",")}`;
  measured.forEach((size, index) => {
    cards[index].style.width = `${size.w}px`;
    cards[index].style.height = `${size.h}px`;
  });
  if (key === filterLayoutKey) return;
  filterLayoutKey = key;
  const started = performance.now();
  // Source order stays Walk, Stars, Language, Last push, so Tab follows that sequence.
  const packed = packCardsExhaustive(measured, containerWidth, 12, { reorder: false });
  if (window.__layoutMs) window.__layoutMs.push(performance.now() - started);
  packed.placed.forEach((item, index) => {
    cards[index].style.left = `${item.x}px`;
    cards[index].style.top = `${item.y}px`;
  });
  grid.style.height = `${packed.height}px`;
  if (!calendar.hidden && calendarAnchor) placeCalendar(calendarAnchor);
}

function displayDate(value) {
  return formatAbsolute(parseDateInput(value, "start"));
}

function openCalendar(input, button) {
  if (calendarAnchor === button && !calendar.hidden) {
    closeCalendar();
    return;
  }
  calendarInput = input;
  calendarAnchor = button;
  dateFromButton.setAttribute("aria-expanded", String(button === dateFromButton));
  dateToButton.setAttribute("aria-expanded", String(button === dateToButton));
  const selected = parseDateInput(input.value, "start") || new Date();
  calendarMonth = new Date(selected.getFullYear(), selected.getMonth(), 1);
  renderCalendar();
  calendar.hidden = false;
  placeCalendar(button);
}

function closeCalendar() {
  calendar.hidden = true;
  dateFromButton.setAttribute("aria-expanded", "false");
  dateToButton.setAttribute("aria-expanded", "false");
  calendarAnchor = null;
  calendarInput = null;
}

function placeCalendar(anchor) {
  const rect = anchor.getBoundingClientRect();
  const width = calendar.offsetWidth;
  const height = calendar.offsetHeight;
  let left = rect.left;
  let top = rect.bottom + 8;
  if (left + width > window.innerWidth - 8) left = window.innerWidth - width - 8;
  if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 8);
  calendar.style.left = `${Math.max(8, left)}px`;
  calendar.style.top = `${top}px`;
}

function renderCalendar() {
  const year = calendarMonth.getFullYear();
  const month = calendarMonth.getMonth();
  calendarTitle.textContent = calendarMonth.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const firstWeekday = new Date(year, month, 1).getDay();
  const start = new Date(year, month, 1 - firstWeekday);
  const selected = calendarInput ? calendarInput.value : "";
  const today = inputDate(new Date());
  calendarDays.replaceChildren();
  for (let i = 0; i < 42; i += 1) {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const value = inputDate(day);
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = String(day.getDate());
    button.dataset.date = value;
    button.setAttribute("aria-pressed", String(value === selected));
    button.setAttribute("aria-label", formatAbsolute(day));
    if (day.getMonth() !== month) button.classList.add("outside");
    if (value === today) button.classList.add("today");
    calendarDays.append(button);
  }
}

function onCalendarClick(event) {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.cal === "prev" || button.dataset.cal === "next") {
    const delta = button.dataset.cal === "prev" ? -1 : 1;
    calendarMonth = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + delta, 1);
    renderCalendar();
    return;
  }
  if (button.dataset.cal === "clear") {
    if (calendarInput) calendarInput.value = "";
    closeCalendar();
    commitFilters();
    return;
  }
  if (!button.dataset.date || !calendarInput) return;
  calendarInput.value = button.dataset.date;
  closeCalendar();
  commitFilters();
}

function inputDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseDateInput(value, edge) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  if (edge === "end") return new Date(year, month - 1, day, 23, 59, 59, 999);
  return new Date(year, month - 1, day, 0, 0, 0, 0);
}

function readFilters() {
  let from = dateFrom.value;
  let to = dateTo.value;
  if (from && to && from > to) {
    dateFrom.value = to;
    dateTo.value = from;
    from = dateFrom.value;
    to = dateTo.value;
  }
  syncDateButtons();
  return {
    minStars: normalizeMinStars(numberInput.value),
    language: normalizeLanguage(languageSelect.value),
    from,
    to,
  };
}

function sessionKey(filters) {
  return `${filters.minStars}|${filters.language}|${filters.from}|${filters.to}`;
}

function scheduleCommit() {
  clearTimeout(commitTimer);
  commitTimer = setTimeout(commitFilters, 300);
}

function commitFilters() {
  clearTimeout(commitTimer);
  activate(readFilters());
}

function activate(filters) {
  const minStars = filters.minStars;
  syncControls(minStars, "commit");
  writeUrl(filters);
  document.title = minStars === 0
    ? "Repo Walk — random public GitHub repositories"
    : `Repo Walk — ${formatCount(minStars)}+ stars`;
  const session = sessionFor(filters);
  const changed = session !== active;
  active = session;
  if (changed) {
    session.paused = false;
    session.rendered = 0;
    grid.replaceChildren();
    if (session.items.length) renderChunk(session, 24);
    else showSkeletons();
    updateCount(session);
    window.scrollTo(0, 0);
  }
  pump();
}

function sessionFor(filters) {
  const key = sessionKey(filters);
  let session = sessions.get(key);
  if (!session) {
    session = {
      feed: createFeed(filters.minStars, {
        language: filters.language,
        pushedSince: parseDateInput(filters.from, "start"),
        pushedUntil: parseDateInput(filters.to, "end"),
      }),
      items: [],
      rendered: 0,
      busy: false,
      paused: false,
      networkErrors: 0,
    };
    sessions.set(key, session);
  }
  return session;
}

function syncControls(stars, source) {
  starValue.textContent = stars === 0 ? "Any" : formatCount(stars);
  slider.setAttribute("aria-valuetext", stars === 0 ? "Any number of stars" : `${formatCount(stars)} stars`);
  if (source !== "slider") slider.value = String(starsToSlider(stars));
  slider.style.setProperty("--fill", `${slider.value}%`);
  if (source !== "number") numberInput.value = String(stars);
  for (const button of presetButtons) {
    button.setAttribute("aria-pressed", String(Number(button.dataset.stars) === stars));
  }
}

function writeUrl(filters) {
  const params = new URLSearchParams(location.search);
  params.set("min", String(filters.minStars));
  if (filters.language) params.set("lang", filters.language);
  else params.delete("lang");
  params.delete("updated");
  if (filters.from) params.set("from", filters.from);
  else params.delete("from");
  if (filters.to) params.set("to", filters.to);
  else params.delete("to");
  const next = `${location.pathname}?${params.toString()}`;
  try {
    history.replaceState(null, "", next);
  } catch {
    /* file:// and some embedded previews disallow history updates. */
  }
}

async function pump() {
  const session = active;
  if (!session || session.busy) return;
  session.busy = true;
  try {
    await run(session);
  } finally {
    session.busy = false;
    if (active === session && needsMore(session)) pump();
  }
}

async function run(session) {
  while (active === session) {
    const step = nextFeedStep({
      rendered: session.rendered,
      queued: session.items.length - session.rendered,
      nearEnd: isNearEnd(),
      exhausted: session.feed.exhausted,
      paused: session.paused,
    });
    if (step === "render") {
      renderChunk(session, 18);
      await nextFrame();
      const queuedNow = session.items.length - session.rendered;
      const stillFilling = session.rendered < 12 || isNearEnd();
      if (queuedNow >= 24 || !stillFilling || session.feed.exhausted || session.paused) continue;
    }
    if (step === "done") {
      setStatus("done", session.items.length
        ? "That's every matching repository this walk can still reach. Lower the star minimum to keep going."
        : "No public repositories turned up for that star minimum.");
      return;
    }
    if (step === "stop") {
      if (session.rendered > 0) setStatus("idle", "");
      return;
    }
    const narrow = session.feed.language || session.feed.pushedSince || session.feed.pushedUntil;
    if (session.items.length === 0 && session.feed.emptyStreak >= (narrow ? 10 : 6)) {
      session.paused = true;
      setStatus("empty", narrow
        ? "Nothing matched these filters in the slices tried so far."
        : "Those random slices didn't match yet. GitHub may just be sparse at this minimum.", {
        label: "Keep looking",
        onClick: () => {
          session.feed.retry();
          session.paused = false;
          session.networkErrors = 0;
          setStatus("searching", "Searching GitHub…");
          pump();
        },
      });
      return;
    }
    if (!pacer.tryConsume()) {
      const seconds = Math.max(1, Math.ceil(pacer.msUntilReady() / 1000));
      const waiting = session.items.length
        ? `More repositories are on the way. Next search in ${seconds}s.`
        : `GitHub's search limit is close. Trying again in ${seconds}s.`;
      setStatus("waiting", waiting);
      await sleep(Math.min(1000, Math.max(250, pacer.msUntilReady())));
      continue;
    }
    setStatus("searching", session.items.length ? "Looking further along the walk…" : "Searching GitHub…");
    try {
      const fresh = await requestRepos(session);
      if (active !== session) return;
      session.networkErrors = 0;
      session.items.push(...fresh);
    } catch (error) {
      if (active !== session) return;
      if (error && error.rateLimit) {
        setStatus("waiting", "GitHub asked this browser to slow down. The walk continues on its own.");
        continue;
      }
      session.networkErrors += 1;
      if (session.networkErrors >= 4) {
        session.paused = true;
        setStatus("error", "Couldn't reach GitHub after several tries.", {
          label: "Try again",
          onClick: () => {
            session.paused = false;
            session.networkErrors = 0;
            pump();
          },
        });
        return;
      }
      setStatus("error", error && error.name === "TimeoutError"
        ? "GitHub took too long to answer. Trying again…"
        : "Couldn't reach GitHub. Trying again…");
      await sleep(1500 * session.networkErrors);
    }
  }
}

function needsMore(session) {
  const step = nextFeedStep({
    rendered: session.rendered,
    queued: session.items.length - session.rendered,
    nearEnd: isNearEnd(),
    exhausted: session.feed.exhausted,
    paused: session.paused,
  });
  return step === "render" || step === "fetch";
}

function isNearEnd() {
  const sentinel = document.querySelector("#sentinel");
  if (!sentinel) return true;
  return sentinel.getBoundingClientRect().top < window.innerHeight + 1000;
}

async function requestRepos(session) {
  const query = session.feed.plan();
  let response;
  try {
    response = await fetch(searchUrl(query), {
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    session.feed.restore(query);
    throw error;
  }
  const remaining = headerNumber(response, "x-ratelimit-remaining");
  const reset = headerNumber(response, "x-ratelimit-reset");
  const retryAfter = response.headers.get("retry-after");
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  const message = body && typeof body.message === "string" ? body.message : "";
  if (isRateLimit({ status: response.status, message, remaining })) {
    session.feed.restore(query);
    const waitMs = backoffMs({
      status: response.status,
      message,
      remaining,
      resetEpochSec: reset,
      retryAfter,
      now: Date.now(),
    });
    pacer.blockUntil(Date.now() + waitMs);
    const error = new Error(message || "GitHub rate limit");
    error.rateLimit = true;
    error.waitMs = waitMs;
    throw error;
  }
  if (!response.ok) {
    session.feed.observe(query, { total_count: 0, items: [] });
    if (response.status === 422 || response.status >= 500) return [];
    throw new Error(message || `GitHub search failed (${response.status})`);
  }
  if (remaining === 0 && reset) pacer.blockUntil(reset * 1000 + 1000);
  return session.feed.observe(query, body || {});
}

function renderChunk(session, count) {
  if (session !== active) return;
  const end = Math.min(session.items.length, session.rendered + count);
  if (end <= session.rendered) return;
  if (session.rendered === 0) grid.replaceChildren();
  const fragment = document.createDocumentFragment();
  for (let i = session.rendered; i < end; i += 1) fragment.append(renderCard(session.items[i]));
  grid.append(fragment);
  session.rendered = end;
  updateCount(session);
}

function showSkeletons() {
  grid.replaceChildren();
  for (let i = 0; i < 6; i += 1) {
    const skeleton = document.createElement("div");
    skeleton.className = "skeleton";
    skeleton.setAttribute("aria-hidden", "true");
    grid.append(skeleton);
  }
}

function updateCount(session) {
  const shown = session.rendered;
  const filter = filterSummary(session.feed);
  countEl.textContent = shown === 0
    ? `Looking for repositories with ${filter}.`
    : `${formatCount(shown)} ${shown === 1 ? "repository" : "repositories"} · ${filter}`;
}

function filterSummary(feed) {
  const min = feed.minStars;
  const parts = [min === 0 ? "any star count" : `at least ${formatCount(min)} ${min === 1 ? "star" : "stars"}`];
  if (feed.language) parts.push(feed.language);
  if (feed.pushedSince || feed.pushedUntil) {
    const from = feed.pushedSince ? formatAbsolute(feed.pushedSince) : "any time";
    const to = feed.pushedUntil ? formatAbsolute(feed.pushedUntil) : "now";
    parts.push(`updated ${from} – ${to}`);
  }
  return parts.join(" · ");
}

function renderCard(repo) {
  const link = document.createElement("a");
  link.className = "card";
  link.href = repo.url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";

  const top = document.createElement("div");
  top.className = "card-top";
  top.append(avatarElement(repo), nameBlock(repo));

  const description = document.createElement("p");
  description.className = repo.description ? "desc" : "desc muted";
  description.textContent = repo.description || "No description provided.";

  const meta = document.createElement("div");
  meta.className = "meta";
  meta.append(starElement(repo.stars));
  if (repo.language) meta.append(languageElement(repo.language));
  const updated = formatUpdated(repo.updatedAt);
  if (updated) meta.append(metaText(updated, `Last push ${formatAbsolute(repo.updatedAt)}`));
  if (repo.fork) meta.append(badge("Fork"));
  if (repo.archived) meta.append(badge("Archived"));

  link.append(top, description, meta);
  if (repo.topics.length) {
    const topics = document.createElement("ul");
    topics.className = "topics";
    for (const topic of repo.topics) {
      const item = document.createElement("li");
      item.textContent = topic;
      topics.append(item);
    }
    link.append(topics);
  }
  return link;
}

function avatarElement(repo) {
  if (!repo.avatar) return avatarFallback(repo.owner);
  const image = document.createElement("img");
  image.className = "avatar";
  image.src = repo.avatar;
  image.alt = "";
  image.width = 36;
  image.height = 36;
  image.referrerPolicy = "no-referrer";
  image.addEventListener("error", () => {
    image.replaceWith(avatarFallback(repo.owner));
  });
  return image;
}

function avatarFallback(owner) {
  const fallback = document.createElement("span");
  fallback.className = "avatar-fallback";
  fallback.setAttribute("aria-hidden", "true");
  fallback.textContent = (owner || "?").slice(0, 1).toUpperCase();
  return fallback;
}

function nameBlock(repo) {
  const block = document.createElement("div");
  block.className = "name-block";
  const owner = document.createElement("p");
  owner.className = "owner";
  owner.textContent = repo.owner;
  const name = document.createElement("h2");
  name.className = "repo-name";
  name.textContent = repo.name;
  block.append(owner, name);
  return block;
}

function starElement(count) {
  const span = document.createElement("span");
  span.className = "stars";
  span.title = `${formatCount(count)} stars`;
  span.append(starIcon(), document.createTextNode(` ${formatCount(count)}`));
  const label = document.createElement("span");
  label.className = "sr";
  label.textContent = " stars";
  span.append(label);
  return span;
}

function languageElement(language) {
  const span = document.createElement("span");
  span.className = "language";
  const dot = document.createElement("span");
  dot.className = "dot";
  dot.style.background = LANGUAGE_COLORS[language] || "#cbbbaa";
  span.append(dot, document.createTextNode(language));
  return span;
}

function metaText(text, title) {
  const span = document.createElement("span");
  span.textContent = text;
  if (title) span.title = title;
  return span;
}

function badge(text) {
  const span = document.createElement("span");
  span.className = "badge";
  span.textContent = text;
  return span;
}

function starIcon() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("star-icon");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M10 1.8 12.4 7.1l5.8.5-4.4 3.7 1.4 5.6L10 14.2 4.8 16.9 6.2 11.3 1.8 7.6l5.8-.5L10 1.8Z");
  path.setAttribute("fill", "currentColor");
  svg.append(path);
  return svg;
}

function formatAbsolute(value) {
  const then = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(then.getTime())) return "";
  return then.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function formatUpdated(iso) {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "";
  const days = Math.round((Date.now() - then) / 86_400_000);
  if (days <= 0) return "Updated today";
  if (days === 1) return "Updated yesterday";
  if (days < 30) return `Updated ${days} days ago`;
  if (days < 365) {
    const months = Math.max(1, Math.round(days / 30));
    return `Updated ${months} ${months === 1 ? "month" : "months"} ago`;
  }
  const years = Math.max(1, Math.round(days / 365));
  return `Updated ${years} ${years === 1 ? "year" : "years"} ago`;
}

function setStatus(kind, text, action) {
  statusText.textContent = text;
  if (text && kind !== statusKind) {
    statusKind = kind;
    statusLive.textContent = text;
  } else {
    statusKind = kind;
  }
  statusAction.replaceChildren();
  const loading = kind === "searching" || kind === "waiting" || (kind === "error" && !action);
  spinner.hidden = !loading;
  if (action) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "retry";
    button.textContent = action.label;
    button.addEventListener("click", action.onClick);
    statusAction.append(button);
  }
}

function showSkeletonsStatus() {
  setStatus("searching", "Searching GitHub…");
}

function headerNumber(response, name) {
  const value = Number(response.headers.get(name));
  return Number.isFinite(value) ? value : null;
}

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

showSkeletonsStatus();
scheduleFilterLayout();
document.fonts?.ready.then(() => {
  filterLayoutKey = "";
  scheduleFilterLayout();
});
