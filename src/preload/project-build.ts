import { ipcRenderer } from 'electron'
import {
  PROJECT_BUILD_CHANNEL,
  PROJECT_BUILD_UPDATE_CHANNEL
} from '../../packages/contracts/src/project-build-channels'
import type { ProjectBuildApi } from '../../packages/contracts/src/project-build-api'
import type { BuildUpdate } from '../../packages/contracts/src/project-build'
export const projectBuildBridge: ProjectBuildApi = {
  projectBuild: (command) => ipcRenderer.invoke(PROJECT_BUILD_CHANNEL, command),
  onProjectBuildUpdate: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, update: BuildUpdate): void =>
      listener(update)
    ipcRenderer.on(PROJECT_BUILD_UPDATE_CHANNEL, receive)
    return () => {
      ipcRenderer.removeListener(PROJECT_BUILD_UPDATE_CHANNEL, receive)
    }
  }
}
