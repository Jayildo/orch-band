import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Board, Child, Detail, Phase } from '../types'

// 필드가 바뀌면 shape 태그를 올린다: 예전 판이 저장한 값을 버린다.
const board = atom({ plugin: 'orch-band', key: 'board' } as const, null, { shape: 'board-3' })
const isHidden = atom({ plugin: 'orch-band', key: 'isHidden' } as const, false)
const selected = atom({ plugin: 'orch-band', key: 'selected' } as const, null)
const detail = atom({ plugin: 'orch-band', key: 'detail' } as const, null)
const sent = atom({ plugin: 'orch-band', key: 'sent' } as const, null)

const POLL_MS = 30_000
const PANE = 'orch-detail'
const SERVER = 'ccd_session_mgmt'
const EVENTS = 12

type Row = Omit<Child, 'phase' | 'summary' | 'question' | 'options' | 'appActions'> & {
  isRunning: boolean
  cwd: string
}

// 답 안 한 카드: 질문, 답 버튼 문구, 앱 버튼(commit·create_pr 등, 그 세션에서만 누를 수 있음).
export type Card = { question: string; options: string[]; appActions: string[] }

// 하위 세션 기록 파일(~/.claude/projects/<폴더>/<세션>.jsonl)의 끝부분만 읽는다.
const TAIL_BYTES = 512 * 1024

// 작업 폴더 경로를 기록 폴더 이름으로 바꾼다: 영문·숫자 말고는 모두 '-'.
export function projectDirName(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-')
}

function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((c: any) => (c?.type === 'text' && typeof c.text === 'string' ? c.text : '')).join('')
}

// 기록 끝부분에서, 사용자가 아직 답하지 않은 카드(wrap_up의 ask, 질문 대화창)를 찾는다.
// 마지막 사용자 입력 뒤에 질문 있는 카드가 있으면 그 카드, 질문 없는 wrap_up으로 끝났으면
// question이 ''인 카드(기다리는 것 없음), 카드 단서가 아예 없으면 null(보고문 문구로 짐작해야 함).
export function pendingCardOf(jsonl: string): Card | null {
  let pending: Card | null = null
  let askId = ''
  const labels = (xs: unknown, key: string): string[] =>
    Array.isArray(xs)
      ? xs.map((x: any) => (typeof x?.[key] === 'string' ? x[key].trim() : '')).filter(s => s !== '')
      : []
  for (const line of jsonl.split('\n')) {
    if (!line.startsWith('{')) continue
    let o: any
    try {
      o = JSON.parse(line)
    } catch {
      continue
    }
    const content = o?.message?.content
    if (o?.type === 'assistant' && Array.isArray(content)) {
      for (const c of content) {
        if (c?.type !== 'tool_use') continue
        if (c.name === 'mcp__ccd_turn__wrap_up') {
          const ask = typeof c.input?.ask === 'string' ? c.input.ask.trim() : ''
          const actions: any[] = ask !== '' && Array.isArray(c.input?.actions) ? c.input.actions : []
          // 답 버튼은 label만, 앱 버튼(commit 등)은 action 이름으로 따로 둔다.
          pending = {
            question: ask,
            options: labels(actions.filter(a => typeof a?.action !== 'string'), 'label'),
            appActions: labels(actions.filter(a => typeof a?.action === 'string'), 'action'),
          }
          askId = ''
        } else if (c.name === 'AskUserQuestion') {
          const q0 = c.input?.questions?.[0]
          const q = typeof q0?.question === 'string' ? q0.question.trim() : ''
          pending = {
            question: q !== '' ? q : '질문 대화창에 답해 주세요',
            options: labels(q0?.options, 'label'),
            appActions: [],
          }
          askId = typeof c.id === 'string' ? c.id : ''
        }
      }
    } else if (o?.type === 'user' && o.isMeta !== true) {
      if (Array.isArray(content) && content.some((c: any) => c?.type === 'tool_result')) {
        if (askId !== '' && content.some((c: any) => c?.tool_use_id === askId)) {
          pending = null
          askId = ''
        }
        continue
      }
      // 사용자(또는 다른 세션)가 새로 말을 걸었으면 그전 카드는 지난 일이다.
      if (textOfContent(content).trim() !== '') {
        pending = null
        askId = ''
      }
    }
  }
  return pending
}

