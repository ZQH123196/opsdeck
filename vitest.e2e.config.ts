import { defineConfig } from 'vitest/config'

// 端到端测试会操作真实站点，只在本机授权后手动运行。
// 授权闸门见 e2e/README.md 与 e2e/gate.ts。
export default defineConfig({
  test: {
    include: ['e2e/**/*.e2e.test.ts'],
    fileParallelism: false,
    testTimeout: 45 * 60 * 1000,
    hookTimeout: 10 * 60 * 1000,
    reporters: ['verbose'],
  },
})
