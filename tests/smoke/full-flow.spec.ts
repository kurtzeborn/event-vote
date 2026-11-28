/**
 * Smoke test – Full voting flow
 *
 * Exercises the entire happy-path:
 *   1. Votekeeper signs in (mock auth)
 *   2. Seeds votekeeper if first time
 *   3. Creates an event
 *   4. Adds 3 voting options
 *   5. Opens voting
 *   6. Voter joins on a mobile viewport, enters name, allocates votes
 *   7. Votekeeper closes voting
 *   8. Votekeeper reveals results one-by-one
 *   9. Votekeeper completes the event
 *  10. Public results page loads
 *
 * Prerequisites: the local dev environment must be running
 *   (Azurite + Azure Functions + Vite dev server).
 */
import { test, expect, type Page } from '@playwright/test';

// ── helpers ──────────────────────────────────────────────────────────────

/** Sign in via the mock auth page and land on the dashboard. */
async function votekeeperSignIn(page: Page) {
  await page.goto('/.auth/login/aad?post_login_redirect_uri=/dashboard');
  await page.getByRole('button', { name: /sign in/i }).click();
  // Dashboard loads, fires /api/me, then shows content or redirects.
  // Wait for either "Create Event" link or "Become First Votekeeper" button.
  await expect(
    page.getByRole('link', { name: /new event/i }).first()
      .or(page.getByRole('button', { name: /become first votekeeper/i }))
  ).toBeVisible({ timeout: 20_000 });
}

/** If the "Become First Votekeeper" button is visible, click it and wait. */
async function seedIfNeeded(page: Page) {
  const seedBtn = page.getByRole('button', { name: /become first votekeeper/i });
  if (await seedBtn.isVisible()) {
    await seedBtn.click();
    // After seeding the page refreshes and shows the dashboard
    await expect(page.getByRole('link', { name: /new event/i }).first()).toBeVisible({ timeout: 15_000 });
  }
}

// ── test ─────────────────────────────────────────────────────────────────

