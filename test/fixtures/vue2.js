import Vue from 'vue2';
import VueRouter from 'vue-router3';
import Legacy from 'vue-legacy-bridge/vue2';

Vue.use(VueRouter);
const flags = Vue.observable({ runScripts: true });
const routeComponent = {
  render(h) {
    return h(Legacy, { props: { executeScripts: flags.runScripts } });
  },
};
const router = new VueRouter({
  mode: { '?hash': 'hash', '?base': 'history' }[location.search] ?? 'abstract',
  base: location.search === '?base' ? '/admin/' : '/',
  routes: ['/', '/legacy/:name'].map((path) => ({ path, component: routeComponent })),
});
window.changePage = (path) => router.push(path);
window.disableScripts = () => { flags.runScripts = false; };
window.events = [];

await router.push('/legacy/first?tag=a&tag=b');
new Vue({ router, render: (h) => h('router-view') }).$mount('#app');
