import { test, expect } from "@playwright/test";
import { responses } from "./fixtures.mjs";

const tables = ["card-table-scroll", "invoice-table-scroll", "bon-table-scroll"];
const eur = (amount) => new Intl.NumberFormat("de-DE", {
  style: "currency", currency: "EUR",
}).format(amount);

async function expectNoPageOverflow(page) {
  const dimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    html: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    x: window.scrollX,
  }));
  expect(dimensions.html, JSON.stringify(dimensions)).toBeLessThanOrEqual(dimensions.viewport);
  expect(dimensions.body, JSON.stringify(dimensions)).toBeLessThanOrEqual(dimensions.viewport);
  expect(dimensions.x).toBe(0);
}

// Check actual text fragments against every clipping ancestor, not just visibility
// of the outer element (which also passes for clipped/ellipsized money values).
async function expectReadableText(locator) {
  const problems = await locator.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const rects = [...range.getClientRects()].filter(rect => rect.width > 0);
    const issues = [];
    if (!rects.length || element.scrollWidth > element.clientWidth + 1) issues.push("text overflow");
    if (getComputedStyle(element).textOverflow === "ellipsis") issues.push("ellipsis");
    for (const rect of rects) {
      if (rect.left < -1 || rect.right > document.documentElement.clientWidth + 1) {
        issues.push("outside viewport");
      }
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        const bounds = parent.getBoundingClientRect();
        if (/(hidden|clip|auto|scroll)/.test(style.overflowX)
          && (rect.left < bounds.left - 1 || rect.right > bounds.right + 1)) {
          issues.push("clipped horizontally");
        }
        if (/(hidden|clip|auto|scroll)/.test(style.overflowY)
          && (rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1)) {
          issues.push("clipped vertically");
        }
      }
    }
    return issues;
  });
  expect(problems).toEqual([]);
}

for (const width of [375, 390, 1440]) {
  test(`Home: ${width}px, classic scrollbar, readable totals and local table scrolling`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.clock.setFixedTime(new Date("2026-10-19T12:05:00Z"));
    const unexpected = [];
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    // One catch-all route: API calls can never fall through to the real server.
    await page.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.pathname.startsWith("/api/")) {
        if (request.method() === "GET" && Object.hasOwn(responses, url.pathname) && !url.search) {
          return route.fulfill({ json: responses[url.pathname] });
        }
        unexpected.push(`${request.method()} ${url.pathname}${url.search}`);
        return route.abort("blockedbyclient");
      }
      if (url.origin === "http://127.0.0.1:4179" && request.method() === "GET") {
        return route.continue();
      }
      // External fonts/telemetry are unnecessary; no third-party traffic.
      return route.abort("blockedbyclient");
    });
    await page.goto("/");
    // Native, non-overlay scrollbars with a measurable gutter, even in headless
    // Chromium. No app width/overflow rule is altered by this test-only CSS.
    await page.addStyleTag({ content: `
      html { overflow-y: scroll; }
      ::-webkit-scrollbar { width: 15px; height: 15px; }
      ::-webkit-scrollbar-thumb { background: #888; }
    ` });
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => window.innerWidth - document.documentElement.clientWidth))
      .toBeGreaterThanOrEqual(15);
    expect(await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight)).toBe(true);

    for (const [id, amount] of [
      ["revenue-gross", 12345.67], ["revenue-net", 10374.51], ["revenue-vat", 1971.16],
    ]) {
      const total = page.getByTestId(id);
      await expect(total).toHaveText(eur(amount));
      await total.scrollIntoViewIfNeeded();
      expect(await total.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(24);
      await expectReadableText(total);
    }
    await expectNoPageOverflow(page);

    for (const id of tables) {
      const scroller = page.getByTestId(id);
      await expect(scroller.locator("tbody tr").first()).toBeVisible();
      expect(await scroller.locator("tbody tr").count()).toBeGreaterThanOrEqual(2);
      await scroller.scrollIntoViewIfNeeded();
      expect(await scroller.evaluate(el => getComputedStyle(el).overflowX)).toBe("auto");
      expect(await scroller.evaluate(el => el.scrollWidth - el.clientWidth), `${id} must overflow locally`).toBeGreaterThan(20);
      const before = await scroller.locator("table").evaluate(el => el.getBoundingClientRect().left);
      await scroller.hover();
      await page.mouse.wheel(500, 0);
      await expect.poll(() => scroller.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
      expect(await scroller.locator("table").evaluate(el => el.getBoundingClientRect().left)).toBeLessThan(before);
      for (const sibling of tables.filter(other => other !== id)) {
        expect(await page.getByTestId(sibling).evaluate(el => el.scrollLeft)).toBe(0);
      }
      await expectNoPageOverflow(page);

      // Scroll right to expose the total, then left to expose its label.
      await scroller.evaluate(el => { el.scrollLeft = el.scrollWidth; });
      const total = scroller.locator("tfoot tr").last().locator("td").last();
      await expect(total).toHaveText(eur(id === "card-table-scroll" ? 10 : 12345.67));
      await expectReadableText(total);
      await scroller.evaluate(el => { el.scrollLeft = 0; });
      const label = scroller.locator("tfoot tr").last().locator("td").first();
      await expect(label).toContainText(/Gesamt/);
      await expectReadableText(label);
      await expectNoPageOverflow(page);
    }
    expect(unexpected, "Unknown API calls or writes were blocked").toEqual([]);
    expect(errors, "Browser runtime errors").toEqual([]);
  });
}