test('create event → vote → reveal → complete', async ({ browser }) => {
  // ── 1. Votekeeper: sign in ──────────────────────────────────────────
  const vkContext = await browser.newContext();
  const vk = await vkContext.newPage();

  await votekeeperSignIn(vk);
  await seedIfNeeded(vk);

  // ── 2. Create event ─────────────────────────────────────────────────
  await vk.getByRole('link', { name: /new event/i }).first().click();
  await vk.waitForURL('**/create');

  await vk.getByLabel(/event name/i).fill('Smoke Test Event');
  await vk.getByRole('button', { name: /create event/i }).click();

  // Land on the manage page – URL contains /manage/<4-letter ID>
  await vk.waitForURL(/\/manage\/[A-Z]{4}$/);
  const eventId = vk.url().match(/\/manage\/([A-Z]{4})$/)?.[1];
  expect(eventId).toBeTruthy();

  // Verify live QR code is displayed continuously on the manage page
  await expect(vk.getByTestId('live-qr-code')).toBeVisible();
  await expect(vk.getByText('Scan to Join')).toBeVisible();

  // ── 3. Add 3 voting options ─────────────────────────────────────────
  const options = ['Option Alpha', 'Option Beta', 'Option Gamma'];
  for (const title of options) {
    await vk.getByPlaceholder('Option title').fill(title);
    await vk.getByRole('button', { name: 'Add' }).click();
    // Wait for the option to appear in the list
    await expect(vk.getByText(title)).toBeVisible();
  }

  // Verify all 3 options are listed
  await expect(vk.getByText('Voting Options (3)')).toBeVisible();

  // ── 4. Open voting ──────────────────────────────────────────────────
  await vk.getByRole('button', { name: /open voting/i }).click();

  // Status should change
  await expect(vk.getByText(/open/i).first()).toBeVisible();

  // ── 5. Voter: join, enter name, cast votes ──────────────────────────
  const voterContext = await browser.newContext({
    viewport: { width: 375, height: 812 }, // iPhone-like viewport
  });
  const voter = await voterContext.newPage();

  await voter.goto(`/join/${eventId}`);
  await expect(voter.getByText('Smoke Test Event')).toBeVisible();

  // Enter voter name and confirm
  await voter.getByPlaceholder(/enter your name/i).fill('Test Voter');
  await voter.getByRole('button', { name: /join/i }).click();

  // Voting option buttons should appear
  await expect(voter.getByText('Option Alpha')).toBeVisible();

  // Allocate votes: 2 on Alpha, 1 on Gamma (3 total, the default)
  // Use heading-based locator to find each option's + button
  const optionPlus = (name: string) =>
    voter.getByRole('heading', { name }).locator('..').locator('..').getByRole('button', { name: '+' });

  await optionPlus('Option Alpha').click();
  await optionPlus('Option Alpha').click();
  await optionPlus('Option Gamma').click();

  // Verify all votes allocated
  await expect(voter.getByText('All votes allocated!')).toBeVisible();

  // Wait for auto-save (debounce 1.5s + network)
  await expect(voter.getByText('Saving...')).toBeVisible({ timeout: 5_000 });
  await expect(voter.getByText('✓ Saved')).toBeVisible({ timeout: 10_000 });

  // ── 6. Votekeeper: close voting ─────────────────────────────────────
  // Accept the confirm dialog
  vk.on('dialog', (d) => d.accept());
  await vk.getByRole('button', { name: /close voting/i }).click();

  // Status should become 'closed'
  await expect(vk.getByText(/closed/i).first()).toBeVisible({ timeout: 10_000 });

  // ── 7. Reveal results one-by-one ────────────────────────────────────
  // Click "Reveal Results" to start the reveal
  await vk.getByRole('button', { name: /reveal results/i }).click();

  // Now in the reveal view – dark background
  await expect(vk.locator('.bg-gray-900')).toBeVisible({ timeout: 10_000 });

  // Reveal each option (3 options → 2 more "Reveal Next" clicks)
  for (let i = 0; i < 2; i++) {
    const revealNext = vk.getByRole('button', { name: /reveal next/i });
    await expect(revealNext).toBeVisible({ timeout: 10_000 });
    await revealNext.click();
    // Brief wait for animation/network
    await vk.waitForTimeout(500);
  }

  // All revealed – "Complete Event" should appear
  await expect(vk.getByRole('button', { name: /complete event/i })).toBeVisible({ timeout: 10_000 });
  await vk.getByRole('button', { name: /complete event/i }).click();

  // ── 8. Verify final results ─────────────────────────────────────────
  // Wait for "Final Results" label first, then check content
  await expect(vk.getByText('Final Results')).toBeVisible({ timeout: 10_000 });
  await expect(vk.getByRole('heading', { name: 'Option Alpha' }).first()).toBeVisible({ timeout: 10_000 });

  // PDF link should be available
  await expect(vk.getByText('PDF')).toBeVisible();

  // ── 9. Public results page ──────────────────────────────────────────
  const publicPage = await vkContext.newPage();
  await publicPage.goto(`/results/${eventId}`);
  await expect(publicPage.getByText('Smoke Test Event')).toBeVisible({ timeout: 10_000 });
  await expect(publicPage.getByRole('heading', { name: 'Option Alpha' }).first()).toBeVisible();

  // ── Cleanup ─────────────────────────────────────────────────────────
  await voterContext.close();
  await vkContext.close();
});

