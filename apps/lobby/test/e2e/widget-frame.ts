import type { Page } from "@playwright/test";

// A click reaches a widget only once its page has been drawn. Before its first paint the click goes to the board's
// page, on the iframe element, and the widget never hears it, whatever the widget reports (data-done, or text that
// is visible); under load that gap is long enough for the test's click to land in it.
export async function painted(page: Page, id: string): Promise<void> {
  const handle = await page.locator(`iframe[data-microapp="${id}"]`).elementHandle();
  const frame = await handle?.contentFrame();
  if (!frame) throw new Error(`no frame for ${id}`);
  await frame.waitForFunction(() => performance.getEntriesByName("first-contentful-paint").length > 0, undefined, { timeout: 15_000 });
}
