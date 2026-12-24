import DOMPurify from 'dompurify';
import postcss from 'postcss';
import selectorParser from 'postcss-selector-parser';
import valueParser from 'postcss-value-parser';

let nextScope = 0;

class CssImportError extends Error {}

interface ScriptAsset {
  script: HTMLScriptElement;
  marker: Comment;
  executable: boolean;
  type: string;
}

export async function mountLegacyPage(
  host: HTMLElement,
  response: Response,
  requestUrl: URL,
  executeScripts: boolean,
  signal: AbortSignal,
) {
  if (!response.ok) throw new Error(`Legacy request failed with status ${response.status}`);

  const responseUrl = new URL(response.url || requestUrl);
  if (responseUrl.origin !== requestUrl.origin) {
    throw new Error('Legacy pages must be served from the request origin');
  }
  const html = await response.text();
  signal.throwIfAborted();

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const base = new URL(doc.querySelector('base[href]')?.getAttribute('href') || responseUrl, responseUrl);
  for (const element of doc.querySelectorAll('base, noscript, aside.area-sidebar-menu.main-sidebar')) {
    element.remove();
  }
  const content = doc.querySelector('section.content') || doc.body;
  const styles = [...doc.querySelectorAll<HTMLStyleElement | HTMLLinkElement>('style, link[rel~="stylesheet"]')];
  const scripts = executeScripts ? extractScripts(doc, content) : [];
  if (!executeScripts) for (const script of doc.querySelectorAll('script')) script.remove();

  for (const style of styles) style.remove();
  const page = doc.createElement('div');
  const scope = `legacy-${++nextScope}`;
  page.dataset.legacyScope = scope;
  const htmlRoot = createRoot(doc.documentElement, 'data-legacy-html');
  const bodyRoot = createRoot(doc.body, 'data-legacy-body');
  page.append(htmlRoot);
  htmlRoot.append(bodyRoot);
  bodyRoot.append(...(content === doc.body ? [...content.childNodes] : [content]));
  resolveUrls(page, base);
  if (!executeScripts) DOMPurify.sanitize(page, { IN_PLACE: true, ADD_ATTR: ['target'] });

  const styleNodes = await Promise.all(styles.map((style) => loadStyle(style, base, scope, signal)));
  signal.throwIfAborted();
  page.prepend(...styleNodes.filter((style) => style !== undefined));
  host.replaceChildren(page);

  await replayScripts(scripts, page, base, signal);
}

function extractScripts(root: ParentNode, content: Node) {
  const scripts: ScriptAsset[] = [];
  for (const script of root.querySelectorAll('script')) {
    const type = script.type.split(';', 1)[0]?.trim().toLowerCase() ?? '';
    const executable = !type || type === 'module' ||
      /^(application|text)\/(x-)?(java|ecma)script$/.test(type) ||
      /^text\/(javascript1\.[0-5]|jscript|livescript)$/.test(type);
    if (!executable && type !== 'importmap' && content.contains(script)) continue;
    const marker = document.createComment('legacy script');
    script.replaceWith(marker);
    scripts.push({ script, marker, executable, type });
  }
  return scripts;
}

