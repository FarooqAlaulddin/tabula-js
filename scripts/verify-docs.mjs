import { spawnSync } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { build } from 'esbuild'
import {
	compareSets,
	declarationExports,
	documentedExports,
	extractMarkdownLinks,
	extractVerifiedSamples,
	resolveLocalLink,
} from './docs-policy.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packageDir = path.join(root, 'packages/tabula')
const packageName = '@thinkly/tabula-js'
const tempRoot = await mkdtemp(path.join(tmpdir(), 'tabula-docs-gate-'))

// Two documentation sets. The default checks the 0.7 package README against a freshly
// packed 0.7 tarball. --legacy checks the 0.5 READMEs against the published 0.5.0
// artifact.
const legacy = process.argv.includes('--legacy')
const docSet = legacy
	? {
			tarball: path.join(root, 'compat/fixtures/0.5.0/package.tgz'),
			apiReadme: path.join(root, 'packages/tabula-legacy/README.md'),
			samples: [path.join(root, 'packages/tabula-legacy/README.md')],
		}
	: {
			tarball: null,
			apiReadme: path.join(packageDir, 'README.md'),
			samples: [path.join(packageDir, 'README.md'), path.join(root, 'docs/MIGRATION.md')],
		}

function run(command, args, options = {}) {
	const result = spawnSync(command, args, {
		cwd: options.cwd ?? root,
		encoding: 'utf8',
		stdio: options.capture ? 'pipe' : 'inherit',
		env: { ...process.env, CI: 'true', ...options.env },
	})
	if (result.error) throw result.error
	if (result.status !== 0) {
		throw new Error(
			`${command} ${args.join(' ')} failed\n${result.stdout ?? ''}\n${result.stderr ?? ''}`,
		)
	}
	return result.stdout ?? ''
}

async function markdownFiles(directory) {
	const files = []
	for (const entry of await readdir(directory, { withFileTypes: true })) {
		if (['.git', 'dist', 'node_modules', 'release-artifacts'].includes(entry.name)) continue
		const target = path.join(directory, entry.name)
		if (entry.isDirectory()) files.push(...(await markdownFiles(target)))
		else if (entry.isFile() && entry.name.endsWith('.md')) files.push(target)
	}
	return files
}

async function verifyLocalLinks(files) {
	let checked = 0
	for (const file of files) {
		const markdown = await readFile(file, 'utf8')
		for (const link of extractMarkdownLinks(markdown)) {
			const target = resolveLocalLink(file, link.destination)
			if (!target) continue
			checked += 1
			try {
				await access(target)
			} catch {
				const line = markdown.slice(0, link.index).split('\n').length
				throw new Error(
					`${path.relative(root, file)}:${line}: broken relative link ${link.destination}`,
				)
			}
		}
	}
	return checked
}

function packageArgument() {
	const index = process.argv.indexOf('--package')
	if (index === -1) return null
	if (!process.argv[index + 1]) throw new Error('--package requires a tarball path')
	return path.resolve(process.argv[index + 1])
}

async function buildTarball() {
	const supplied = packageArgument() ?? docSet.tarball
	if (supplied) {
		await access(supplied)
		return supplied
	}
	run('pnpm', ['--filter', packageName, 'build'])
	run('pnpm', ['pack', '--pack-destination', tempRoot], { cwd: packageDir })
	const tarball = (await readdir(tempRoot)).find((file) => file.endsWith('.tgz'))
	if (!tarball) throw new Error('package command did not produce a tarball')
	return path.join(tempRoot, tarball)
}

async function verifyCanonicalApi(readme, consumer) {
	const declarationDir = path.join(consumer, 'node_modules/@thinkly/tabula-js/dist')
	const mainDeclaration = await readFile(path.join(declarationDir, 'index.d.ts'), 'utf8')
	const testingDeclaration = await readFile(path.join(declarationDir, 'testing.d.ts'), 'utf8')
	compareSets(
		documentedExports(readme, 'main'),
		declarationExports(mainDeclaration),
		'main API documentation',
	)
	compareSets(
		documentedExports(readme, 'testing'),
		declarationExports(testingDeclaration),
		'testing API documentation',
	)
}

async function installConsumer(tarball) {
	const directory = path.join(tempRoot, 'consumer')
	await mkdir(directory)
	await writeFile(
		path.join(directory, 'package.json'),
		`${JSON.stringify({ name: 'tabula-doc-samples', private: true, type: 'module' }, null, 2)}\n`,
	)
	run(
		'npm',
		[
			'install',
			'--no-package-lock',
			'--ignore-scripts',
			'--no-audit',
			'--no-fund',
			tarball,
			'typescript@5.7.2',
			'react@19',
			'react-dom@19',
			'@types/react@19',
			'@types/react-dom@19',
		],
		{ cwd: directory },
	)
	return directory
}

