import { useEffect } from 'react'
import { Header } from './components/Header'
import { BookshelfView } from './components/BookshelfView'
import { Workbench } from './components/Workbench'
import { SettingsView } from './components/SettingsView'
import { PlotTimelineView } from './components/PlotTimelineView'
import { SceneCard } from './components/SceneCard'
import { DialogHost } from './components/DialogHost'
import { AiReviewPanelHost } from './components/AiReviewPanel'
import { AiSettingsDialogHost } from './components/AiSettingsDialog'
import { ProjectBar } from './components/ProjectBar'
import { ReadOnlyGuard } from './components/ReadOnlyGuard'
import { StartupScreen } from './components/StartupScreen'
import { useStore } from './store/useStore'
import { initFileSave } from './lib/libraryFile'
import { projectFileName, useProjectSnapshot } from './lib/project'

export default function App() {
  const project = useProjectSnapshot()
  if (project.bootPending) {
    return (
      <StartupScreen
        fileName={project.recentPath ? projectFileName(project.recentPath) : null}
      />
    )
  }
  return <AppShell />
}

function AppShell() {
  const view = useStore((state) => state.view)
  const source = useStore((state) => state.source)

  useEffect(() => {
    void initFileSave()
  }, [])

  return (
    <div
      className={`app${source === 'sqlite-readonly' ? ' app-readonly' : ''}`}
      data-source={source}
    >
      <Header />
      <ProjectBar />
      <main className="main">
        {view === 'shelf' && <BookshelfView />}
        {view === 'timeline' && <PlotTimelineView />}
        {view === 'workbench' && <Workbench />}
        {view === 'settings' && <SettingsView />}
      </main>
      <SceneCard />
      <AiReviewPanelHost />
      <AiSettingsDialogHost />
      <ReadOnlyGuard />
      <DialogHost />
    </div>
  )
}