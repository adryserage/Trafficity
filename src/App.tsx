import { useEffect } from 'react'
import { checkForUpdate } from './state/updater'
import { Inspector } from './ui/Inspector'
import { MapControls } from './ui/MapControls'
import { MapView } from './ui/MapView'
import { Report } from './ui/Report'
import { Sidebar } from './ui/Sidebar'
import { Timeline } from './ui/Timeline'

export default function App() {
  useEffect(() => {
    void checkForUpdate(false)
  }, [])
  return (
    <div className="app">
      <Sidebar />
      <main className="stage">
        <MapView />
        <Inspector />
        <div className="map-bottom">
          <MapControls />
          <Timeline />
        </div>
      </main>
      <Report />
    </div>
  )
}
