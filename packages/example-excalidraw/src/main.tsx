import { useEffect, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { SharedCanvas } from './SharedCanvas'
import { store, tabs } from './workspace'
import './style.css'

const subscribeTheme = (onStoreChange: () => void) => store.on('theme', onStoreChange)
const getTheme = () => store.get('theme') ?? 'light'
const expandCanvas = () => {
	// Called synchronously inside the click handler: browsers block popups otherwise.
	void tabs.roles.open('canvas', `${import.meta.env.BASE_URL}canvas.html`).then((result) => {
		if (result.status === 'blocked') console.error('the browser blocked the canvas popup')
	}, console.error)
}

function Dashboard() {
	const [members, setMembers] = useState(() => tabs.members.list())
	const currentTheme = useSyncExternalStore(subscribeTheme, getTheme)
	const self = members?.find((member) => member.self)
	const view = self?.roles[0]

	useEffect(() => {
		void store.sync()
		const unsubscribe = tabs.members.on('change', setMembers)
		setMembers(tabs.members.list())
		return unsubscribe
	}, [])

	const toggleTheme = () => {
		store.set('theme', currentTheme === 'light' ? 'dark' : 'light')
	}

	return (
		<div className="dashboard" data-theme={currentTheme}>
			<header className="header">
				<h1 className="logo">Excalidraw + Tabula</h1>
				<span className="tag">zero changes to Excalidraw</span>
				<div className="header-actions">
					<button className="btn" onClick={toggleTheme} type="button">
						{currentTheme === 'light' ? 'Dark' : 'Light'}
					</button>
					<button className="btn btn-primary" onClick={expandCanvas} type="button">
						Open Canvas Tab
					</button>
				</div>
			</header>

			<aside className="sidebar">
				<div className="sidebar-section">
					<h3>Connected Tabs</h3>
					<ul className="tab-list">
						{(members ?? []).map((tab) => (
							<li key={tab.epochId} className="tab-item">
								<span className={`tab-dot ${tab.visible === true ? 'visible' : ''}`} />
								<span className="tab-id">{tab.epochId.slice(0, 8)}</span>
								{tab.self && <span className="badge">you</span>}
								{tab.isLeader && <span className="badge badge-leader">leader</span>}
								{tab.roles.map((role) => (
									<span key={role} className="badge badge-view">
										{role}
									</span>
								))}
							</li>
						))}
					</ul>
				</div>

				<div className="sidebar-section">
					<h3>Core APIs</h3>
					<ul className="hooks-list">
						<li>
							<code>channel.send/on</code> — theme and scene
						</li>
						<li>
							<code>members.list</code> — tab list
						</li>
						<li>
							<code>Member.isLeader</code> — leader badge
						</li>
						<li>
							<code>Member.roles</code> — {view ? `"${view}"` : 'no role'}
						</li>
					</ul>
				</div>

				<div className="sidebar-section">
					<h3>How it works</h3>
					<p className="sidebar-text">
						The Excalidraw component is used <strong>as-is</strong> — no modifications. The app
						subscribes directly to Tabula and passes data as ordinary props.
					</p>
					<p className="sidebar-text">
						Click <strong>Open Canvas Tab</strong> to open the window that owns the canvas role.
						This dashboard remains a read-only mirror because only the role owner publishes the
						scene; scenes are never merged.
					</p>
				</div>
			</aside>

			<main className="canvas-area">
				<SharedCanvas editable={false} />
			</main>
		</div>
	)
}

// biome-ignore lint/style/noNonNullAssertion: root element always exists
createRoot(document.getElementById('root')!).render(<Dashboard />)
