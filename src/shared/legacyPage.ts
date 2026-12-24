import { mountLegacyPage } from './legacyAssets';

type QueryValue = string | null | undefined;
type RouteQuery = Record<string, QueryValue | QueryValue[]>;

interface PageState {
  loading: boolean;
  error: string;
}

export function createLegacyPage(host: HTMLElement, state: PageState) {
  let activeLoad: AbortController | undefined;

  function clear() {
    activeLoad?.abort();
    activeLoad = undefined;
    host.replaceChildren();
  }

  async function load(base: string, path: string, query: RouteQuery, executeScripts = false) {
    clear();
    activeLoad = new AbortController();
    const { signal } = activeLoad;
    const body = new URLSearchParams();
    for (const [name, value] of Object.entries(query)) {
      for (const item of Array.isArray(value) ? value : [value]) {
        body.append(name, item ?? '');
      }
    }
    body.set('is_ajax', 'true');

    state.loading = true;
    state.error = '';
    try {
      const url = new URL(serverPrefix(base) + path, window.location.href);
      if (url.origin !== window.location.origin) {
        throw new Error('Legacy pages must be requested from the current origin');
      }
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
        body,
        signal,
      });
      await mountLegacyPage(host, response, url, executeScripts, signal);
    } catch (cause) {
      if (signal.aborted) return;
      host.replaceChildren();
      state.error = 'Failed to load legacy content.';
      console.error(state.error, cause);
    } finally {
      if (!signal.aborted) {
        activeLoad = undefined;
        state.loading = false;
      }
    }
  }

  return { clear, load };
}

export function interceptLegacyLink(event: MouseEvent, base: string, navigate: (path: string) => void) {
  if (!(event.target instanceof Element)) return;
  const anchor = event.target.closest('a[href]');
  if (!anchor || anchor.hasAttribute('target') || anchor.hasAttribute('download')) return;
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.shiftKey ||
      event.metaKey || event.altKey) return;

  const href = anchor.getAttribute('href') ?? '';
  // In hash history, a native fragment jump would replace the current route.
  if (base.includes('#') && href.startsWith('#') && !href.startsWith('#/')) {
    event.preventDefault();
    scrollToFragment(href.slice(1));
    return;
  }
  if (!href.startsWith('/') || href.startsWith('//')) return;

  const prefix = serverPrefix(base);
  const path = href.slice(prefix.length);
  if (!href.startsWith(prefix) || !/^(?:[/?#]|$)/.test(path)) return;
  event.preventDefault();
  navigate(path.startsWith('/') ? path : `/${path}`);
}

// Hash history bases can include the page's query, HTML file name, and hash delimiter. Server URLs omit them.
function serverPrefix(base: string) {
  return base.replace(/[?#].*$/, '').replace(/\/[^/]*\.html?$/i, '').replace(/\/$/, '');
}

function scrollToFragment(fragment: string) {
  if (!fragment) return window.scrollTo(0, 0);
  let id = fragment;
  try {
    id = decodeURIComponent(fragment);
  } catch {
    // A literal percent sign is valid in an element ID.
  }
  const find = (name: string) => document.getElementById(name) ?? document.getElementsByName(name)[0];
  // Browsers try the fragment as written before decoding it.
  const target = find(fragment) ?? find(id);
  if (target) target.scrollIntoView();
  else if (id.toLowerCase() === 'top') window.scrollTo(0, 0);
}
