import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Board, Child, Detail } from '../types'

const board = atom({ plugin: 'orch-band', key: 'board' } as const, null)
const isHidden = atom({ plugin: 'orch-band', key: 'isHidden' } as const, false)
const selected = atom({ plugin: 'orch-band', key: 'selected' } as const, null)
const detail = atom({ plugin: 'orch-band', key: 'detail' } as const, null)

const POLL_MS = 30_000
const PANE = 'orch-detail'
const SERVER = 'ccd_session_mgmt'

// list_sessions 결과(JSON 텍스트)를 띠에 필요한 필드만 남겨 읽는다.
export function parseSessions(text: string): Child[] {
  const rows = JSON.parse(text)
  if (!Array.isArray(rows)) return []
  return rows
    .filter((r: any) => r && typeof r.sessionId === 'string' && !r.isArchived)
    .map((r: any) => ({
      id: r.sessionId,
      name: typeof r.name === 'string' ? r.name : String(r.title ?? r.sessionId),
      title: String(r.title ?? ''),
      isRunning: r.isRunning === true,
      prNumber: typeof r.prNumber === 'number' ? r.prNumber : undefined,
      prState: typeof r.prState === 'string' ? r.prState : undefined,
    }))
}

// list_events 평문에서 마지막 assistant 본문(도구 호출 줄이 아닌 것)을 꺼낸다.
export function lastAssistantText(text: string): string {
  const blocks = text.split(/\n(?=\[(?:assistant|user|result)\])/)
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i] ?? ''
    if (!b.startsWith('[assistant]')) continue
    const body = b.slice('[assistant]'.length).trim()
    if (body === '' || body.startsWith('(called')) continue
    return body
  }
  return ''
}

function textOf(res: { content: any[] }): string {
  return res.content.map((c: any) => (c.type === 'text' ? c.text : '')).join('')
}

function when(iso: unknown): string {
  return typeof iso === 'string' ? iso.replace('T', ' ').slice(0, 16) + ' UTC' : '-'
}

let busy = false

async function refresh($: EngineInterface): Promise<void> {
  if (busy) return
  busy = true
  try {
    const at = await $.clock.now()
    let snapshot: Board
    try {
      const res = await $.mcp.call(SERVER, 'list_sessions', { linked: true })
      const text = textOf(res)
      snapshot = res.isError
        ? { children: [], error: text.slice(0, 80) || '조회 실패', at }
        : { children: parseSessions(text), at }
    } catch (err) {
      snapshot = { children: [], error: String(err).slice(0, 80), at }
    }
    await update($, board, () => snapshot)
  } finally {
    busy = false
  }
  const id = await read($, selected)
  if (id !== null) await loadDetail($, id)
}

async function loadDetail($: EngineInterface, id: string): Promise<void> {
  const at = await $.clock.now()
  let d: Detail
  try {
    const [info, events] = await Promise.all([
      $.mcp.call(SERVER, 'get_session', { session_id: id }),
      $.mcp.call(SERVER, 'list_events', { session_id: id, limit: 12 }),
    ])
    const s = info.isError ? {} : JSON.parse(textOf(info))
    const facts = [
      `상태: ${s.isRunning ? '작업 중' : '대기'}`,
      `폴더: ${s.cwd ?? '-'}`,
      `모델: ${s.model ?? '-'}${s.effort ? ` · ${s.effort}` : ''}${s.permissionMode ? ` · ${s.permissionMode}` : ''}`,
      s.prNumber !== undefined ? `PR: #${s.prNumber} ${s.prState ?? ''}` : 'PR: 없음',
      `마지막 활동: ${when(s.lastActivityAt)}`,
    ]
    const report = events.isError ? '' : lastAssistantText(textOf(events))
    d = {
      id,
      name: String(s.name ?? s.title ?? id),
      facts,
      lastReport: report === '' ? '(최근 12개 메시지 안에 보고문이 없습니다)' : report.slice(0, 3000),
      at,
    }
  } catch (err) {
    d = { id, name: id, facts: [], lastReport: '', error: String(err).slice(0, 120), at }
  }
  await update($, detail, () => d)
}

async function select($: EngineInterface, c: Child): Promise<void> {
  await update($, selected, () => c.id)
  await update($, detail, () => null)
  await $.ui.open({ id: PANE, title: `세션: ${c.name}` })
  await loadDetail($, c.id)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    $.command.register({ name: 'orch', description: '오케스트레이터 띠 다시 표시' })
    const result = await next(e)
    void refresh($)
    $.clock.every(POLL_MS, () => refresh($))
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    void refresh($)
    return result
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const b = await read($, board)
    if (e.props.hasSurvey || b === null || (await read($, isHidden))) {
      return next(e)
    }

    const { Box, Button, Text } = $.ui.resolve(e)

    if (b.error !== undefined) {
      return (
        <Box>
          <Text dimColor>오케스트레이터: 세션 상태를 못 읽었습니다 ({b.error})</Text>
        </Box>
      )
    }
    if (b.children.length === 0) {
      return next(e)
    }

    const working = b.children.filter(c => c.isRunning).length
    const sel = await read($, selected)

    return (
      <Box flexDirection="column" rowGap={1}>
        <Box justifyContent="space-between">
          <Text bold>
            하위 세션 {b.children.length}개 · 작업 중 {working}
          </Text>
          <Box columnGap={1}>
            <Button key="refresh" label="↻ 새로고침" plain dimColor onPress={() => refresh($)} />
            <Button
              key="hide"
              label="숨기기"
              plain
              dimColor
              onPress={() => update($, isHidden, () => true)}
            />
          </Box>
        </Box>
        {b.children.map(c => (
          <Box key={`row-${c.id}`} columnGap={1} alignItems="center">
            <Text color={c.isRunning ? 'green' : undefined} dimColor={!c.isRunning}>
              {c.isRunning ? '● 작업 중' : '○ 대기  '}
            </Text>
            <Button
              key={`open-${c.id}`}
              label={sel === c.id ? `▸ ${c.name}` : c.name}
              onPress={() => select($, c)}
            />
            <Text dimColor={!c.isRunning}>
              {c.title}
              {c.prNumber !== undefined ? ` · PR #${c.prNumber} ${c.prState ?? ''}` : ''}
            </Text>
          </Box>
        ))}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const d = await read($, detail)

    if (d === null) {
      return (
        <Box>
          <Text dimColor>불러오는 중…</Text>
        </Box>
      )
    }
    if (d.error !== undefined) {
      return (
        <Box>
          <Text dimColor>세부 내용을 못 읽었습니다 ({d.error})</Text>
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Text bold>{d.name}</Text>
        {d.facts.map((f, i) => (
          <Text key={`f${i}`} dimColor>
            {f}
          </Text>
        ))}
        <Text> </Text>
        <Text bold>마지막 보고</Text>
        <Text wrap="wrap">{d.lastReport}</Text>
      </Box>
    )
  })

  on('command.run', { command: 'orch' }, async ($, e, next) => {
    await update($, isHidden, () => false)
    await refresh($)
    return { text: '오케스트레이터 띠를 다시 표시했습니다.' }
  })
}
