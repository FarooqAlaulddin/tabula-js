/**
 * SharedCanvas — one editor publishes a scene to read-only mirrors.
 *
 * The <Excalidraw> component is used AS-IS, zero modifications.
 * Only the tab that owns the "canvas" role publishes the scene, so one writer
 * feeds the read-only mirrors over the Tabula channel.
 */
import { Excalidraw } from '@excalidraw/excalidraw'
import '@excalidraw/excalidraw/index.css'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { store } from './workspace'

export function SharedCanvas({ editable = false }: { editable?: boolean }) {
	const [api, setApi] = useState<any>(null)
	const [initialElements, setInitialElements] = useState<unknown[] | null>(null)
	const [ready, setReady] = useState(false)

	// Suppresses onChange fired by updateScene (remote apply)
	const isApplyingRemote = useRef(false)

	// Wait for Tabula, then ask the other tabs for the current drawing
	useEffect(() => {
		let cancelled = false
		store.sync().then(() => {
			if (cancelled) return
			const existing = store.get('elements')
			if (existing) setInitialElements(existing)
			setReady(true)
		})
		return () => {
			cancelled = true
		}
	}, [])

	// Debounced sync: local drawing changes -> the other tabs
	const syncToTabula = useMemo(() => {
		let timer: ReturnType<typeof setTimeout>
		const sync = (elements: unknown[]) => {
			clearTimeout(timer)
			timer = setTimeout(() => {
				store.set('elements', elements)
			}, 300)
		}
		sync.cancel = () => clearTimeout(timer)
		return sync
	}, [])

	// Excalidraw onChange → debounced sync to Tabula
	const handleChange = useCallback(
		(elements: readonly any[]) => {
			if (!editable || isApplyingRemote.current) return
			syncToTabula([...elements])
		},
		[editable, syncToTabula],
	)

	// Listen for scenes from the editing tab -> update the Excalidraw canvas
	useEffect(() => {
		if (!api) return

		const unsub = store.on('elements', (value: unknown) => {
			const elements = value as unknown[] | undefined
			// A change this tab made itself is not an update to apply (editors keep their own scene)
			if (!elements || editable) return

			// Cancel any pending local sync to avoid overwriting remote data
			syncToTabula.cancel()

			isApplyingRemote.current = true
			api.updateScene({ elements })
			setTimeout(() => {
				isApplyingRemote.current = false
			}, 100)
		})
		return unsub
	}, [api, editable, syncToTabula])

	if (!ready) {
		return (
			<div
				style={{
					display: 'flex',
					alignItems: 'center',
					justifyContent: 'center',
					height: '100%',
					color: '#888',
					fontSize: 14,
				}}
			>
				Connecting to other tabs...
			</div>
		)
	}

	return (
		<Excalidraw
			excalidrawAPI={(ref: any) => setApi(ref)}
			initialData={initialElements ? { elements: initialElements as any } : undefined}
			onChange={handleChange}
			theme={store.get('theme') ?? 'light'}
			viewModeEnabled={!editable}
		/>
	)
}
