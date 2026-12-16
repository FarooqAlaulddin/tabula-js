import { useEffect, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { SharedCanvas } from './SharedCanvas'
import { store, tabs } from './workspace'
import './style.css'

const subscribeTheme = (onStoreChange: () => void) => store.on('theme', onStoreChange)
const getTheme = () => store.get('theme') ?? 'light'

function CanvasPage() {
	const [members, setMembers] = useState(() => tabs.members.list())
	const [editable, setEditable] = useState(false)
	const currentTheme = useSyncExternalStore(subscribeTheme, getTheme)
	const view = members?.find((member) => member.self)?.roles[0]

	useEffect(() => {
		// A claim is never speculative: the canvas is editable only after 'claimed'.
		const claiming = new AbortController()
		void tabs.roles.claim('canvas', { signal: claiming.signal }).then((result) => {
			if (result.status !== 'claimed') return
			setEditable(true)
			result.handle.signal.addEventListener('abort', () => setEditable(false), { once: true })
		})
		const unsubscribe = tabs.members.on('change', setMembers)
		setMembers(tabs.members.list())
		return () => {
			claiming.abort()
			unsubscribe()
		}
	}, [])

	return (
		<div className="canvas-fullscreen" data-theme={currentTheme}>
			<div className="canvas-topbar">
				<span className="canvas-topbar-text">
					{editable ? 'Exclusive canvas editor' : 'Read-only: canvas already claimed'} —{' '}
					{members?.length ?? 0} tab{members?.length !== 1 ? 's' : ''}
				</span>
				{view && (
					<span className="canvas-topbar-view">
						view: <strong>{view}</strong>
					</span>
				)}
			</div>
			<div className="canvas-body">
				<SharedCanvas editable={editable} />
			</div>
		</div>
	)
}

// biome-ignore lint/style/noNonNullAssertion: root element always exists
createRoot(document.getElementById('root')!).render(<CanvasPage />)