async function compileSample(consumer, sample, index) {
	const directory = path.join(consumer, `sample-${index}`)
	await mkdir(directory)
	const extension = sample.language === 'tsx' ? 'tsx' : 'ts'
	const source = path.join(directory, `index.${extension}`)
	await writeFile(source, sample.body)
	await writeFile(
		path.join(directory, 'tsconfig.json'),
		`${JSON.stringify(
			{
				compilerOptions: {
					target: 'ES2022',
					module: 'ESNext',
					moduleResolution: 'Bundler',
					lib: ['ES2022', 'DOM', 'DOM.Iterable'],
					jsx: 'react-jsx',
					strict: true,
					noEmit: true,
					skipLibCheck: false,
				},
				include: [`index.${extension}`],
			},
			null,
			2,
		)}\n`,
	)
	run(path.join(consumer, 'node_modules/typescript/bin/tsc'), ['-p', 'tsconfig.json'], {
		capture: true,
		cwd: directory,
		env: { NODE_OPTIONS: '' },
	})
	return { directory, source }
}

// The API block of docs/CONTRACT-v2.md, as a module of ambient declarations, must
// compile against the packed declarations, and each type it names must be mutually
// assignable with the packed export of the same name: the contract cannot drift from
// the shipped types in either direction.
const CONTRACT_TYPES = [
	'Support',
	'Capabilities',
	'Status',
	'ListenOptions',
	'Owner',
	'Member<Meta>',
	'EndReason',
	'ClaimResult',
	'RoleHandle',
	'LeaderAbortReason',
	'LeaderRegistration',
	'OpenOptions',
	'WindowLike',
	'OpenResult',
	'TabulaError',
	'Tabula<Messages, Meta>',
]

async function verifyContract(consumer) {
	const markdown = await readFile(path.join(root, 'docs/CONTRACT-v2.md'), 'utf8')
	const block = markdown.match(/^```ts\n([\s\S]*?)^```$/m)?.[1]
	if (!block) throw new Error('docs/CONTRACT-v2.md has no ts API block')
	const declarations = block
		.replace(/^(function|class) /gm, 'export declare $1 ')
		.replace(/^(interface|type) /gm, 'export $1 ')
	const named = new Set(
		[...declarations.matchAll(/^export (?:declare )?\w+ (\w+)/gm)].map((m) => m[1]),
	)
	for (const entry of CONTRACT_TYPES) {
		if (!named.has(entry.split('<')[0])) throw new Error(`contract block lacks ${entry}`)
	}
	const checks = CONTRACT_TYPES.map(
		(entry) => `\tAssert<Same<C.${entry}, T.${entry}>>, // ${entry}`,
	)
	const check = `import type * as C from './contract'
import type * as T from '@thinkly/tabula-js'
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
type Assert<V extends true> = V
type Messages = { ping: { n: number }; note: string }
type Meta = { name: string }
type Factory<F> = F extends (options: infer O) => infer R ? [O, R] : never
export type Checks = [
${checks.join('\n')}
	Assert<Same<Factory<typeof C.createTabula<Messages, Meta>>, Factory<typeof T.createTabula<Messages, Meta>>>>,
	Assert<Same<C.TabulaError['code'], T.ErrorCode>>,
]
`
	const directory = path.join(consumer, 'contract-check')
	await mkdir(directory)
	await writeFile(path.join(directory, 'contract.ts'), declarations)
	await writeFile(path.join(directory, 'index.ts'), check)
	await writeFile(
		path.join(directory, 'tsconfig.json'),
		`${JSON.stringify(
			{
				compilerOptions: {
					target: 'ES2022',
					module: 'ESNext',
					moduleResolution: 'Bundler',
					lib: ['ES2022', 'DOM', 'DOM.Iterable'],
					strict: true,
					noEmit: true,
					skipLibCheck: false,
				},
				include: ['contract.ts', 'index.ts'],
			},
			null,
			2,
		)}\n`,
	)
	run(path.join(consumer, 'node_modules/typescript/bin/tsc'), ['-p', 'tsconfig.json'], {
		capture: true,
		cwd: directory,
		env: { NODE_OPTIONS: '' },
	})
	return CONTRACT_TYPES.length + 2
}

// Recipes are source that uses only the public API: each compiles, strict, against the
// packed declarations, with no path mapping to the package source.
const RECIPES = ['leader-connection.ts', 'version-skew.ts', 'logout-everywhere.ts']

