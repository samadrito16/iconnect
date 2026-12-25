import { createRoot } from 'react-dom/client'
import App from './App'
import { applyTheme, loadSettings } from './settings'
import './styles.css'

applyTheme(loadSettings().theme)

createRoot(document.getElementById('root')!).render(<App />)
