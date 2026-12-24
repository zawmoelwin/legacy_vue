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

for (const [fixture, prefix] of [
  ['index.html?base', '/admin'], ['vue2.html?base', '/admin'],
  ['index.html?hash', ''], ['vue2.html?hash', ''],
  ['index.html?hashfile', '/test/fixtures'],
]) {
  test(`Legacy links work in ${fixture}`, { timeout: 30_000 }, (t) => checkLinks(t, fixture, prefix));
}

async function checkLinks(t, fixture, prefix) {
  const server = await createServer({ configFile: false, cacheDir: `node_modules/.vite-${fixture.split('?')[0]}`,
    server: { port: 0 } });
  t.after(() => server.close());
  await server.listen();
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const posts = [];
  await page.route('**/*', (route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.continue();
    posts.push(new URL(request.url()).pathname);
    return route.fulfill({ contentType: 'text/html', body: `<section class="content">
      <input><a href="#far">Fragment</a><a href="#">Bare</a>
      <a href="#100%">Percent</a><a href="#a%20b">Encoded ID</a>
      <a href="${prefix}/legacy/second">Second</a><a href="${prefix}/?tab=1">Home</a>
      <a href="${prefix}?tab=2">Base query</a><a target="_blank" href="/other">New tab</a>
      <div style="height: 5000px"></div><p id="far">Far</p><p id="100%">End</p><p id="a%20b">Encoded</p></section>` });
  });
  const settle = () => page.waitForFunction(() => document.querySelector('[aria-busy="false"] input'));
  const click = (name) => page.getByRole('link', { name, exact: true }).click();

  await page.goto(new URL(`test/fixtures/${fixture}`, server.resolvedUrls.local[0]).href);
  await settle();
  await page.evaluate(() => { window.sameDocument = true; });
  assert.deepEqual(posts, [`${prefix}/legacy/first`]);

  await page.locator('input').fill('typed');
  await click('Fragment');
  await page.waitForFunction(() => window.scrollY > 0);
  await click('Bare');
  await page.waitForFunction(() => window.scrollY === 0);
  if (fixture.includes('?hash')) {
    for (const name of ['Percent', 'Encoded ID']) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await click(name);
      await page.waitForFunction(() => window.scrollY > 0, null, { timeout: 2000 });
    }
  }
  await page.waitForTimeout(100);
  assert.equal(await page.locator('input').inputValue(), 'typed');
  assert.equal(posts.length, 1);

  await click('Second');
  await page.waitForFunction(() => document.querySelector('input')?.value === '');
  await settle();
  assert.deepEqual(posts.slice(1), [`${prefix}/legacy/second`]);

  // A bare empty prefix would make this link document-relative.
  await click(prefix ? 'Base query' : 'Home');
  await page.waitForFunction(() => /tab=[12]/.test(location.href));
  await settle();
  assert.equal(posts.at(-1), `${prefix}/`);
  assert.equal(await page.evaluate(() => window.sameDocument), true);

  await page.evaluate(() => window.disableScripts());
  await page.waitForFunction(() => document.querySelector('[aria-busy="false"] a[target="_blank"]'));
}

for (const fixture of ['index.html?base', 'vue2.html?base']) {
  test(`Legacy assets degrade like a browser in ${fixture}`, { timeout: 30_000 }, (t) => checkAssets(t, fixture));
}

for (const fixture of ['index.html', 'vue2.html']) {
  test(`Legacy scripts run in browser order in ${fixture}`, { timeout: 30_000 }, (t) => checkScriptOrder(t, fixture));
}

async function checkScriptOrder(t, fixture) {
  const server = await createServer({ configFile: false, cacheDir: `node_modules/.vite-${fixture}`,
    server: { port: 0 } });
  t.after(() => server.close());
  await server.listen();
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const messages = [];
  page.on('console', (message) => messages.push(message.text()));
  await page.route('**/files/*.js', (route) => {
    const name = new URL(route.request().url()).pathname.match(/(\w+)\.js$/)[1];
    return route.fulfill({ contentType: 'text/javascript', body: `events.push("${name}");` });
  });
  await page.route('**/legacy/**', (route) => route.fulfill({ contentType: 'text/html', body: `
    <body><script type="module">events.push("module");</script>
      <script defer src="/files/deferred.js"></script>
      <script defer>events.push("inline");</script>
      <script src="/files/classic.js"></script>
      <script type="module">import "mapped";</script>
      <script type="importmap">{"imports":{"mapped":"/files/mapped.js"}}</script>
      <script>events.push("last");</script></body>` }));
  await page.goto(new URL(`test/fixtures/${fixture}`, server.resolvedUrls.local[0]).href);
  await page.waitForFunction(() => document.querySelector('[aria-busy="false"]'));

  const events = await page.evaluate(() => window.events);
  assert.deepEqual(events.slice(0, 5), ['inline', 'classic', 'last', 'module', 'deferred']);
  // Browsers without support for late import maps read the map, then warn that they ignored it.
  assert.ok(events[5] === 'mapped' || messages.some((text) => text.startsWith('An import map is added after')));
}