// 1x1 red PNG buffer for testing photo upload
const TINY_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test('participant entries, entry photos, modal view, and self/changeable voting', async ({ browser }) => {
  const vkContext = await browser.newContext();
  const vk = await vkContext.newPage();

  await votekeeperSignIn(vk);
  await seedIfNeeded(vk);

  // ── 1. Create event with participant entries + required photos ──────
  await vk.getByRole('link', { name: /new event/i }).first().click();
  await vk.waitForURL('**/create');

  await vk.getByLabel(/event name/i).fill('Cookie Decoration Contest');
  await vk.getByLabel(/allow participants to add entries/i).check();
  await vk.getByLabel(/require photo for entries/i).check();
  await vk.getByRole('button', { name: /create event/i }).click();

  await vk.waitForURL(/\/manage\/[A-Z]{4}$/);
  const eventId = vk.url().match(/\/manage\/([A-Z]{4})$/)?.[1];
  expect(eventId).toBeTruthy();

  // Live QR code is visible during setup
  await expect(vk.getByTestId('live-qr-code')).toBeVisible();

  // Votekeeper sees both camera capture and photo library buttons on Manage page
  await expect(
    vk.locator('input[type="file"][capture="environment"][aria-label="Take option photo"]'),
  ).toHaveCount(1);
  await expect(vk.locator('input[type="file"][aria-label="Option photo"]')).toHaveCount(1);

  // Votekeeper can still add an option without a photo even when requireEntryPhoto is enabled
  await vk.getByPlaceholder('Option title').fill('House Special Cookie');
  await vk.getByRole('button', { name: 'Add' }).click();
  await expect(vk.getByText('House Special Cookie')).toBeVisible();

  // ── 2. Participant 1 joins during setup & sees "Add your entry" ─────
  const p1Context = await browser.newContext({
    viewport: { width: 375, height: 812 },
  });
  const p1 = await p1Context.newPage();

  await p1.goto(`/join/${eventId}`);
  await expect(p1.getByRole('heading', { name: 'Add your entry' })).toBeVisible();

  // Verify both camera capture and photo library file inputs are present
  await expect(
    p1.locator('input[type="file"][capture="environment"][aria-label="Take entry photo"]'),
  ).toHaveCount(1);
  await expect(p1.locator('input[type="file"][aria-label="Entry photo"]')).toHaveCount(1);

  // Submitting without photo fails when requireEntryPhoto is true
  await p1.getByPlaceholder(/frosted sugar cookie/i).fill('Snowflake Cookie');
  await p1.getByRole('button', { name: /submit entry/i }).click();
  await expect(p1.getByText(/a photo is required/i)).toBeVisible();

  // Attach photo and submit
  await p1.locator('input[type="file"][aria-label="Entry photo"]').setInputFiles({
    name: 'snowflake.png',
    mimeType: 'image/png',
    buffer: TINY_PNG_BUFFER,
  });
  await p1.getByRole('button', { name: /submit entry/i }).click();

  // Participant 1 now sees "Your Entry" (limited to 1 entry per device)
  await expect(p1.getByText('Your Entry', { exact: true })).toBeVisible();
  await expect(p1.getByRole('heading', { name: 'Add your entry' })).toHaveCount(0);

  // Participant 1 edits their entry title
  await p1.getByRole('button', { name: /edit entry/i }).click();
  const titleInput = p1.getByPlaceholder(/frosted sugar cookie/i);
  await titleInput.fill('Frosted Snowflake Cookie');
  await p1.getByRole('button', { name: /save entry/i }).click();
  await expect(p1.getByText('Frosted Snowflake Cookie').first()).toBeVisible();

  // Clicking the thumbnail on the phone opens the photo modal
  await p1.getByRole('button', { name: /view photo for frosted snowflake cookie/i }).first().click();
  await expect(p1.getByRole('dialog')).toBeVisible();
  await p1.getByRole('button', { name: /close photo/i }).click();
  await expect(p1.getByRole('dialog')).toHaveCount(0);

  // ── 3. Participant 2 joins, adds an entry, deletes it, and re-adds ──
  const p2Context = await browser.newContext({
    viewport: { width: 375, height: 812 },
  });
  const p2 = await p2Context.newPage();

  await p2.goto(`/join/${eventId}`);
  await p2.getByPlaceholder(/frosted sugar cookie/i).fill('Temp Cookie');
  await p2.locator('input[type="file"][aria-label="Entry photo"]').setInputFiles({
    name: 'temp.png',
    mimeType: 'image/png',
    buffer: TINY_PNG_BUFFER,
  });
  await p2.getByRole('button', { name: /submit entry/i }).click();
  await expect(p2.getByText('Your Entry', { exact: true })).toBeVisible();

  // Remove entry
  await p2.getByRole('button', { name: /remove entry/i }).click();
  await expect(p2.getByRole('heading', { name: 'Add your entry' })).toBeVisible();

  // Participant 2 tests the "Skip — I'm just voting" bypass during setup
  await p2.getByRole('button', { name: /skip — i'm just voting/i }).click();
  await expect(p2.getByText(/waiting for voting to open/i)).toBeVisible();
  await expect(p2.getByRole('heading', { name: 'Add your entry' })).toHaveCount(0);
  await expect(p2.getByRole('button', { name: /add an entry instead/i })).toBeVisible();

  // ── 4. Votekeeper sees thumbnail on Manage page & opens voting ──────
  await vk.reload();
  await expect(vk.getByText('Frosted Snowflake Cookie')).toBeVisible();
  await vk.getByRole('button', { name: /view photo for frosted snowflake cookie/i }).click();
  await expect(vk.getByRole('dialog')).toBeVisible();
  await vk.getByRole('button', { name: /close photo/i }).click();

  await vk.getByRole('button', { name: /open voting/i }).click();
  await expect(vk.getByText(/open/i).first()).toBeVisible();
  // Live QR code remains visible during open status
  await expect(vk.getByTestId('live-qr-code')).toBeVisible();

  // ── 5. Participant 2 transitions cleanly into open voting with entry form collapsed, then adds an entry ──
  await p2.reload();
  await expect(p2.getByPlaceholder(/enter your name/i)).toBeVisible();
  await expect(p2.getByRole('heading', { name: 'Add your entry' })).toHaveCount(0);
  await p2.getByRole('button', { name: /add your entry/i }).click();
  await p2.getByPlaceholder(/frosted sugar cookie/i).fill('Gingerbread Star');
  await p2.locator('input[type="file"][aria-label="Entry photo"]').setInputFiles({
    name: 'star.png',
    mimeType: 'image/png',
    buffer: TINY_PNG_BUFFER,
  });
  await p2.getByRole('button', { name: /submit entry/i }).click();
  await expect(p2.getByText('Your Entry', { exact: true })).toBeVisible();

  // ── 6. Participant 1 votes for their own entry & changes votes ──────
  await p1.reload();
  await p1.getByPlaceholder(/enter your name/i).fill('Baker One');
  await p1.getByRole('button', { name: /join/i }).click();

  const p1OptionPlus = (name: string) =>
    p1.getByRole('heading', { name }).locator('..').locator('..').getByRole('button', { name: '+' });

  // Vote for own entry first
  await p1OptionPlus('Frosted Snowflake Cookie').click();
  await expect(p1.getByText('✓ Saved')).toBeVisible({ timeout: 10_000 });

  // Reset votes and reallocate (2 on own entry, 1 on Gingerbread Star)
  await p1.getByRole('button', { name: /reset all votes/i }).click();
  await expect(p1.getByText('✓ Saved')).toBeVisible({ timeout: 10_000 });

  await p1OptionPlus('Frosted Snowflake Cookie').click();
  await p1OptionPlus('Frosted Snowflake Cookie').click();
  await p1OptionPlus('Gingerbread Star').click();
  await expect(p1.getByText('All votes allocated!')).toBeVisible();
  await expect(p1.getByText('✓ Saved')).toBeVisible({ timeout: 10_000 });

  // ── 7. Close voting, reveal, complete, and check results photos ─────
  vk.on('dialog', (d) => d.accept());
  await vk.getByRole('button', { name: /close voting/i }).click();
  await expect(vk.getByText(/closed/i).first()).toBeVisible({ timeout: 10_000 });
  // Live QR code remains visible during closed status
  await expect(vk.getByTestId('live-qr-code')).toBeVisible();

  await vk.getByRole('button', { name: /reveal results/i }).click();
  await expect(vk.locator('.bg-gray-900')).toBeVisible({ timeout: 10_000 });

  for (let i = 0; i < 2; i++) {
    const revealNext = vk.getByRole('button', { name: /reveal next/i });
    await expect(revealNext).toBeVisible({ timeout: 10_000 });
    await revealNext.click();
    await vk.waitForTimeout(500);
  }

  // Verify thumbnail in RevealView opens modal
  await vk.getByRole('button', { name: /view photo for frosted snowflake cookie/i }).click();
  await expect(vk.getByRole('dialog')).toBeVisible();
  await vk.getByRole('button', { name: /close photo/i }).click();
  await expect(vk.getByRole('dialog')).toHaveCount(0);

  await expect(vk.getByRole('button', { name: /complete event/i })).toBeVisible({ timeout: 10_000 });
  await vk.getByRole('button', { name: /complete event/i }).click();
  await expect(vk.getByText('Final Results')).toBeVisible({ timeout: 10_000 });

  // Verify PDF report downloads cleanly with embedded entry photos
  const pdfResp = await vk.request.get(`/api/events/${eventId}/results/pdf`);
  expect(pdfResp.status()).toBe(200);
  expect(pdfResp.headers()['content-type']).toContain('application/pdf');
  const pdfBody = await pdfResp.body();
  expect(pdfBody.byteLength).toBeGreaterThan(500);

  // Check public results page thumbnail & modal
  const publicPage = await vkContext.newPage();
  await publicPage.goto(`/results/${eventId}`);
  await expect(publicPage.getByRole('heading', { name: 'Frosted Snowflake Cookie' }).first()).toBeVisible({ timeout: 10_000 });
  await publicPage.getByRole('button', { name: /view photo for frosted snowflake cookie/i }).click();
  await expect(publicPage.getByRole('dialog')).toBeVisible();
  await publicPage.getByRole('button', { name: /close photo/i }).click();
  await expect(publicPage.getByRole('dialog')).toHaveCount(0);

  await p1Context.close();
  await p2Context.close();
  await vkContext.close();
});

