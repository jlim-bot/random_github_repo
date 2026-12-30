import { createRequire } from "node:module";
import { packCards, packCardsExhaustive } from "../feed.js";

// Headless comparison of two already-running previews.
// playwright-core is resolved from /tmp/pw; Chrome is /usr/bin/google-chrome.
const require = createRequire("/tmp/pw/package.json");
const { chromium } = require("playwright-core");

const runs = Number(process.argv[2] || 7);
const targets = [
  { name: "main", url: process.env.MAIN_URL || "http://127.0.0.1:8771/" },
  { name: "branch", url: process.env.BRANCH_URL || "http://127.0.0.1:8772/" },
];
const widths = [
  { name: "desktop", width: 1280, height: 900 },
  { name: "medium", width: 760, height: 900 },
  { name: "mobile", width: 390, height: 844 },
];

function median(values) {
  const sorted = values.filter((value) => Number.isFinite(value)).slice().sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Math.round(value * 100) / 100;
}

const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

const summary = [];
for (const target of targets) {
  const metrics = { dcl: [], load: [], fcp: [], longTaskCount: [], longTaskMax: [], layoutLoad: [], layoutResize: [] };
  for (let i = 0; i < runs; i += 1) {
    const page = await browser.newPage({ viewport: widths[0] });
    await page.addInitScript(() => {
      window.__layoutMs = [];
      window.__longTasks = [];
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) window.__longTasks.push(entry.duration);
      }).observe({ entryTypes: ["longtask"] });
    });
    await page.goto(target.url, { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(50);
    const reading = await page.evaluate(() => {
      const nav = performance.getEntriesByType("navigation")[0];
      const paint = performance.getEntriesByType("paint").find((entry) => entry.name === "first-contentful-paint");
      return {
        dcl: nav.domContentLoadedEventEnd,
        load: nav.loadEventEnd,
        fcp: paint ? paint.startTime : null,
        longTasks: window.__longTasks || [],
        layout: window.__layoutMs || [],
      };
    });
    metrics.dcl.push(reading.dcl);
    metrics.load.push(reading.load);
    metrics.fcp.push(reading.fcp);
    metrics.longTaskCount.push(reading.longTasks.length);
    metrics.longTaskMax.push(reading.longTasks.reduce((max, value) => Math.max(max, value), 0));
    metrics.layoutLoad.push(reading.layout[0] ?? null);
    await page.setViewportSize({ width: 760, height: 900 });
    await page.waitForTimeout(50);
    const afterResize = await page.evaluate(() => window.__layoutMs || []);
    metrics.layoutResize.push(afterResize.length > reading.layout.length ? afterResize[afterResize.length - 1] : null);
    await page.close();
  }
  summary.push({
    name: target.name,
    url: target.url,
    runs,
    dclMs: median(metrics.dcl),
    loadMs: median(metrics.load),
    fcpMs: median(metrics.fcp),
    longTaskCount: median(metrics.longTaskCount),
    longTaskMaxMs: median(metrics.longTaskMax),
    layoutLoadMs: median(metrics.layoutLoad),
    layoutResizeMs: median(metrics.layoutResize),
  });
}

const savings = [];
const page = await browser.newPage();
for (const size of widths) {
  await page.setViewportSize({ width: size.width, height: size.height });
  await page.goto(targets[1].url, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(100);
  const measured = await page.evaluate(() => {
    const grid = document.querySelector(".filter-grid");
    return {
      width: grid.clientWidth,
      height: Math.round(grid.getBoundingClientRect().height),
      sizes: [...grid.querySelectorAll(":scope > .filter-card")].map((card) => ({
        w: Math.round(parseFloat(card.style.width)),
        h: Math.round(parseFloat(card.style.height)),
      })),
    };
  });
  const greedy = packCards(measured.sizes, measured.width, 12);
  const exhaustive = packCardsExhaustive(measured.sizes, measured.width, 12);
  savings.push({
    name: size.name,
    viewport: size.width,
    container: measured.width,
    greedyHeight: greedy.height,
    exhaustiveHeight: exhaustive.height,
    shownHeight: measured.height,
    savedPx: greedy.height - exhaustive.height,
  });
}
await browser.close();
console.log(JSON.stringify({ summary, savings }, null, 2));
