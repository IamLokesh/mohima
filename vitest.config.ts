import { defineConfig } from 'vitest/config'

// Keep these checks isolated when the release tree is staged in another workspace.
export default defineConfig({
  test: {include:['apps/**/*.check.ts','packages/**/*.check.ts'],environment:'node',api:false,browser:{enabled:false}}
})
