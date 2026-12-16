import { createHash } from 'node:crypto'

// Every declaration file a baseline manifest lists must be tracked by git and match
// the manifest's sha256. `git diff` and `git status` do not report ignored files, so
// without this check a baseline's declarations can stay out of git while api:check
// passes.
export function baselineProblems(baselines, { tracked, read }) {
	const problems = []
	for (const { dir, manifest } of baselines) {
		if (!Array.isArray(manifest?.declarations) || manifest.declarations.length === 0) {
			problems.push(`${dir}/manifest.json: lists no declarations`)
			continue
		}
		for (const { file, sha256 } of manifest.declarations) {
			const relative = `${dir}/${file}`
			if (!tracked.has(relative)) problems.push(`${relative}: not tracked by git`)
			const source = read(relative)
			if (source === null) {
				problems.push(`${relative}: missing`)
				continue
			}
			const actual = createHash('sha256').update(source).digest('hex')
			if (actual !== sha256)
				problems.push(`${relative}: sha256 ${actual} does not match manifest ${sha256}`)
		}
	}
	return problems
}