// Relative URLs would otherwise resolve against the Vue route instead of the legacy document.
function resolveUrls(root: ParentNode, base: URL) {
  const resolve = (value: string) => {
    const url = value.trim();
    if (!url || /^(?:[a-z][a-z\d+.-]*:|#)/i.test(url)) return value;
    // Keep root-relative links as written so the router can intercept them.
    if (url.startsWith('/') && base.origin === window.location.origin) return value;
    return URL.canParse(url, base) ? new URL(url, base).href : value;
  };
  for (const element of root.querySelectorAll('*')) {
    for (const name of ['href', 'xlink:href', 'src', 'action', 'formaction', 'poster', 'background']) {
      const value = element.getAttribute(name);
      if (value) element.setAttribute(name, resolve(value));
    }
    const data = element.localName === 'object' && element.getAttribute('data');
    if (data) element.setAttribute('data', resolve(data));
    const srcset = element.getAttribute('srcset');
    if (srcset) {
      // A URL runs to the next space. A trailing comma ends the candidate, otherwise descriptors follow.
      element.setAttribute('srcset', srcset.replace(/[^\s,]\S*(?:(?<=,)|[^,]*)/g,
        (candidate) => candidate.replace(/^\S*[^\s,]/, resolve)));
    }
    const style = element.getAttribute('style');
    if (style && /url\(/i.test(style)) element.setAttribute('style', resolveCssUrls(style, base));
  }
}

function createRoot(original: Element, attribute: string) {
  const root = original.ownerDocument.createElement('div');
  root.setAttribute(attribute, '');
  for (const name of ['class', 'id', 'lang', 'dir']) {
    const value = original.getAttribute(name);
    if (value !== null) root.setAttribute(name, value);
  }
  return root;
}

async function loadStyle(
  source: HTMLStyleElement | HTMLLinkElement,
  base: URL,
  scope: string,
  signal: AbortSignal,
) {
  try {
    return await fetchStyle(source, base, scope, signal);
  } catch (cause) {
    if (signal.aborted || cause instanceof CssImportError) throw cause;
    console.error('Skipped a legacy stylesheet.', cause);
  }
}

async function fetchStyle(
  source: HTMLStyleElement | HTMLLinkElement,
  base: URL,
  scope: string,
  signal: AbortSignal,
) {
  let css = source.textContent ?? '';
  let url = base;
  if (source instanceof HTMLLinkElement) {
    const href = source.getAttribute('href');
    if (!href || source.disabled || source.hasAttribute('disabled') ||
        source.relList.contains('alternate')) return;
    url = new URL(href, base);
    const response = await fetch(url, { signal, integrity: source.integrity || undefined });
    if (!response.ok) throw new Error(`Stylesheet request failed with status ${response.status}: ${url}`);
    css = await response.text();
    url = new URL(response.url || url);
  } else if (source.type && source.type.toLowerCase() !== 'text/css') {
    return;
  }
  signal.throwIfAborted();

  const style = document.createElement('style');
  if (source.media) style.media = source.media;
  if (source.nonce) style.nonce = source.nonce;
  try {
    style.textContent = scopeCss(css, scope, url);
  } catch (cause) {
    if (cause instanceof CssImportError) throw cause;
    style.textContent = scopeCss(recoverCss(css, url), scope, url);
    console.warn('Recovered the valid rules from a legacy stylesheet with invalid CSS.', cause);
  }
  return style;
}

// PostCSS rejects a whole sheet for one syntax error. The browser's parser drops only the invalid parts.
function recoverCss(css: string, url: URL) {
  // The browser silently drops @import here, so keep the usual error.
  if (/@import\b/i.test(css.replace(/\/\*[\s\S]*?\*\//g, ''))) throw importError(url);
  const sheet = new CSSStyleSheet({ baseURL: url.href });
  sheet.replaceSync(css);
  return [...sheet.cssRules].map((rule) => rule.cssText).join('\n');
}

function importError(url: URL) {
  return new CssImportError(`Inline CSS @import rules before serving ${url}`);
}

function scopeCss(css: string, scope: string, url: URL) {
  const root = postcss.parse(css, { from: url.href });
  const scopeSelector = selectorParser().astSync(`:where([data-legacy-scope="${scope}"])`).first.first;
  root.walkAtRules(/^import$/i, () => {
    // shortcut: imported sheets could escape the scope, inline them upstream until imports can be scoped.
    throw importError(url);
  });
  root.walkRules((rule) => {
    for (let parent = rule.parent; parent && parent.type !== 'root'; parent = parent.parent) {
      if (parent.type === 'rule' || (parent.type === 'atrule' && /keyframes$/i.test(parent.name))) return;
    }
    rule.selector = selectorParser((selectors) => {
      selectors.walk((node) => {
        const tag = node.type === 'tag' ? node.value.toLowerCase() : '';
        if (tag === 'body' || tag === 'html') {
          // A tag plus :where() keeps the specificity of the original tag selector.
          node.replaceWith(selectorParser.tag({ value: `div:where([data-legacy-${tag}])` }));
        } else if (node.type === 'pseudo' && node.value === ':root') {
          node.replaceWith(selectorParser.attribute({ attribute: 'data-legacy-html', value: undefined, raws: {} }));
        }
      });
      selectors.each((selector) => {
        selector.prepend(selectorParser.combinator({ value: ' ' }));
        selector.prepend(scopeSelector.clone());
      });
    }).processSync(rule.selector);
  });
  root.walkDecls((declaration) => {
    declaration.value = resolveCssUrls(declaration.value, url);
  });
  return root.toString();
}

function resolveCssUrls(css: string, url: URL) {
  const value = valueParser(css);
  value.walk((node) => {
    if (node.type !== 'function' || node.value.toLowerCase() !== 'url') return;
    const resource = node.nodes[0];
    if (resource?.value && !/^(?:[a-z][a-z\d+.-]*:|#)/i.test(resource.value) && URL.canParse(resource.value, url)) {
      node.nodes = [{ ...resource, type: 'word', value: JSON.stringify(new URL(resource.value, url).href) }];
    }
    return false;
  });
  return value.toString();
}

// Browsers run modules and deferred external scripts after the other scripts.
async function replayScripts(scripts: ScriptAsset[], page: HTMLElement, base: URL, signal: AbortSignal) {
  const isDeferred = ({ script, executable, type }: ScriptAsset) =>
    executable && (type === 'module' || (script.defer && script.hasAttribute('src')));
  for (const asset of [...scripts.filter((item) => !isDeferred(item)), ...scripts.filter(isDeferred)]) {
    signal.throwIfAborted();
    await replayScript(asset, page, base, signal);
  }
}

async function replayScript(asset: ScriptAsset, page: HTMLElement, base: URL, signal: AbortSignal) {
  try {
    await runScript(asset, page, base, signal);
  } catch (cause) {
    if (signal.aborted || cause instanceof CssImportError) throw cause;
    console.error('Skipped a legacy script.', cause);
  }
}

// document.write() on a loaded document replaces the whole host app, so collect the output instead.
function captureWrites(run: () => void) {
  const { write, writeln } = document;
  let output = '';
  document.write = (...text) => { output += text.join(''); };
  document.writeln = (...text) => { output += `${text.join('')}\n`; };
  try {
    run();
  } finally {
    document.write = write;
    document.writeln = writeln;
  }
  return output;
}

async function mountWrittenHtml(
  html: string,
  script: HTMLScriptElement,
  page: HTMLElement,
  base: URL,
  signal: AbortSignal,
) {
  const template = document.createElement('template');
  template.innerHTML = html;
  const { content } = template;
  const scripts = extractScripts(content, content);
  for (const source of content.querySelectorAll<HTMLStyleElement | HTMLLinkElement>('style, link[rel~="stylesheet"]')) {
    const style = await loadStyle(source, base, page.dataset.legacyScope!, signal);
    if (style) source.replaceWith(style);
    else source.remove();
  }
  signal.throwIfAborted();
  resolveUrls(content, base);
  script.after(content);
  await replayScripts(scripts, page, base, signal);
}

async function runScript(
  { script: source, marker, executable, type }: ScriptAsset,
  page: HTMLElement,
  base: URL,
  signal: AbortSignal,
) {
  if (executable && type !== 'module' && source.noModule) return;

  const script = document.createElement('script');
  for (const { name, value } of source.attributes) {
    if (name !== 'src' && name !== 'async' && name !== 'defer') script.setAttribute(name, value);
  }
  if (source.nonce) script.nonce = source.nonce;
  const src = source.getAttribute('src');
  const insert = () => {
    if (page.contains(marker)) marker.replaceWith(script);
    else page.append(script);
  };

  if (!executable || type !== 'module') {
    script.textContent = source.textContent;
    if (executable && src) {
      // Removing a pending script element does not stop the browser from running it.
      const url = new URL(src, base);
      const response = await fetch(url, {
        signal,
        integrity: source.integrity || undefined,
        credentials: source.crossOrigin === 'use-credentials' ? 'include' : 'same-origin',
        referrerPolicy: (source.referrerPolicy || undefined) as ReferrerPolicy | undefined,
      });
      if (!response.ok) throw new Error(`Script request failed with status ${response.status}: ${url}`);
      const code = await response.text();
      signal.throwIfAborted();
      script.textContent = `${code}\n//# sourceURL=${new URL(response.url || url).href}`;
    }
    const written = captureWrites(insert);
    if (written) await mountWrittenHtml(written, script, page, base, signal);
    return;
  }

  const moduleUrl = src ? new URL(src, base).href : URL.createObjectURL(
    new Blob([source.textContent ?? ''], { type: 'text/javascript' }),
  );
  script.src = moduleUrl;
  script.async = false;
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      script.remove();
      cleanup();
      reject(signal.reason);
    };
    const cleanup = () => {
      signal.removeEventListener('abort', abort);
      script.onload = null;
      script.onerror = null;
      if (!src) URL.revokeObjectURL(moduleUrl);
    };
    script.onload = () => {
      cleanup();
      resolve();
    };
    script.onerror = () => {
      cleanup();
      reject(new Error(`Failed to load legacy script: ${src || 'inline module'}`));
    };
    signal.addEventListener('abort', abort, { once: true });
    insert();
  });
}