// 그 세션 폴더의 가장 최근 기록 파일에서 답 안 한 카드를 읽는다. 못 읽으면 null.
async function cardOf($: EngineInterface, projectsDir: string, cwd: string): Promise<Card | null> {
  if (projectsDir === '' || cwd === '') return null
  try {
    const dir = `${projectsDir}/${projectDirName(cwd)}`
    const files = (await $.fs.list(dir)).filter(f => f.kind === 'file' && f.name.endsWith('.jsonl'))
    const newest = [...files].sort((a, b) => b.mtimeMs - a.mtimeMs)[0]
    if (newest === undefined) return null
    const offset = Math.max(0, newest.size - TAIL_BYTES)
    const text = await $.fs.read(`${dir}/${newest.name}`, { offset, length: newest.size - offset })
    return pendingCardOf(typeof text === 'string' ? text : '')
  } catch {
    return null
  }
}

// 이 세션 기록 파일의 두 단계 위가 ~/.claude/projects 다.
async function projectsDirOf($: EngineInterface): Promise<string> {
  try {
    const { transcriptPath } = await $.session.info()
    const parts = transcriptPath.split(/[\\/]/)
    return parts.length > 2 ? parts.slice(0, -2).join('/') : ''
  } catch {
    return ''
  }
}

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
      cwd: typeof r.cwd === 'string' ? r.cwd : '',
      isRunning: r.isRunning === true,
      prNumber: typeof r.prNumber === 'number' ? r.prNumber : undefined,
      prState: typeof r.prState === 'string' ? r.prState : undefined,
    }))
}

