# Vue Legacy Bridge

Move an existing server-rendered application into Vue one route at a time. Vue Router can serve a new Vue dashboard alongside your existing reports and order forms. Keep each legacy page running until its Vue replacement is ready, then remove the bridge when the last route moves over.

Released under the [MIT License](LICENSE).

## When to use it

The bridge runs in Vue. You don't need a separate backend or a new API. Reuse your existing HTML routes and make compatibility fixes in the original HTML, CSS, and JavaScript as needed.

Start with a page you can check easily, such as a report with filters. Then try a page that exercises the harder parts of your application, such as a date picker, validation, and a save action.

### What to expect in the first week

A useful first-week goal is to get the Vue shell running and verify a representative set of existing routes inside it. The pages still use their original templates and scripts. Budget separately for rewriting them as Vue components.

Expect some hands-on fixes. Track which routes work unchanged, which need patches, and which still need to open as standalone pages. Use the results from your first few routes to estimate the rest of the migration.

## How it works

Like [Turbolinks](https://github.com/turbolinks/turbolinks), the bridge loads server-rendered HTML without a full browser refresh. Turbolinks replaces the document body and merges the head. Here, Vue owns the application shell and Vue Router selects what to render inside it.

```text
Vue application
├── Shared navigation and layout
└── RouterView
    ├── /dashboard                 → Native Vue component
    ├── /admin/reports             → Legacy
    └── /admin/order/manage_order  → Route wrapper → Legacy
```

The Vue 2 and Vue 3 components share two modules. [legacyPage.ts](src/shared/legacyPage.ts) requests the route, cancels pending loads on navigation, and handles eligible links. [legacyAssets.ts](src/shared/legacyAssets.ts) extracts the content, scopes CSS selectors, resolves asset URLs, and optionally replays scripts.

### Where to put the routes

For example, suppose the existing report lives at `/admin/reports`.

1. In Vue Router, register the [legacy component](#use-one-loader-and-add-wrappers-where-needed) at `/admin/reports` if your router base is `/`. With a base of `/admin/`, register `/reports` instead. The bridge adds the base when requesting the page.
2. Check the browser's Network panel. The `POST /admin/reports` response should contain the report HTML. If it returns the Vue shell, route that POST to the legacy page before the SPA fallback.

If the request already returns the report, no routing changes outside Vue are needed. See [how the bridge loads pages](#server-and-asset-behavior) for the exact request format.

### Compatibility

- **Shared browser context.** Script replay is off by default. Enable it only for trusted pages. Legacy scripts share the Vue app's document and globals. Pages that need their own document or cannot clean up global state may be easier to keep standalone.

## Install

In your Vue application, install the package from npm.

```sh
npm install vue-legacy-bridge
```

Choose the component import that matches your application's Vue and Vue Router versions.

| Host application | Component import |
| --- | --- |
| Vue 3.4+ with Vue Router 4 | `vue-legacy-bridge/vue3` |
| Vue 2.6+ with Vue Router 3.6 | `vue-legacy-bridge/vue2` |

Always include the version subpath in your import. Use a bundler that supports ES modules and package exports. Both entry points provide the same component props and loader behavior.

## Customize the Vue 3 source

The package includes the TypeScript Vue 3 component in `src/vue3/`, the JavaScript Vue 2 component in `src/vue2/`, and the TypeScript loader both use in `src/shared/`. The package imports above load prebuilt JavaScript from `dist/`.

To own the Vue 3 implementation in your app, copy the `vue3` and `shared` folders together so their relative imports resolve. Keep the package's MIT license with the copied source. Declare the loader's dependencies in your app when you use the copied files.

```sh
mkdir -p src/legacy-bridge
cp -R node_modules/vue-legacy-bridge/src/vue3 node_modules/vue-legacy-bridge/src/shared src/legacy-bridge/
cp node_modules/vue-legacy-bridge/LICENSE src/legacy-bridge/
npm install dompurify postcss postcss-selector-parser postcss-value-parser
```

Import your local `src/legacy-bridge/vue3/Legacy.vue` in the affected routes or wrappers. Edit that component for Vue-specific behavior or the shared files for loading and asset processing.

### Compile the copied source with Vite

Use `@vitejs/plugin-vue` in the Vue 3 host app's `vite.config.ts`. Merge this plugin into your existing configuration if you are adding Vite's Vue support.

```ts
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
});
```

The Vue plugin compiles the copied `Legacy.vue` file, and Vite compiles its TypeScript imports. Run your host app's build command to build the routes using the local source.

## Use one loader and add wrappers where needed

Use the shared `Legacy` component directly for routes that work with its defaults. Give a route its own named Vue wrapper when it needs page-specific behavior or when you want a stable file to replace during migration. Each wrapper imports the shared loader.

These Vue 3 entries in `src/router/index.ts` use the shared loader for reports and a named wrapper for order management. In a Vue 2 app, use `vue-legacy-bridge/vue2` for both imports of the loader.

```ts
const routes = [
  {
    path: '/admin/reports',
    component: () => import('vue-legacy-bridge/vue3').then(({ default: Legacy }) => Legacy),
  },
  {
    path: '/admin/order/manage_order',
    component: () => import('../views/legacy/LegacyManageOrders.vue'),
  },
];
```

`src/views/legacy/LegacyManageOrders.vue` enables script replay for a Manage Orders page that depends on trusted legacy scripts.

```vue
<script setup lang="ts">
import Legacy from 'vue-legacy-bridge/vue3';
</script>

<template>
  <Legacy execute-scripts />
</template>
```

In a Vue 2 wrapper, use the same template and register the component in a plain JavaScript script block.

```vue
<script>
import Legacy from 'vue-legacy-bridge/vue2';

export default { components: { Legacy } };
</script>

<template>
  <Legacy execute-scripts />
</template>
```

Fix behavior shared across routes in the loader. For example, a stylesheet-order bug belongs in the shared asset loader, while a date picker used by a single route belongs to that route. If you later automate wrapper creation, use the generator to write the import and template and leave each route's custom code in its own file.

## Patching legacy pages

When you own the source, a small change to the original template or script can fix a page for every visit. Keep page-specific work in that source or its route wrapper.

| Symptom | What to check or change |
| --- | --- |
| A stylesheet fails with an `@import` error | Bundle the imported CSS into the stylesheet before serving it. |
| A widget runs before its dependency loads | Check the script order and `defer` attributes. Put initialization after the dependency is ready. |
| A link reloads the entire app | Use a [root-relative link](#links-in-legacy-html) that includes the router base. |
| A plugin stops working or fires twice on return | Initialize it once per fragment and remove its listeners and instance before leaving. |
| A script writes markup after page load | Replace delayed `document.write()` calls with DOM updates inside the page container. |

### Using a coding agent

An LLM can help trace browser errors to the original source and apply repetitive fixes. Give it one failing workflow, the relevant source files, and steps to reproduce the problem. For example, try this prompt for an order page.

> Compare the original order page with the bridged route in Playwright using test data. Open the date picker, select a date, navigate away, return, and repeat. Record console errors and failed asset requests. Find why the second visit behaves differently. Make the smallest fix in the page script or route wrapper, add a regression test, and rerun it against both versions.

Review the patch and verify the business result. For a save action, check that exactly one request was sent and that the saved value survives a reload. Record recurring fixes and test commands in your application's `AGENTS.md` so the next route can reuse them.

## Mount and destroy route-specific plugins

If a plugin works on the first visit and breaks on the second, give it a small adapter in the route wrapper or a route-owned script. Create a fresh instance for each fetched fragment and keep the cleanup function with that fragment. For example, this adapter takes your app's date picker factory.

```js
export function mountDatePicker(root, createDatePicker) {
  const input = root.querySelector('[data-date-picker]');
  if (!input) return;

  const picker = createDatePicker(input);
  return () => picker.destroy();
}
```

Call the adapter after the fragment is mounted and its required scripts are ready. Run the returned cleanup before replacing or removing the fragment, including on route changes and unmount, then clear your reference to it. Clean up any listeners, timers, or detached DOM that the adapter creates.

The published component exposes `executeScripts` only. For this strategy, add a fragment lifecycle hook to your local copy of the bridge and pass the route's adapter from its wrapper. Vue's `onMounted()` can run before the AJAX response arrives, and Vue Router can reuse the wrapper when the route changes.

### Handle plugins that modify globals

Use the plugin's documented `destroy()` or `noConflict()` API first. For a known property the plugin owns on `window`, record its previous descriptor before mounting. After teardown, restore that descriptor or delete the property if the plugin created it and it is configurable. Changes inside shared objects such as `jQuery.fn` need their own cleanup.

Top-level `let` and `const` bindings live outside `window`, and a classic script's top-level `var` can create a non-configurable property. When a plugin changes globals you cannot reliably restore or has no lifecycle API, consider a fresh iframe document for that route. It gives the plugin its own DOM, globals, and module cache.

Verify the fix by opening the route, interacting with the plugin, leaving, returning, and repeating the action. This catches missing initialization and duplicate handlers.

## Check each legacy page before release

> [!WARNING]
> A legacy page can appear to load while some of its assets are broken. The bridge skips failed assets and reports them only in the browser console.

1. Open the original page without the bridge and fix its JavaScript errors, missing files, and invalid CSS there first.
2. Open the same page through the bridge with the browser console open, and test its main workflows.
3. Look for these messages and fix their cause in the legacy page:

| Console message | Meaning |
| --- | --- |
| `Skipped a legacy stylesheet.` | The file did not load or could not be processed, so its styles are missing. |
| `Recovered the valid rules from a legacy stylesheet with invalid CSS.` | The invalid rules were dropped. The logged error gives the first line and column to check. |
| `Skipped a legacy script.` | The script did not load. Later scripts still run, so a missing jQuery also causes errors in the scripts that need it. |

Browsers ignore CSS syntax errors without reporting them as page errors, so an invalid stylesheet may only become visible in step 2.

## Replace a route with a Vue page

1. Start with a working legacy route and record its main workflows, including query parameters, form submissions, and redirects.
2. Implement the page's data loading, UI state, and interactions in Vue. For a wrapped route, replace the wrapper's contents with the Vue implementation and keep its route entry. For a route using the shared loader directly, point the route to the new Vue file.
3. Check the main workflows, including navigating away and back. A browser smoke test can cover initial rendering and asset errors across legacy routes. Test important actions such as saving or submitting separately.
4. Repeat route by route. Remove the bridge once the last route has migrated.

## Server and asset behavior

The component sends a same-origin `POST` to the existing route with its query fields, `is_ajax=true`, and `X-Requested-With: XMLHttpRequest`. Check that this request returns HTML without saving or changing data. A route that only accepts `GET` needs an adjustment to handle the bridge's request. The response can be a fragment or a full HTML document. The bridge mounts `section.content` when present and falls back to the document body.

The bridge inserts HTML as DOM. Vue directives and interpolations in the response stay inert. It loads inline styles and stylesheet links in source order, scopes selectors to the mounted page, and resolves CSS resources relative to the stylesheet. Inline any CSS `@import` directives on the server. Named CSS resources such as keyframes and font faces retain their original names.

By default, the bridge sanitizes the mounted markup and skips script replay. Use `<Legacy execute-scripts />` only with trusted HTML and assets. This mode preserves legacy markup and replays scripts in the host page in browser order: classic scripts first, then modules and external `defer` scripts, each in document order. Calls to `window.location` use normal browser navigation. Output from `document.write()` during a classic script's initial run is placed after that script. Calls made later, such as from a timer or a module, still replace the whole document.

A stylesheet or script that fails to load is skipped and logged to the console. If a stylesheet has a syntax error, the bridge keeps the rules the browser can parse and logs a warning. CSS `@import` still fails the page. `<noscript>` content is removed. Relative URLs in the markup resolve against the legacy page's `<base>` or final response URL.

External classic scripts are fetched before insertion so navigation can cancel pending code. Their URLs must be fetchable from the host page, and the host's Content Security Policy must allow the resulting inline script. Scripts that derive resources from `document.currentScript.src` need to be adapted. Inline modules use blob URLs so the bridge can await them. They require a compatible Content Security Policy and absolute or import-mapped specifiers. Once a module is handed to the browser, it may finish running after navigation.

### Import maps

Legacy modules that import short names such as `@wordpress/interactivity` need an import map. Your Vue app is already a loaded module when a legacy page arrives, and some browsers ignore import maps added after that point. The console then shows `Failed to resolve module specifier`.

Put the map in the host app's `index.html`, before the first module script or `modulepreload` link. All legacy pages share this map, so each name must refer to the same file everywhere.

```html
<script type="importmap">
  { "imports": { "@wordpress/interactivity": "/legacy/interactivity.js" } }
</script>
<script type="module" src="/src/main.ts"></script>
```

The bridge also adds maps from the legacy page for browsers that accept them late. Use absolute or root-relative URLs in those maps.

## Links in legacy HTML

You don't need to register a domain with the bridge. To navigate through Vue Router without a full page reload, have the legacy server render root-relative links such as `<a href="/orders">Orders</a>`. The bridge does not strip the domain from absolute URLs, even on the same origin.

For an app at `https://abc.xxx` with Vue Router based at `/`, an ordinary click behaves as follows.

| Legacy `href` | What happens |
| --- | --- |
| `/orders?status=open#recent` | Vue Router handles the path, query, and hash. |
| `https://abc.xxx/orders` or `//abc.xxx/orders` | The browser loads the page directly. |
| `abc.xxx/orders` | The browser treats this as a relative path. |
| `https://other.xxx/orders` | The browser navigates to the external site. |

If your router base is `/admin/`, use `/admin/orders`. The bridge removes the base and passes `/orders` to Vue Router. Links outside the base, links with `target` or `download`, and modified clicks keep their normal browser behavior. The bridge adds the base back when it requests a page, so the `/orders` route sends its `POST` to `/admin/orders`.

In-page links such as `<a href="#recent">` scroll without reloading the legacy content. In hash history they leave the route and URL unchanged. For links that include a path and a hash, scrolling depends on your router's `scrollBehavior`.

## Known issue with plugin initialization on revisit

The browser evaluates an external JavaScript module at the same URL once per document. When you revisit a route, the bridge mounts fresh HTML, but a module that only initializes at the top level will leave the new HTML without a plugin instance.

Use the [mount and destroy strategy](#mount-and-destroy-route-specific-plugins) for plugins that expose an instance API. A route-owned object can hold the instance, but removing that reference leaves the module cached and any existing effects in place.

## Build the package and run the browser tests

The repository's [Vite configuration](./vite.config.js) builds both entry points from `src/` into `dist/`. Run `npm run build` to type-check and compile the package. Run `npm pack` to build the installable tarball.

The tests type-check and build the package, then exercise both entry points in Chromium.

```sh
npm ci
npx playwright install chromium
npm test
```
