import { defineConfig } from 'vite'

export default defineConfig({
  // 相对路径：dist 放在任意子目录都能跑，双击 dist/index.html 也能打开。
  // 换成固定路径部署（比如 GitHub Pages 的 /formatter/）时再改这里。
  base: './',

  build: {
    outDir: 'dist',
    // 这个工具的意义就在于「一个页面、无依赖」，没必要拆包
    assetsInlineLimit: 0,
  },

  test: {
    // 树形视图与应用层的用例需要 DOM
    environment: 'jsdom',
    include: ['tests/**/*.test.js'],
  },
})
