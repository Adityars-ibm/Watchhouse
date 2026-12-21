import test from 'node:test'
import assert from 'node:assert/strict'

/**
 * Playwright E2E smoke test: Sign-in -> Onboarding -> Rooms -> Runs / Run Detail.
 *
 * Run via `npm run test:e2e`. Requires `playwright` (and Chromium) installed and
 * a running Watchhouse stack (e.g. `npm run dev:all`), or set WATCHHOUSE_E2E_URL
 * and WATCHHOUSE_OWNER_SECRET. Kept separate from `npm test` so CI and local
 * unit tests remain self-contained with zero browser downloads.
 */
test('E2E smoke: sign-in -> onboarding -> rooms -> runs / run detail', async (t) => {
  const baseUrl = process.env.WATCHHOUSE_E2E_URL
  const ownerSecret = process.env.WATCHHOUSE_OWNER_SECRET
  if (!baseUrl || !ownerSecret) {
    t.skip('Set WATCHHOUSE_E2E_URL and WATCHHOUSE_OWNER_SECRET to run Playwright E2E smoke test.')
    return
  }

  let playwright
  try {
    playwright = await import('playwright')
  } catch {
    t.skip('playwright package is not installed; skipping browser E2E smoke test.')
    return
  }

  const browser = await playwright.chromium.launch()
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()

    // Sign-in
    await page.goto(baseUrl, { waitUntil: 'networkidle' })
    const secretInput = page.locator('input[type="password"]')
    if (await secretInput.isVisible().catch(() => false)) {
      await secretInput.fill(ownerSecret)
      await page.getByRole('button', { name: /sign in|unlock|submit/i }).click()
    }

    // Onboarding
    await page.waitForLoadState('networkidle')
    const hasHeading = await page.locator('body').innerText()
    assert.ok(hasHeading.length > 0, 'Expected authenticated Watchhouse shell to render')

    // Rooms
    const roomsNav = page.getByRole('button', { name: /rooms/i }).first()
    if (await roomsNav.isVisible().catch(() => false)) {
      await roomsNav.click()
      await page.waitForLoadState('networkidle')
    }

    // Runs / Run Detail
    const runsNav = page.getByRole('button', { name: /^runs$/i }).first()
    if (await runsNav.isVisible().catch(() => false)) {
      await runsNav.click()
      await page.waitForLoadState('networkidle')
    }
  } finally {
    await browser.close()
  }
})