async function verifyRecipes(consumer) {
	const directory = path.join(consumer, 'recipes')
	await mkdir(directory)
	for (const recipe of RECIPES) {
		const source = await readFile(path.join(root, 'docs/recipes', recipe), 'utf8')
		if (/from '(?!@thinkly\/tabula-js')/.test(source)) {
			throw new Error(`docs/recipes/${recipe} imports something other than the public package`)
		}
		await writeFile(path.join(directory, recipe), source)
	}
	await writeFile(
		path.join(directory, 'tsconfig.json'),
		`${JSON.stringify(
			{
				compilerOptions: {
					target: 'ES2022',
					module: 'ESNext',
					moduleResolution: 'Bundler',
					lib: ['ES2022', 'DOM', 'DOM.Iterable'],
					strict: true,
					noEmit: true,
					skipLibCheck: false,
				},
				include: RECIPES,
			},
			null,
			2,
		)}\n`,
	)
	run(path.join(consumer, 'node_modules/typescript/bin/tsc'), ['-p', 'tsconfig.json'], {
		capture: true,
		cwd: directory,
		env: { NODE_OPTIONS: '' },
	})
	return RECIPES.length
}

async function serveBundle(bundle, verify) {
	const server = createServer((request, response) => {
		if (request.url === '/bundle.js') {
			response.setHeader('content-type', 'text/javascript')
			response.end(bundle)
			return
		}
		response.setHeader('content-type', 'text/html')
		response.end(
			'<!doctype html><html><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>',
		)
	})
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
	const address = server.address()
	if (!address || typeof address === 'string') throw new Error('documentation server failed')
	const browser = await chromium.launch()
	try {
		const page = await browser.newPage()
		const failures = []
		page.on('pageerror', (error) => failures.push(error.message))
		await page.goto(`http://127.0.0.1:${address.port}/`)
		await page.waitForFunction(() => globalThis.__tabulaSampleDone === true)
		if (verify === 'react') await page.locator('button').waitFor({ state: 'visible' })
		if (failures.length) throw new Error(`browser sample failed: ${failures.join('; ')}`)
	} finally {
		await browser.close()
		await new Promise((resolve, reject) =>
			server.close((error) => (error ? reject(error) : resolve())),
		)
	}
}

async function executeBrowserSample(consumer, compiled, mode) {
	const result = await build({
		entryPoints: [compiled.source],
		bundle: true,
		format: 'esm',
		platform: 'browser',
		target: 'es2022',
		write: false,
		nodePaths: [path.join(consumer, 'node_modules')],
		footer: { js: 'globalThis.__tabulaSampleDone = true;' },
	})
	await serveBundle(result.outputFiles[0].contents, mode)
}

async function verifySamples(files, consumer) {
	const samples = []
	for (const file of files) {
		const markdown = await readFile(file, 'utf8')
		samples.push(...extractVerifiedSamples(markdown, path.relative(root, file)))
	}
	let browserCount = 0
	for (const [index, sample] of samples.entries()) {
		if (sample.mode === 'esm' || sample.mode === 'cjs') {
			const extension = sample.mode === 'esm' ? 'mjs' : 'cjs'
			const target = path.join(consumer, `sample-${index}.${extension}`)
			await writeFile(target, sample.body)
			run('node', [target], { capture: true, cwd: consumer })
			continue
		}
		const compiled = await compileSample(consumer, sample, index)
		if (sample.mode === 'browser' || sample.mode === 'react') {
			await executeBrowserSample(consumer, compiled, sample.mode)
			browserCount += 1
		}
	}
	return { browserCount, sampleCount: samples.length }
}

try {
	const files = await markdownFiles(root)
	const linkCount = await verifyLocalLinks(files)
	const tarball = await buildTarball()
	const consumer = await installConsumer(tarball)
	const packageReadme = await readFile(docSet.apiReadme, 'utf8')
	await verifyCanonicalApi(packageReadme, consumer)
	const result = await verifySamples(docSet.samples, consumer)
	const contractTypes = legacy ? 0 : await verifyContract(consumer)
	const recipes = legacy ? 0 : await verifyRecipes(consumer)
	console.log(
		JSON.stringify({
			browserSamples: result.browserCount,
			contractTypes,
			recipes,
			documentedPackage: packageName,
			docSet: legacy ? '0.5' : '0.7',
			markdownFiles: files.length,
			relativeLinks: linkCount,
			samples: result.sampleCount,
			tarball: path.basename(tarball),
		}),
	)
} finally {
	await rm(tempRoot, { recursive: true, force: true })
}
