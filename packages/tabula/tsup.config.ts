import { defineConfig } from 'tsup'

// One JS build shares the core between both ESM entries through a chunk with a stable
// name (dist/core.js), so in ESM `instanceof TabulaError` holds across `.` and
// `./testing`. The CJS entries are self-contained.
// Declarations are built per entry so each .d.ts is self-contained: the API baseline
// and consumers read the whole public surface from index.d.ts and testing.d.ts.
const declarations = (entry: Record<string, string>) =>
	defineConfig({ entry, format: ['esm', 'cjs'], dts: { only: true }, clean: false })

export default defineConfig([
	{
		entry: { index: 'src/index.ts', testing: 'src/testing.ts' },
		format: ['esm', 'cjs'],
		dts: false,
		sourcemap: true,
		clean: false,
		treeshake: true,
		minify: false,
		esbuildOptions(options) {
			options.chunkNames = 'core'
		},
	},
	declarations({ index: 'src/index.ts' }),
	declarations({ testing: 'src/testing.ts' }),
])
