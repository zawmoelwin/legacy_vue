import DOMPurify from 'dompurify';
import postcss from 'postcss';
import selectorParser from 'postcss-selector-parser';
import valueParser from 'postcss-value-parser';

let nextScope = 0;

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
  for (const element of doc.querySelectorAll('base, aside.area-sidebar-menu.main-sidebar')) {
    element.remove();
  }
  const content = doc.querySelector('section.content') || doc.body;
  const styles = [...doc.querySelectorAll<HTMLStyleElement | HTMLLinkElement>('style, link[rel~="stylesheet"]')];
  const scripts: ScriptAsset[] = [];

  for (const script of doc.querySelectorAll('script')) {
    const type = script.type.split(';', 1)[0]?.trim().toLowerCase() ?? '';
    const executable = !type || type === 'module' ||
      /^(application|text)\/(x-)?(java|ecma)script$/.test(type) ||
      /^text\/(javascript1\.[0-5]|jscript|livescript)$/.test(type);
    if (executeScripts) {
      if (!executable && content.contains(script)) continue;
      const marker = doc.createComment('legacy script');
      script.replaceWith(marker);
      scripts.push({ script, marker, executable, type });
    } else {
      script.remove();
    }
  }

  for (const style of styles) style.remove();
  const page = doc.createElement('div');
  const scope = `legacy-${++nextScope}`;
  page.dataset.legacyScope = scope;
  const htmlRoot = createRoot(doc.documentElement, 'data-legacy-html');
  const bodyRoot = createRoot(doc.body, 'data-legacy-body');
  page.append(htmlRoot);
  htmlRoot.append(bodyRoot);
  bodyRoot.append(...(content === doc.body ? [...content.childNodes] : [content]));
  if (!executeScripts) DOMPurify.sanitize(page, { IN_PLACE: true });

  const styleNodes = await Promise.all(styles.map((style) => loadStyle(style, base, scope, signal)));
  signal.throwIfAborted();
  page.prepend(...styleNodes.filter((style) => style !== undefined));
  host.replaceChildren(page);

  for (const asset of scripts) {
    signal.throwIfAborted();
    await replayScript(asset, page, base, signal);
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
  style.textContent = scopeCss(css, scope, url);
  return style;
}

function scopeCss(css: string, scope: string, url: URL) {
  const root = postcss.parse(css, { from: url.href });
  const scopeSelector = selectorParser().astSync(`:where([data-legacy-scope="${scope}"])`).first.first;
  root.walkAtRules(/^import$/i, () => {
    // shortcut: imported sheets could escape the scope, inline them upstream until imports can be scoped.
    throw new Error(`Inline CSS @import rules before serving ${url}`);
  });
  root.walkRules((rule) => {
    for (let parent = rule.parent; parent && parent.type !== 'root'; parent = parent.parent) {
      if (parent.type === 'rule' || (parent.type === 'atrule' && /keyframes$/i.test(parent.name))) return;
    }
    rule.selector = selectorParser((selectors) => {
      selectors.walk((node) => {
        const tag = node.type === 'tag' ? node.value.toLowerCase() : '';
        if (tag === 'body') {
          node.replaceWith(selectorParser.attribute({ attribute: 'data-legacy-body', value: undefined, raws: {} }));
        } else if (tag === 'html' || (node.type === 'pseudo' && node.value === ':root')) {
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
    const value = valueParser(declaration.value);
    value.walk((node) => {
      if (node.type !== 'function' || node.value.toLowerCase() !== 'url') return;
      const resource = node.nodes[0];
      if (resource?.value && !/^(?:[a-z][a-z\d+.-]*:|#)/i.test(resource.value)) {
        node.nodes = [{ ...resource, type: 'word', value: JSON.stringify(new URL(resource.value, url).href) }];
      }
      return false;
    });
    declaration.value = value.toString();
  });
  return root.toString();
}

async function replayScript(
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
    insert();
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
