import { createLegacyPage, interceptLegacyLink } from '../shared/legacyPage';

const pages = new WeakMap();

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
      return [this.$route.fullPath, this.executeScripts];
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
      return pages.get(this)?.load(path, query, this.executeScripts);
    },
    navigate(event) {
      const router = this.$router;
      interceptLegacyLink(event, router.history.base, (path) => {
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
