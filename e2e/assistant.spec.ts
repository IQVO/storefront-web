import { expect, test, type Page } from "@playwright/test";

// The assistant drawer against the stub BFF's deterministic POST /assistant/turns (pinned contract).
// Synthetic data only. A proposal changes the cart only when the shopper clicks it.
/** Opens the drawer once the header has hydrated (a click on the server-rendered button before that does nothing). */
async function openAssistant(page: Page) {
  const drawer = page.getByRole("dialog", { name: "Shopping assistant" });
  await expect(async () => {
    if (!(await drawer.isVisible())) await page.getByRole("button", { name: "Ask the assistant" }).click();
    await expect(drawer).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  return drawer;
}

test("ask the assistant -> see the product -> add its proposal -> the cart badge counts it", async ({ page }) => {
  const turns: unknown[] = [];
  const csp: string[] = [];
  page.on("console", (m) => {
    if (/Content Security Policy/i.test(m.text())) csp.push(m.text());
  });
  page.on("request", (r) => {
    if (r.url().endsWith("/api/storefront/assistant/turns")) turns.push(r.postDataJSON());
  });

  await page.goto("/");
  await expect(page.getByRole("link", { name: "Cart", exact: true })).toBeVisible();
  const drawer = await openAssistant(page);
  await expect(drawer.getByLabel("Message the assistant")).toBeFocused();

  await drawer.getByLabel("Message the assistant").fill("Find a desk lamp under $50");
  await drawer.getByLabel("Message the assistant").press("Enter");
  await expect(drawer.getByRole("link", { name: "Desk Lamp, Warm White" })).toBeVisible({ timeout: 20_000 });
  await expect(drawer.getByText("Add 1 × Desk Lamp, Warm White to cart")).toBeVisible();
  await expect(drawer.getByText("Basic search mode")).toBeVisible();
  expect(turns).toEqual([{ messages: [{ role: "shopper", text: "Find a desk lamp under $50" }] }]);
  await page.screenshot({ path: process.env["ASSISTANT_SCREENSHOT"] ?? "test-results/assistant-drawer.png" });

  await drawer.getByRole("button", { name: "Add to cart" }).click();
  await expect(drawer.getByText(/Added\./)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("link", { name: /^Cart, 1 items$/ })).toBeAttached();

  // The second turn carries the whole transcript; the cart question hands off to /cart.
  await drawer.getByLabel("Message the assistant").fill("What's in my cart?");
  await drawer.getByRole("button", { name: "Send" }).click();
  await expect(drawer.getByText(/Your cart has 1 item/)).toBeVisible({ timeout: 20_000 });
  expect((turns[1] as { messages: unknown[] }).messages).toHaveLength(3);
  await drawer.getByRole("link", { name: "View cart" }).last().click();
  await expect(page.getByRole("heading", { name: "Shopping Cart" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // The transcript lives in this tab's sessionStorage only.
  const stored = await page.evaluate(() => [sessionStorage.getItem("sf.assistant"), localStorage.getItem("sf.assistant")]);
  expect(stored[0]).toContain("What's in my cart?");
  expect(stored[1]).toBeNull();
  // The drawer adds no inline style, script or origin: the strict CSP (ADR 0003) is never violated.
  expect(csp).toEqual([]);
});

test("Escape closes the assistant and returns focus to its button", async ({ page }) => {
  await page.goto("/");
  const button = page.getByRole("button", { name: "Ask the assistant" });
  await openAssistant(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(button).toBeFocused();
});
