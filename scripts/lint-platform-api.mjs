// Platform API allowlist (MASTERPLAN section 9, contract G2). The core reaches the
// platform only through the Runtime seam; the browser runtime touches only the APIs
// inside the documented floor. Exits 1 and lists every violation.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const src = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'packages/tabula/src')

// Value references to globals declared by the DOM or web-worker libs, per file.
// Anything not listed fails. Types (`WindowProxy`, `AbortSignal` in annotations) are free.
const domGlobals = {
	// structuredClone and URL are pure functions inside the floor (Chrome 98): no IO, no state.
	'core.ts': ['AbortController', 'structuredClone', 'URL'],
	'index.ts': [],
	'testing.ts': [],
	'runtime.ts': ['window', 'document'],
	'memory.ts': ['AbortController', 'DOMException', 'MessageChannel', 'structuredClone', 'crypto'],
}
// Language globals that would bring back a wall clock or randomness (M1, D3).
const bannedEverywhere = new Set(['Date', 'Math.random', 'globalThis', 'eval', 'Function'])
const bannedExempt = { 'runtime.ts': new Set(['Date', 'globalThis']), 'memory.ts': new Set() }

// Member chains the browser runtime may read on the platform objects it holds.
const runtimeRoots = {
	g: [
		'navigator',
		'BroadcastChannel',
		'performance',
		'setTimeout',
		'clearTimeout',
		'crypto',
		'reportError',
		'console',
	],
	'g.navigator': ['locks'],
	'g.performance': ['now'],
	'g.crypto': ['randomUUID', 'getRandomValues'],
	'g.console': ['error'],
	win: ['open', 'location', 'addEventListener', 'removeEventListener'],
	'win.location': ['href'],
	doc: ['visibilityState', 'addEventListener', 'removeEventListener'],
	target: ['addEventListener', 'removeEventListener'],
	nativeLocks: ['request', 'query'],
	native: ['postMessage', 'close', 'onmessage'],
	Date: ['now'],
}

const files = Object.keys(domGlobals).map((f) => path.join(src, f))
const program = ts.createProgram(files, {
	target: ts.ScriptTarget.ES2022,
	module: ts.ModuleKind.ESNext,
	moduleResolution: ts.ModuleResolutionKind.Bundler,
	lib: ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
	types: [],
	strict: true,
	noEmit: true,
	skipLibCheck: true,
})
const checker = program.getTypeChecker()
const violations = []

const inType = (node) => {
	for (let n = node.parent; n; n = n.parent) {
		if (ts.isTypeNode(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n))
			return true
		if (ts.isStatement(n) || ts.isSourceFile(n)) return false
	}
	return false
}
const isDomLib = (decl) => /lib\.(dom|webworker)[.\w]*\.d\.ts$/.test(decl.getSourceFile().fileName)
const isGlobal = (sym) =>
	sym?.declarations?.length > 0 &&
	sym.declarations.every(
		(d) =>
			d.getSourceFile().isDeclarationFile && /typescript\/lib\//.test(d.getSourceFile().fileName),
	)
const chain = (node) => {
	if (ts.isIdentifier(node)) return node.text
	if (ts.isPropertyAccessExpression(node)) {
		const left = chain(node.expression)
		return left === null ? null : `${left}.${node.name.text}`
	}
	if (ts.isNonNullExpression(node) || ts.isParenthesizedExpression(node))
		return chain(node.expression)
	return null
}

for (const file of files) {
	const sf = program.getSourceFile(file)
	if (!sf) continue
	const base = path.basename(file)
	const allowed = new Set(domGlobals[base])
	const exempt = bannedExempt[base] ?? new Set()
	const report = (node, what) => {
		const { line } = sf.getLineAndCharacterOfPosition(node.getStart())
		violations.push(`${path.relative(root, file)}:${line + 1}: ${what}`)
	}
	const visit = (node) => {
		if (ts.isIdentifier(node) && !inType(node)) {
			const parent = node.parent
			const isName =
				(ts.isPropertyAccessExpression(parent) && parent.name === node) ||
				(ts.isPropertyAssignment(parent) && parent.name === node) ||
				(ts.isMethodDeclaration(parent) && parent.name === node) ||
				(ts.isPropertyDeclaration(parent) && parent.name === node)
			if (!isName) {
				const sym = checker.getSymbolAtLocation(node)
				if (isGlobal(sym)) {
					if (sym.declarations.some(isDomLib) && !allowed.has(node.text))
						report(node, `platform global \`${node.text}\` outside the Runtime seam`)
					if (bannedEverywhere.has(node.text) && !exempt.has(node.text))
						report(node, `banned global \`${node.text}\``)
				}
			}
		}
		if (ts.isPropertyAccessExpression(node)) {
			const full = chain(node)
			if (full === 'Math.random') report(node, 'banned `Math.random`')
			if (base === 'runtime.ts' && full !== null) {
				const left = full.slice(0, full.lastIndexOf('.'))
				const name = node.name.text
				if (left in runtimeRoots && !runtimeRoots[left].includes(name))
					report(node, `\`${full}\` is not in the browser runtime allowlist`)
			}
		}
		ts.forEachChild(node, visit)
	}
	visit(sf)
}

if (violations.length) {
	console.error(violations.join('\n'))
	console.error(`platform API lint: ${violations.length} violation(s)`)
	process.exit(1)
}
console.log(`platform API lint: ${files.length} files, no violations`)
