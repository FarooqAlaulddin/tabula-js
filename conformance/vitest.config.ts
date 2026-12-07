import { defineConfig } from 'vitest/config'

export default defineConfig({
	test: {
		environment: 'node',
		include: ['conformance/memory.test.ts'],
		testTimeout: 30_000,
	},
})
