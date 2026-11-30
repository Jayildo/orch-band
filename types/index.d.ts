export type Phase = 'working' | 'waiting' | 'done' | 'idle'

export type Child = {
  id: string
  name: string
  title: string
  repo: string
  phase: Phase
  summary: string
  question: string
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
  link?: string
  facts: string[]
  lastReport: string
  error?: string
  at: number
}

declare module 'claude-code' {
  interface PluginState {
    'orch-band': {
      board: Shaped<Board | null>
      isHidden: boolean
      selected: string | null
      detail: Detail | null
      sent: string | null
    }
  }
}
