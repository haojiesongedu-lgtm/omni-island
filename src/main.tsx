import { createRoot } from 'react-dom/client'
import { App } from './App'
import { SettingsWindow } from './SettingsWindow'
import './style.css'

const root = document.getElementById('root')
if (!root) throw new Error('Missing app root')
const view = new URLSearchParams(window.location.search).get('view')
createRoot(root).render(view === 'settings' ? <SettingsWindow /> : <App />)