async function checkAssets(t, fixture) {
  // Long enough to hang the page if srcset parsing backtracks.
  const longUrl = 'a'.repeat(200_000);
  const server = await createServer({ configFile: false, cacheDir: `node_modules/.vite-${fixture.split('?')[0]}`,
    server: { port: 0 } });
  t.after(() => server.close());
  await server.listen();
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/files/**', (route) => route.request().url().endsWith('written.js')
    ? route.fulfill({ contentType: 'text/javascript', body: 'events.push("written script");' })
    : route.fulfill({ status: 404 }));
  await page.route('**/legacy/**', (route) => route.fulfill({ contentType: 'text/html', body: `
    <html><head><base href="/files/"><link rel="stylesheet" href="gone.css">
      <style>.text { letter-spacing: 3px } } .lost { color: blue }
        .broken { background-image: url(recovered.png)</style>
      <style>.skin { color: rgb(0, 128, 0) } body { color: rgb(255, 0, 0) }</style>
      <noscript><style>.text { display: none }</style></noscript>
    </head><body class="skin"><p class="text">Content</p>
      <a href="edit?id=1">Relative</a><a href="/root">Root</a><a href="#part">Part</a>
      <picture>
        <source srcset="a 1x,b 2x">
        <source class="long" srcset="${longUrl} 100w 50h, b.png, c.png 2x">
        <img src="x.png" srcset="a.png 1x,b.png 2x" style="background: url(bg.png)">
      </picture>
      <form action="save"></form>
      <script src="gone.js"></script>
      <div id="write-here"><script>
        document.write('<b class="w">writ', 'ten</b><style>.w { color: rgb(0, 0, 255) }</style>');
        document.writeln('<script src="written.js"><\\/script>');
      </script></div>
      <script>events.push("last");</script></body></html>` }));
  await page.goto(new URL(`test/fixtures/${fixture}`, server.resolvedUrls.local[0]).href);
  await page.waitForFunction(() => document.querySelector('[aria-busy="false"]'));

  assert.equal(await page.getByRole('alert').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.events), ['written script', 'last']);
  assert.equal(await page.locator('.legacy-content #write-here .w').textContent(), 'written');
  assert.equal(await page.evaluate(() => /native code/.test(document.write.toString())), true);
  const color = (selector) => page.locator(selector).evaluate((node) => getComputedStyle(node).color);
  assert.equal(await color('.w'), 'rgb(0, 0, 255)');
  assert.equal(await color('.text'), 'rgb(0, 128, 0)');
  assert.equal(await page.locator('.text').isVisible(), true);
  const styles = (await page.locator('.legacy-content style').allTextContents()).join();
  assert.equal(styles.match(/data-legacy-scope/g).length, 5);
  assert.match(styles, /\/files\/recovered\.png/);
  assert.equal(await page.locator('.text').evaluate((node) => getComputedStyle(node).letterSpacing), '3px');

  const { origin } = new URL(page.url());
  const attribute = (selector, name) => page.locator(selector).getAttribute(name);
  const checkUrls = async () => {
    assert.deepEqual(await page.locator('.legacy-content a').evaluateAll(
      (links) => links.map((link) => link.getAttribute('href'))), [`${origin}/files/edit?id=1`, '/root', '#part']);
    assert.equal(await attribute('img', 'src'), `${origin}/files/x.png`);
    assert.equal(await attribute('img', 'srcset'), `${origin}/files/a.png 1x,${origin}/files/b.png 2x`);
    assert.equal(await attribute('source:not(.long)', 'srcset'), `${origin}/files/a 1x,${origin}/files/b 2x`);
    assert.ok(await attribute('source.long', 'srcset') ===
      `${origin}/files/${longUrl} 100w 50h, ${origin}/files/b.png, ${origin}/files/c.png 2x`, 'long srcset');
    assert.match(await attribute('img', 'style'), /\/files\/bg\.png/);
    assert.equal(await attribute('form', 'action'), `${origin}/files/save`);
  };
  await checkUrls();
  await page.evaluate(() => window.disableScripts());
  await page.waitForFunction(() => document.querySelector('[aria-busy="false"] #write-here') && !document.querySelector('.w'));
  await checkUrls();
}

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
  const pageEvents = ['head', 'external', true, 'module'];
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
