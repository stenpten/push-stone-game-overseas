import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'
import './lobby.css'
import './game-modes.css'
import './admin.css'

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
