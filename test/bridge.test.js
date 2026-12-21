import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { createServer } from 'vite';

test('Vue 3 mounts, scopes, and cancels legacy assets', { timeout: 30_000 },
  (t) => checkBridge(t, 'index.html'));
test('Vue 3 keeps legacy navigation in hash history', { timeout: 30_000 },
  (t) => checkBridge(t, 'index.html?hash'));
test('Vue 2 mounts, scopes, and cancels legacy assets', { timeout: 30_000 },
  (t) => checkBridge(t, 'vue2.html'));

async function checkBridge(t, fixture) {
  const server = await createServer({ configFile: false, cacheDir: `node_modules/.vite-${fixture.split('?')[0]}`,
    server: { port: 0 } });
  t.after(() => server.close());
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  const browser = await chromium.launch();
  t.after(() => browser.close());

  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  let releaseSlowScript;
  const slowScript = new Promise((resolve) => { releaseSlowScript = resolve; });
  let startedSlowScript;
  const slowScriptStarted = new Promise((resolve) => { startedSlowScript = resolve; });
  let finishSlowScript;
  const slowScriptFinished = new Promise((resolve) => { finishSlowScript = resolve; });
  await page.route('**/assets/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('early.css')) {
      return route.fulfill({ contentType: 'text/css', body: '.panel { color: blue }' });
    }
    if (path.endsWith('setup.js')) {
      return route.fulfill({
        contentType: 'text/javascript',
        body: 'events.push("external");',
      });
    }
    if (path.endsWith('slow.js')) {
      startedSlowScript();
      await slowScript;
      await route.fulfill({ contentType: 'text/javascript', body: 'events.push("stale script");' });
      finishSlowScript();
      return;
    }
    return route.fulfill({ status: 404 });
  });

  let releaseSlowCss;
  const slowCss = new Promise((resolve) => { releaseSlowCss = resolve; });
  let startedSlowCss;
  const slowCssStarted = new Promise((resolve) => { startedSlowCss = resolve; });
  await page.route('**/legacy/**', async (route) => {
    const request = route.request();
    switch (new URL(request.url()).pathname) {
      case '/legacy/fail':
        return route.fulfill({ status: 500 });
      case '/legacy/bad-css':
        return route.fulfill({ body: '<style>@import url(other.css);</style><p>Invalid</p>' });
      case '/legacy/body':
        return route.fulfill({ body: '<body><p>Recovered</p></body>' });
      case '/legacy/first':
        assert.equal(request.method(), 'POST');
        assert.equal(request.headers()['x-requested-with'], 'XMLHttpRequest');
        assert.deepEqual([...new URLSearchParams(request.postData())], [
          ['tag', 'a'], ['tag', 'b'], ['is_ajax', 'true'],
        ]);
        await route.fulfill({ contentType: 'text/html', body: `
          <html><head>
            <base href="/assets/">
            <link rel="stylesheet" href="early.css">
            <style>
              body .panel { color: red }
              @media (min-width: 600px) { :root .panel { background-color: lime } }
              @keyframes fade { from { opacity: 0 } to { opacity: 1 } }
              .relative { background-image: url(picture.svg) }
            </style>
            <script>events.push("head"); // trailing comment</script>
            <script src="setup.js"></script>
            <script type="module">window.events.push("module");</script>
          </head><body><section class="content">
            <div class="panel" onclick="events.push('onclick')">First</div>
            <a href="/legacy/slow">Start a slow navigation</a>
            <script type="application/json" id="legacy-data">{"ready":true}</script>
            <script>events.push(JSON.parse(document.getElementById("legacy-data").textContent).ready);</script>
          </section></body></html>` });
        break;
      case '/legacy/slow':
        await route.fulfill({ body: '<section class="content">Slow<link rel="stylesheet" href="slow.css"><script>events.push("stale");</script></section>' });
        break;
      case '/legacy/slow.css':
        startedSlowCss();
        await slowCss;
        await route.fulfill({ contentType: 'text/css', body: 'body { color: pink }' });
        break;
      case '/legacy/slow-script':
        await route.fulfill({ body: '<section class="content">Slow script<script src="/assets/slow.js"></script></section>' });
        break;
      default:
        await route.fulfill({ body: '<section class="content"><div class="panel">Second</div></section>' });
    }
  });

  await page.goto(new URL(`test/fixtures/${fixture}`, origin).href);
  await page.waitForFunction(() => document.querySelector('[aria-busy="false"]'));
  const pageEvents = ['head', 'external', 'module', true];
  assert.deepEqual(await page.evaluate(() => window.events), pageEvents);
  const panel = page.locator('.panel');
  assert.equal(await panel.evaluate((node) => getComputedStyle(node).color), 'rgb(255, 0, 0)');
  assert.equal(await panel.evaluate((node) => getComputedStyle(node).backgroundColor), 'rgb(0, 255, 0)');
  const styles = (await page.locator('.legacy-content style').allTextContents()).join('\n');
  assert.match(styles, /@keyframes fade/);
  assert.match(styles, /\/assets\/picture\.svg/);

  await page.getByRole('link', { name: 'Start a slow navigation' }).click();
  if (fixture.endsWith('?hash')) await page.waitForURL(url => url.hash === '#/legacy/slow', { timeout: 3000 });
  await slowCssStarted;
  await page.evaluate(() => window.changePage('/legacy/second'));
  await page.getByText('Second').waitFor();
  releaseSlowCss();
  assert.equal(await page.locator('.legacy-content style').count(), 0);

  await page.evaluate(() => window.changePage('/legacy/slow-script'));
  await slowScriptStarted;
  await page.evaluate(() => window.changePage('/legacy/second'));
  await page.getByText('Second').waitFor();
  releaseSlowScript();
  await slowScriptFinished;

  await page.evaluate(() => window.changePage('/legacy/first?tag=a&tag=b'));
  await page.waitForFunction(() => document.querySelector('[aria-busy="false"]'));
  assert.deepEqual(await page.evaluate(() => window.events), [...pageEvents, ...pageEvents]);

  await page.evaluate(() => window.disableScripts());
  await page.waitForFunction(() => !document.querySelector('.legacy-content [onclick]') &&
    document.querySelector('[aria-busy="false"]'));
  assert.equal(await page.locator('.legacy-content script').count(), 0);
  assert.equal(await panel.textContent(), 'First');
  assert.equal(await page.evaluate(() => window.events.length), 2 * pageEvents.length);

  for (const path of ['/legacy/fail', '/legacy/bad-css']) {
    await page.evaluate((path) => window.changePage(path), path);
    await page.getByRole('alert').waitFor();
    assert.equal(await page.locator('.legacy-content').innerHTML(), '');
    assert.equal(await page.locator('[aria-busy]').getAttribute('aria-busy'), 'false');
    await page.evaluate(() => window.changePage('/legacy/body'));
    await page.getByText('Recovered').waitFor();
    assert.equal(await page.getByRole('alert').count(), 0);
  }
  assert.deepEqual(pageErrors, []);
}
