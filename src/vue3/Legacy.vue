<template>
  <div :aria-busy="state.loading">
    <p v-if="state.loading" role="status">Loading…</p>
    <p v-if="state.error" role="alert">{{ state.error }}</p>
    <div ref="container" class="legacy-content" @click="navigate"></div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { createLegacyPage, interceptLegacyLink } from '../shared/legacyPage';

defineOptions({ name: 'Legacy' });
const props = defineProps<{ executeScripts?: boolean }>();
const router = useRouter();
const route = useRoute();
const container = ref<HTMLDivElement | null>(null);
const state = reactive({ loading: false, error: '' });
let disposePage: (() => void) | undefined;

onMounted(() => {
  if (!container.value) return;
  const page = createLegacyPage(container.value, state);
  const stopLoading = watch(
    [() => route.fullPath.split('#', 1)[0], () => props.executeScripts],
    ([, executeScripts]) => {
      void page.load(router.options.history.base, route.path, route.query, executeScripts);
    },
    { immediate: true },
  );
  disposePage = () => {
    stopLoading();
    page.clear();
  };
});

onBeforeUnmount(() => disposePage?.());

function navigate(event: MouseEvent) {
  interceptLegacyLink(event, router.options.history.base, (path) => {
    if (router.resolve(path).fullPath !== route.fullPath) void router.push(path);
  });
}
</script>
