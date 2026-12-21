import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import manifest from './package.json';

export default defineConfig({
  plugins: [vue()],
  build: {
    lib: {
      entry: { vue2: './src/vue2/Legacy.js', vue3: './src/vue3/Legacy.vue' },
      formats: ['es'],
      fileName: (_, entry) => `${entry}.js`,
    },
    rollupOptions: {
      external: [...Object.keys(manifest.peerDependencies), ...Object.keys(manifest.dependencies)],
    },
  },
});
