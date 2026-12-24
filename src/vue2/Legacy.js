import { createLegacyPage, interceptLegacyLink } from '../shared/legacyPage';

const pages = new WeakMap();

// Vue Router 4 marks hash history with '#' in its base, but Vue Router 3 does not.
function routerBase({ history, mode }) {
  return mode === 'hash' ? `${history.base}#` : history.base;
}

export default {
  name: 'Legacy',
  props: {
    executeScripts: Boolean,
  },
  data() {
    return { loading: false, error: '' };
  },
  computed: {
    legacyPage() {
      // A string, because Vue 2 watchers always fire for a new array.
      return `${this.executeScripts} ${this.$route.fullPath.split('#', 1)[0]}`;
    },
  },
  watch: {
    legacyPage: 'loadLegacyPage',
  },
  mounted() {
    pages.set(this, createLegacyPage(this.$refs.container, this));
    this.loadLegacyPage();
  },
  beforeDestroy() {
    pages.get(this)?.clear();
    pages.delete(this);
  },
  methods: {
    loadLegacyPage() {
      const { path, query } = this.$route;
      return pages.get(this)?.load(routerBase(this.$router), path, query, this.executeScripts);
    },
    navigate(event) {
      const router = this.$router;
      interceptLegacyLink(event, routerBase(router), (path) => {
        if (router.resolve(path).route.fullPath !== this.$route.fullPath) router.push(path);
      });
    },
  },
  render(h) {
    return h('div', { attrs: { 'aria-busy': String(this.loading) } }, [
      this.loading ? h('p', { attrs: { role: 'status' } }, 'Loading…') : null,
      this.error ? h('p', { attrs: { role: 'alert' } }, this.error) : null,
      h('div', { ref: 'container', class: 'legacy-content', on: { click: this.navigate } }),
    ]);
  },
};
