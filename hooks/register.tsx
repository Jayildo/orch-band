import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Board, Child, Detail, Phase } from '../types'

// 필드가 바뀌면 shape 태그를 올린다: 예전 판이 저장한 값을 버린다.
const board = atom({ plugin: 'orch-band', key: 'board' } as const, null, { shape: 'board-2' })
const isHidden = atom({ plugin: 'orch-band', key: 'isHidden' } as const, false)
const selected = atom({ plugin: 'orch-band', key: 'selected' } as const, null)
const detail = atom({ plugin: 'orch-band', key: 'detail' } as const, null)
const sent = atom({ plugin: 'orch-band', key: 'sent' } as const, null)

const POLL_MS = 30_000
const PANE = 'orch-detail'
const SERVER = 'ccd_session_mgmt'
const EVENTS = 12

type Row = Omit<Child, 'phase' | 'summary' | 'question'> & { isRunning: boolean }

// list_sessions 결과(JSON 텍스트)를 띠에 필요한 필드만 남겨 읽는다.
export function parseSessions(text: string): Row[] {
  const rows = JSON.parse(text)
  if (!Array.isArray(rows)) return []
  return rows
    .filter((r: any) => r && typeof r.sessionId === 'string' && !r.isArchived)
    .map((r: any) => ({
      id: r.sessionId,
      name: typeof r.name === 'string' ? r.name : String(r.title ?? r.sessionId),
      title: String(r.title ?? ''),
      repo: repoOf(r.cwd),
      isRunning: r.isRunning === true,
      prNumber: typeof r.prNumber === 'number' ? r.prNumber : undefined,
      prState: typeof r.prState === 'string' ? r.prState : undefined,
    }))
}

