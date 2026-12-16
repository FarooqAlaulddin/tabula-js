import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { baselineProblems } from './api-baseline-policy.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const baselineRoot = 'v1-milestone/api-baselines'

const listed = spawnSync('git', ['ls-files', '-z', '--', baselineRoot], {
	cwd: root,
	encoding: 'utf8',
})
if (listed.status !== 0) throw new Error(`git ls-files failed\n${listed.stderr}`)
const tracked = new Set(listed.stdout.split('\0').filter(Boolean))

const baselines = readdirSync(path.join(root, baselineRoot), { withFileTypes: true })
	.filter((entry) => entry.isDirectory())
	.map((entry) => {
		const dir = `${baselineRoot}/${entry.name}`
		const manifestPath = path.join(root, dir, 'manifest.json')
		const manifest = existsSync(manifestPath)
			? JSON.parse(readFileSync(manifestPath, 'utf8'))
			: null
		return { dir, manifest }
	})

const problems = baselineProblems(baselines, {
	tracked,
	read: (relative) => {
		const file = path.join(root, relative)
		return existsSync(file) ? readFileSync(file) : null
	},
})
if (problems.length > 0) {
	console.error(problems.join('\n'))
	process.exit(1)
}
console.log(JSON.stringify({ baselines: baselines.length, problems: 0 }))
