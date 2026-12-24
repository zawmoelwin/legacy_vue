import { createApp, h, ref } from 'vue';
import { createMemoryHistory, createRouter, createWebHashHistory, createWebHistory, RouterView } from 'vue-router';
import Legacy from 'vue-legacy-bridge/vue3';

const runScripts = ref(true);
const routeComponent = { render: () => h(Legacy, { executeScripts: runScripts.value }) };
const histories = {
  '?hash': () => createWebHashHistory('/'),
  '?hashfile': () => createWebHashHistory(),
  '?base': () => createWebHistory('/admin/'),
};
const router = createRouter({
  history: (histories[location.search] ?? createMemoryHistory)(),
  routes: ['/', '/legacy/:name'].map((path) => ({ path, component: routeComponent })),
});
window.changePage = (path) => router.push(path);
window.disableScripts = () => { runScripts.value = false; };
window.events = [];

const app = createApp({ render: () => h(RouterView) });
app.use(router);
await router.push('/legacy/first?tag=a&tag=b');
app.mount('#app');
