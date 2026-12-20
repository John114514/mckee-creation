import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { initProject } from './lib/project'
import './styles.css'
import './styles-v04.css'
import './styles-v05.css'
import './styles-v06.css'
import './styles-v07.css'
import './styles-v08.css'
import './styles-v09.css'
import './styles-v10.css'
import './styles-v11.css'
import './styles-v12.css'

initProject()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)