export function repoOf(cwd: unknown): string {
  if (typeof cwd !== 'string' || cwd === '') return '-'
  const parts = cwd.split(/[\\/]+/).filter(p => p !== '')
  return parts[parts.length - 1] ?? '-'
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

function plain(s: string): string {
  return s
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(#+|>|[-*]\s)\s*/, '')
    .replace(/[*`|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

// 보고문 첫 문장을 한 줄 요약으로 쓴다.
export function summaryOf(report: string, fallback: string): string {
  const firstLine = report.split('\n').map(plain).find(l => l !== '') ?? ''
  const sentence = (firstLine.match(/^.*?[.?!](?=\s|$)/)?.[0] ?? firstLine).trim()
  const s = sentence === '' ? fallback : sentence
  return s.length > 70 ? s.slice(0, 69) + '…' : s
}

// 사용자의 지시(머지·승인)를 기다린다는 뜻의 문구.
const AWAITING =
  /머지(는|와)?\s?(하지 않|안\s?(했|함|한))|머지[^.\n]{0,20}(승인|기다)|승인(이)?\s?필요|승인을\s?기다|직접 승인|답(을|변을)?\s?기다/

// 멈춘 세션이 사용자 답을 기다리는지 본다: 보고문 끝부분의 물음표 줄,
// 없으면 머지·승인을 기다린다는 줄. 해당 줄을 질문으로 돌려준다.
export function questionOf(report: string): string {
  const tail = report.slice(-700).split('\n').map(plain).filter(l => l !== '')
  const asked = tail.filter(l => l.includes('?'))
  if (asked.length > 0) return asked[asked.length - 1] ?? ''
  const all = report.split('\n').map(plain).filter(l => l !== '')
  const waiting = all.filter(l => AWAITING.test(l))
  return waiting[0] ?? ''
}

export function phaseOf(isRunning: boolean, question: string): Phase {
  if (isRunning) return 'working'
  return question !== '' ? 'waiting' : 'idle'
}

function textOf(res: { content: any[] }): string {
  return res.content.map((c: any) => (c.type === 'text' ? c.text : '')).join('')
}

function when(iso: unknown): string {
  return typeof iso === 'string' ? iso.replace('T', ' ').slice(0, 16) + ' UTC' : '-'
}

async function reportOf($: EngineInterface, id: string): Promise<string> {
  try {
    const res = await $.mcp.call(SERVER, 'list_events', { session_id: id, limit: EVENTS })
    return res.isError ? '' : lastAssistantText(textOf(res))
  } catch {
    return ''
  }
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
      if (res.isError) {
        snapshot = { children: [], error: text.slice(0, 80) || '조회 실패', at }
      } else {
        const rows = parseSessions(text)
        const reports = await Promise.all(rows.map(r => reportOf($, r.id)))
        const children: Child[] = rows.map((r, i) => {
          const report = reports[i] ?? ''
          const question = r.isRunning ? '' : questionOf(report)
          const { isRunning, ...rest } = r
          return {
            ...rest,
            phase: phaseOf(isRunning, question),
            summary: summaryOf(report, r.title),
            question,
          }
        })
        snapshot = { children, at }
      }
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
    const [info, report] = await Promise.all([
      $.mcp.call(SERVER, 'get_session', { session_id: id }),
      reportOf($, id),
    ])
    const s = info.isError ? {} : JSON.parse(textOf(info))
    const facts = [
      `폴더: ${s.cwd ?? '-'}`,
      `모델: ${s.model ?? '-'}${s.effort ? ` · ${s.effort}` : ''}${s.permissionMode ? ` · ${s.permissionMode}` : ''}`,
      s.prNumber !== undefined ? `PR: #${s.prNumber} ${s.prState ?? ''}` : 'PR: 없음',
      `마지막 활동: ${when(s.lastActivityAt)}`,
    ]
    d = {
      id,
      name: String(s.name ?? s.title ?? id),
      facts,
      lastReport: report === '' ? `(최근 ${EVENTS}개 메시지 안에 보고문이 없습니다)` : report.slice(0, 3000),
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
  await update($, sent, () => null)
  await $.ui.open({ id: PANE, title: `${c.name} / ${c.repo}` })
  await loadDetail($, c.id)
}

async function reply($: EngineInterface, id: string, text: string): Promise<void> {
  const body = text.trim()
  if (body === '') return
  // 앱의 세션 메시지 경로: 멈춘 세션에도 닿고, 바쁜 세션이면 대기열에 넣는다.
  // ($.session.send 는 지금 실행 중인 프로세스에만 닿아 대기 세션에 실패했다.)
  let note: string
  try {
    const res = await $.mcp.call(SERVER, 'send_message', {
      session_id: id,
      message: `[오케스트레이터 띠에서 사용자가 직접 입력한 답장]\n${body}`,
    })
    const text = textOf(res)
    const delivery = text.match(/delivery:\s*(\w+)/)?.[1]
    note = res.isError
      ? `못 보냈습니다: ${text.slice(0, 100)}`
      : delivery === 'queued'
        ? `대기열에 넣었습니다(그 세션의 현재 작업이 끝나면 전달): ${body.slice(0, 40)}`
        : `보냈습니다: ${body.slice(0, 60)}`
  } catch (err) {
    note = `못 보냈습니다: ${String(err).slice(0, 100)}`
  }
  await update($, sent, () => note)
  $.ui.toast(note)
}

const PHASE_LABEL: Record<Phase, string> = {
  working: '● 작업 중',
  waiting: '◆ 답변 대기',
  idle: '○ 대기    ',
}
const PHASE_COLOR: Record<Phase, string | undefined> = {
  working: 'green',
  waiting: 'yellow',
  idle: undefined,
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

    const count = (p: Phase) => b.children.filter(c => c.phase === p).length
    const order: Record<Phase, number> = { waiting: 0, working: 1, idle: 2 }
    const rows = [...b.children].sort((x, y) => order[x.phase] - order[y.phase])
    const sel = await read($, selected)

    return (
      <Box flexDirection="column" rowGap={1}>
        <Box justifyContent="space-between" flexWrap="nowrap" columnGap={1}>
          <Box flexShrink={1} minWidth={0}>
            <Text bold wrap="truncate-end">
              하위 세션 {b.children.length}개 · 작업 중 {count('working')} · 답변 대기{' '}
              {count('waiting')}
            </Text>
          </Box>
          <Box columnGap={1} flexShrink={0}>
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
        {rows.map(c => (
          <Box key={`row-${c.id}`} columnGap={1} alignItems="center" flexWrap="nowrap">
            <Box flexShrink={0} columnGap={1} alignItems="center" flexWrap="nowrap">
              <Text
                wrap="truncate-end"
                color={PHASE_COLOR[c.phase]}
                dimColor={c.phase === 'idle'}
                bold={c.phase === 'waiting'}
              >
                {PHASE_LABEL[c.phase].trimEnd()}
              </Text>
              <Button
                key={`open-${c.id}`}
                label={sel === c.id ? `▸ ${c.name}` : c.name}
                onPress={() => select($, c)}
              />
              <Text wrap="truncate-end" dimColor>
                / {c.repo}
              </Text>
            </Box>
            <Box flexGrow={1} flexShrink={1} minWidth={0}>
              <Text wrap="truncate-end" dimColor={c.phase === 'idle'}>
                {c.phase === 'waiting' && c.question !== '' ? c.question : c.summary}
              </Text>
            </Box>
          </Box>
        ))}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Input, Text } = $.ui.resolve(e)
    const d = await read($, detail)
    const b = await read($, board)
    const id = await read($, selected)
    const c = b?.children.find(x => x.id === id)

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

    const note = await read($, sent)

    return (
      <Box flexDirection="column">
        <Text bold>
          {d.name} / {c?.repo ?? '-'}
        </Text>
        <Text color={c ? PHASE_COLOR[c.phase] : undefined}>
          {c ? PHASE_LABEL[c.phase].trim() : '-'}
        </Text>
        {d.facts.map((f, i) => (
          <Text key={`f${i}`} dimColor>
            {f}
          </Text>
        ))}
        {c?.phase === 'waiting' && (
          <Box flexDirection="column" marginTop={1}>
            <Text bold color="yellow">
              답변을 기다리는 질문
            </Text>
            <Text wrap="wrap">{c.question}</Text>
            <Input
              key={`reply-${d.id}`}
              label="답장 "
              placeholder="예: 머지해"
              submitLabel="보내기"
              onSubmit={value => reply($, d.id, value)}
            />
            <Text dimColor wrap="wrap">
              운영 DB 변경처럼 되돌리기 어려운 작업은 그 세션에 직접 승인해야 진행됩니다.
            </Text>
            {note !== null && <Text dimColor>{note}</Text>}
          </Box>
        )}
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
