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

  async function load(path: string, query: RouteQuery, executeScripts = false) {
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
      const url = new URL(path, window.location.href);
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

  const href = anchor.getAttribute('href');
  if (!href?.startsWith('/') || href.startsWith('//')) return;

  // Hash history includes the hash delimiter in its base, but server links omit it.
  const prefix = base === '/' ? '' : base.replace(/\/?#.*$/, '');
  if (prefix && href !== prefix && !href.startsWith(prefix + '/')) return;
  event.preventDefault();
  navigate(href.slice(prefix.length) || '/');
}