export function repoOf(cwd: unknown): string {
  if (typeof cwd !== 'string' || cwd === '') return '-'
  const parts = cwd.split(/[\\/]+/).filter(p => p !== '')
  // worktree(…/<repo>/.claude/worktrees/<name>)면 .claude 앞의 저장소 폴더 이름을 쓴다.
  const wt = parts.lastIndexOf('worktrees')
  if (wt >= 2 && parts[wt - 1] === '.claude') return parts[wt - 2] ?? '-'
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
// "머지와 운영 배포는 아직입니다"처럼 질문을 앱 카드에만 두고 본문엔 '아직'만 남기는 보고도 잡는다.
const AWAITING =
  /머지(는|와)?\s?(하지 않|안\s?(했|함|한))|(머지|배포)[^.\n]{0,15}아직|아직\s?(머지|배포)|머지[^.\n]{0,20}(승인|기다)|승인(이)?\s?필요|승인을\s?기다|직접 승인|답(을|변을)?\s?기다|(답|승인|지시)(해|를)?\s?주(셔야|세요|시면)/

// 멈춘 세션이 사용자 답을 기다리는지 본다: 보고문 끝부분의 물음표 줄,
// 없으면 머지·승인을 기다린다는 줄. 해당 줄을 질문으로 돌려준다.
export function questionOf(report: string): string {
  const tail = report.slice(-700).split('\n').map(plain).filter(l => l !== '')
  const asked = tail.filter(l => l.includes('?'))
  if (asked.length > 0) return asked[asked.length - 1] ?? ''
  const all = report.split('\n').map(plain).filter(l => l !== '')
  // 마지막 줄을 쓴다: 앞쪽은 "이미 승인을 받아 머지했고"처럼 지난 일을 말하기 쉽다.
  const waiting = all.filter(l => AWAITING.test(l))
  return waiting[waiting.length - 1] ?? ''
}

// 일이 끝났다는 뜻의 문구: 머지·배포·확인을 마쳤거나 남은 일이 없다고 말한 보고.
const FINISHED =
  /(머지|배포|확인|마무리|\/end)[^.\n]{0,30}(했습니다|마쳤|끝났|완료)|남은 (일|작업)(은|이)? ?(없|더 없)|닫아도 됩/

// 질문이 없고, PR이 머지됐거나 보고문이 끝났다고 말하면 완료로 본다.
export function phaseOf(
  isRunning: boolean,
  question: string,
  report = '',
  prState?: string,
): Phase {
  if (isRunning) return 'working'
  if (question !== '') return 'waiting'
  if (prState === 'MERGED' || FINISHED.test(report)) return 'done'
  return 'idle'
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
        const projectsDir = await projectsDirOf($)
        const cards = await Promise.all(
          rows.map(r => (r.isRunning ? Promise.resolve(null) : cardOf($, projectsDir, r.cwd))),
        )
        const children: Child[] = rows.map((r, i) => {
          const report = reports[i] ?? ''
          // 카드(앱의 다음 단계 상자·질문 대화창)가 가장 정확하다. 질문 없는 카드로 끝났으면
          // 기다리는 것 없음. 카드 단서가 없을 때만 보고문 문구로 짐작한다.
          const card = cards[i] ?? null
          const question = r.isRunning ? '' : card !== null ? card.question : questionOf(report)
          const { isRunning, cwd: _cwd, ...rest } = r
          const shown = !r.isRunning && card !== null && card.question !== ''
          return {
            ...rest,
            phase: phaseOf(isRunning, question, report, r.prState),
            summary: summaryOf(report, r.title),
            question,
            ...(shown && card.options.length > 0 ? { options: card.options } : {}),
            ...(shown && card.appActions.length > 0 ? { appActions: card.appActions } : {}),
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
      link: typeof s.link === 'string' ? s.link : undefined,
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
  await $.ui.open({ id: PANE, title: `${c.repo} / ${c.name}` })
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

// 그 세션을 메인 화면에 띄운다. (claude:// 링크는 데스크톱 세부창에서 링크로 그려지지 않는다.)
async function openSession($: EngineInterface, id: string): Promise<void> {
  try {
    const res = await $.mcp.call('ccd_window', 'open_session_in', { session_id: id, target: 'focus' })
    if (res.isError) $.ui.toast(`못 열었습니다: ${textOf(res).slice(0, 80)}`)
  } catch (err) {
    $.ui.toast(`못 열었습니다. 사이드바에서 여세요 (${String(err).slice(0, 60)})`)
  }
}

// repo마다 고정된 색. 상태 색(초록·노랑)과 겹치지 않는 색만 쓴다.
const REPO_COLORS = ['#4fc1ff', '#c586c0', '#4ec9b0', '#ce9178', '#9cdcfe', '#d7a0ff', '#f78c6c']

export function repoColor(repo: string): string {
  let h = 0
  for (const ch of repo) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return REPO_COLORS[h % REPO_COLORS.length] ?? '#4fc1ff'
}

// 완료된 세션에 /end 를 시킨다. 메시지는 앱의 세션 메시지 경로로 보낸다.
async function endSession($: EngineInterface, id: string): Promise<void> {
  await reply(
    $,
    id,
    '작업이 끝났으면 `end` 스킬을 실행해 마무리하세요(Skill 도구, skill: "end"). ' +
      '같은 저장소의 다른 세션이 쓴 HANDOFF 내용은 지우지 마세요. 끝나면 결과를 짧게 적어 주세요.',
  )
}

// 세션을 닫는다(archive). 사용자가 버튼을 누른 것이 승인이다.
async function closeSession($: EngineInterface, id: string): Promise<void> {
  let note: string
  try {
    const res = await $.mcp.call(SERVER, 'archive_session', {
      session_id: id,
      reason: '오케스트레이터 띠에서 사용자가 닫기를 눌렀습니다',
    })
    const text = textOf(res)
    note = res.isError ? `못 닫았습니다: ${text.slice(0, 100)}` : '세션을 닫았습니다.'
  } catch (err) {
    note = `못 닫았습니다: ${String(err).slice(0, 100)}`
  }
  await update($, sent, () => note)
  $.ui.toast(note)
  await refresh($)
}

const PHASE_LABEL: Record<Phase, string> = {
  working: '● 작업 중',
  waiting: '◆ 답변 대기',
  done: '✔ 완료',
  idle: '○ 대기    ',
}
const PHASE_COLOR: Record<Phase, string | undefined> = {
  working: 'green',
  waiting: 'yellow',
  done: '#6cb6ff',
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
    const order: Record<Phase, number> = { waiting: 0, working: 1, done: 2, idle: 3 }
    const rows = [...b.children].sort((x, y) => order[x.phase] - order[y.phase])
    const sel = await read($, selected)

    return (
      <Box flexDirection="column" rowGap={1}>
        <Box justifyContent="space-between" flexWrap="nowrap" columnGap={1}>
          <Box flexShrink={1} minWidth={0}>
            <Text bold wrap="truncate-end">
              하위 세션 {b.children.length}개 · 작업 중 {count('working')} · 답변 대기{' '}
              {count('waiting')} · 완료 {count('done')}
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
              <Text wrap="truncate-end" bold color={repoColor(c.repo)}>
                {c.repo}
              </Text>
              <Text dimColor>/</Text>
              <Button
                key={`open-${c.id}`}
                label={sel === c.id ? `▸ ${c.name}` : c.name}
                onPress={() => select($, c)}
              />
              <Text dimColor>/</Text>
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
    const { Box, Button, Input, Text } = $.ui.resolve(e)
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
          <Text color={repoColor(c?.repo ?? '-')}>{c?.repo ?? '-'}</Text> / {d.name}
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
            {(c.options?.length ?? 0) > 0 && (
              <Box columnGap={1} flexWrap="wrap">
                {(c.options ?? []).map((o, i) => (
                  <Button key={`opt-${d.id}-${i}`} label={o} onPress={() => reply($, d.id, o)} />
                ))}
              </Box>
            )}
            {(c.appActions?.length ?? 0) > 0 && (
              <Text dimColor wrap="wrap">
                앱 버튼({(c.appActions ?? []).join(', ')})은 그 세션 화면에서만 누를 수 있습니다.
              </Text>
            )}
            <Input
              key={`reply-${d.id}`}
              label="답장 "
              placeholder="예: 머지해"
              submitLabel="보내기"
              onSubmit={value => reply($, d.id, value)}
            />
            <Text dimColor wrap="wrap">
              버튼과 답장은 다른 세션이 보낸 메시지로 도착합니다. 머지·배포·운영 DB 변경처럼
              되돌리기 어려운 작업은 그 세션을 열어 카드에서 직접 눌러야 진행됩니다.
            </Text>
            <Button key={`goto-${d.id}`} label="이 세션 열기 →" plain onPress={() => openSession($, d.id)} />
            {note !== null && <Text dimColor>{note}</Text>}
          </Box>
        )}
        {(c?.phase === 'done' || c?.phase === 'idle') && (
          <Box flexDirection="column" marginTop={1}>
            <Text bold color={PHASE_COLOR.done}>
              마무리
            </Text>
            <Text dimColor wrap="wrap">
              /end 실행: 그 세션에 HANDOFF·메모리 정리(/end)를 시킵니다. 닫기: 세션을
              archive합니다(나중에 다시 열 수 있음). /end가 끝난 뒤에 닫으세요.
            </Text>
            <Box columnGap={1}>
              <Button key={`end-${d.id}`} label="/end 실행" onPress={() => endSession($, d.id)} />
              <Button key={`close-${d.id}`} label="닫기" onPress={() => closeSession($, d.id)} />
            </Box>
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
