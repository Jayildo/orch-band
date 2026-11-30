export type Child = {
  id: string
  name: string
  title: string
  isRunning: boolean
  prNumber?: number
  prState?: string
}

export type Board = {
  children: Child[]
  error?: string
  at: number
}

export type Detail = {
  id: string
  name: string
  facts: string[]
  lastReport: string
  error?: string
  at: number
}

declare module 'claude-code' {
  interface PluginState {
    'orch-band': {
      board: Board | null
      isHidden: boolean
      selected: string | null
      detail: Detail | null
    }
  }
}
