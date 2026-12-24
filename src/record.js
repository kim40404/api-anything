import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** Find Playwright next to api-anything, in the current project, or installed globally. */
async function loadPlaywright() {
  const names = ['playwright', 'playwright-core', '@playwright/test'];
  for (const name of names) {
    try { const m = await import(name); return m.chromium ? m : m.default; } catch { /* try next */ }
  }
  const roots = [process.cwd()];
  try { roots.push(execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()); } catch { /* no npm */ }
  for (const root of roots) {
    const req = createRequire(path.join(root, 'noop.js'));
    for (const name of names) {
      try {
        const m = await import(pathToFileURL(req.resolve(name)).href);
        return m.chromium ? m : m.default;
      } catch { /* try next */ }
    }
  }
  throw new Error(
    'Recording needs Playwright: npm i -D playwright && npx playwright install chromium\n' +
    'No Playwright? Record by hand: open DevTools → Network, use the site, then right-click → "Save all as HAR with content".',
  );
}

/**
 * Open a real browser, let the user (or a script) use the site, save every request to a HAR.
 * The profile is kept in ~/.api-anything/profiles/<host> so you only log in once.
 */
export async function record(url, { out, headless = false, waitMs = 0, profile = true, log = console.error } = {}) {
  const pw = await loadPlaywright();
  const host = new URL(url).host.replace(/[^a-z0-9.-]/gi, '_');
  const harPath = path.resolve(out || `${host}.har`);
  const opts = { headless, recordHar: { path: harPath, content: 'embed' }, viewport: { width: 1280, height: 860 } };
  let context, browser;
  if (profile) {
    const dir = path.join(os.homedir(), '.api-anything', 'profiles', host);
    fs.mkdirSync(dir, { recursive: true });
    context = await pw.chromium.launchPersistentContext(dir, opts);
  } else {
    browser = await pw.chromium.launch({ headless });
    context = await browser.newContext(opts);
  }
  const page = context.pages()[0] || (await context.newPage());
  await page.goto(url, { waitUntil: 'domcontentloaded' }).catch((e) => log(`  ! ${e.message}`));
  if (waitMs > 0) {
    await page.waitForTimeout(waitMs);
  } else {
    log(`\n● Recording ${url}\n  Log in and use the features you want an API for (search, open items, paginate…).\n  Press Enter here when done (or close the browser).\n`);
    await new Promise((resolve) => {
      const rl = readline.createInterface({ input: process.stdin });
      rl.once('line', () => { rl.close(); resolve(); });
      context.once('close', () => { rl.close(); resolve(); });
    });
  }
  await context.close().catch(() => {});
  if (browser) await browser.close().catch(() => {});
  if (!fs.existsSync(harPath)) throw new Error('No HAR was written (did the browser crash?)');
  return harPath;
}
