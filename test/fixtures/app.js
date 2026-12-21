import { createApp, h, ref } from 'vue';
import { createMemoryHistory, createRouter, createWebHashHistory, RouterView } from 'vue-router';
import Legacy from 'vue-legacy-bridge/vue3';

const runScripts = ref(true);
const routeComponent = { render: () => h(Legacy, { executeScripts: runScripts.value }) };
const router = createRouter({
  history: location.search === '?hash' ? createWebHashHistory('/') : createMemoryHistory(),
  routes: [{ path: '/legacy/:name', component: routeComponent }],
});
window.changePage = (path) => router.push(path);
window.disableScripts = () => { runScripts.value = false; };
window.events = [];

const app = createApp({ render: () => h(RouterView) });
app.use(router);
await router.push('/legacy/first?tag=a&tag=b');
app.mount('#app');
