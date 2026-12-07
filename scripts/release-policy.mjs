const SEMVER =
	/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

export function parseVersion(version) {
	const match = SEMVER.exec(version)
	if (!match) throw new Error(`invalid release version: ${version}`)
	return {
		major: Number(match[1]),
		minor: Number(match[2]),
		patch: Number(match[3]),
		prerelease: match[4] ?? null,
	}
}

export function requiredDistTag(version) {
	const parsed = parseVersion(version)
	return parsed.major < 1 || parsed.prerelease ? 'next' : 'latest'
}

export function assertDistTag(version, distTag) {
	const required = requiredDistTag(version)
	if (distTag !== required) {
		throw new Error(`${version} must publish with the ${required} dist-tag, not ${distTag}`)
	}
}

export function validateReleaseManifest(manifest, expected) {
	if (manifest.schemaVersion !== 1) throw new Error('unsupported release manifest schema')
	if (manifest.package.name !== expected.name || manifest.package.version !== expected.version) {
		throw new Error('release manifest package identity does not match package.json')
	}
	if (manifest.distTag !== expected.distTag) throw new Error('release manifest dist-tag changed')
	if (manifest.access !== 'public' || manifest.provenance !== true) {
		throw new Error('release manifest must require public access and provenance')
	}
	assertDistTag(manifest.package.version, manifest.distTag)
}

// Classifies the result of `npm view <name>@<version> version`.
// Only a clean hit (exit 0, exact version echoed) means published, and only an
// explicit E404 means unpublished. Anything else (network, auth, registry 5xx)
// is unknown and must never be read as either state.
export function classifyPublishedState({ name, version, status, stdout = '', stderr = '' }) {
	if (status === 0 && stdout.trim() === version) return 'published'
	if (status !== 0 && /\bE404\b/.test(`${stdout}\n${stderr}`)) return 'unpublished'
	throw new Error(
		`cannot determine whether ${name}@${version} is published (npm view exit ${status}): ${`${stdout}\n${stderr}`.trim()}`,
	)
}

// Decides what the publish step of a release command must do.
// mode: 'dry-run' | 'publish'. Returns { action: 'run' | 'skip', reason }.
// Artifact verification is the caller's job and is never gated by this decision.
export function decidePublishAction({ mode, name, version, published }) {
	if (published !== 'published' && published !== 'unpublished') {
		throw new Error(`unknown published state for ${name}@${version}: ${published}`)
	}
	if (mode === 'publish') {
		if (published === 'published') {
			throw new Error(`${name}@${version} is already published to npm; refusing to publish`)
		}
		return { action: 'run', reason: `${name}@${version} is not yet published` }
	}
	if (mode === 'dry-run') {
		return published === 'published'
			? {
					action: 'skip',
					reason: `${name}@${version} is already published; npm publish --dry-run would refuse it`,
				}
			: { action: 'run', reason: `${name}@${version} is not yet published` }
	}
	throw new Error(`unknown release mode: ${mode}`)
}
