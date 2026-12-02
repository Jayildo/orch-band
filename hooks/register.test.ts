import { expect, test } from 'claude-code/testing'

import { pendingCardOf, phaseOf, projectDirName, questionOf, repoOf, summaryOf } from './register'

const j = (o: unknown) => JSON.stringify(o)
const wrap = (ask?: string) =>
  j({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'w1', name: 'mcp__ccd_turn__wrap_up', input: { recap: 'r', ...(ask ? { ask } : {}) } }] } })
const userSays = (t: string) => j({ type: 'user', message: { role: 'user', content: t } })

{
  test('기록 폴더 이름은 영문·숫자 외를 -로', () => {
    expect(projectDirName('C:\\work\\my-app\\.claude\\worktrees\\brave-cat-1a2b3c')).toBe(
      'C--work-my-app--claude-worktrees-brave-cat-1a2b3c',
    )
  })

  test('마지막 사용자 입력 뒤 wrap_up ask가 있으면 그 질문', () => {
    const log = ['{"partial', userSays('진행해'), wrap('main에 머지해 운영에 배포할까요?'), j({ type: 'assistant', message: { content: [{ type: 'text', text: '보고' }] } })].join('\n')
    expect(pendingCardOf(log)).toBe('main에 머지해 운영에 배포할까요?')
  })

  test('ask 없는 wrap_up은 기다림 없음, 카드 뒤 사용자 답이 오면 단서 없음', () => {
    expect(pendingCardOf([userSays('a'), wrap()].join('\n'))).toBe('')
    expect(pendingCardOf([wrap('머지할까요?'), userSays('머지해')].join('\n'))).toBe(null)
  })

  test('질문 대화창은 답(tool_result)이 오기 전까지 대기', () => {
    const ask = j({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: { questions: [{ question: '어느 안으로?' }] } }] } })
    const answer = j({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'q1', content: 'A' }] } })
    expect(pendingCardOf(ask)).toBe('어느 안으로?')
    expect(pendingCardOf([ask, answer].join('\n'))).toBe(null)
  })

  test('isMeta 주입 메시지는 답으로 치지 않음', () => {
    const meta = j({ type: 'user', isMeta: true, message: { content: '알림' } })
    expect(pendingCardOf([wrap('배포할까요?'), meta].join('\n'))).toBe('배포할까요?')
  })

  test('물음표로 끝나는 보고는 답변 대기', () => {
    const r = 'PR #12를 열었습니다.\n\n마이그레이션 2건을 적용할까요?'
    expect(questionOf(r)).toBe('마이그레이션 2건을 적용할까요?')
    expect(phaseOf(false, questionOf(r))).toBe('waiting')
  })

  test('물음표 없이 머지 안 함으로 끝나도 답변 대기', () => {
    const r =
      '문서 PR [example/app#34](https://example.com)을 올렸습니다. 바뀐 파일은 하나이고, 머지는 하지 않았습니다.'
    expect(questionOf(r)).not.toBe('')
    expect(phaseOf(false, questionOf(r))).toBe('waiting')
  })

  test('지난 승인보다 남은 승인 요청 줄을 질문으로 고른다', () => {
    const r =
      'PR 세 개는 이미 직접 승인을 받아 머지했습니다.\n\n적용하려면 이 세션에 "적용 승인"이라고 직접 답해 주셔야 합니다.'
    expect(questionOf(r)).toBe('적용하려면 이 세션에 "적용 승인"이라고 직접 답해 주셔야 합니다.')
  })

  test('머지·배포가 아직이라는 보고는 확인을 마쳤어도 답변 대기', () => {
    const r =
      '미리보기에서 DB와 맞는 것을 확인했습니다.\n\n**아직 안 한 것**\n- main 머지와 운영 배포는 아직입니다.'
    expect(questionOf(r)).toBe('main 머지와 운영 배포는 아직입니다.')
    expect(phaseOf(false, questionOf(r), r)).toBe('waiting')
  })

  test('작업 중이면 질문이 있어도 작업 중', () => {
    expect(phaseOf(true, '머지할까요?')).toBe('working')
  })

  test('질문 없는 일반 보고는 대기', () => {
    const r = 'CSV 파일을 만들어 보냈습니다. 24종입니다.'
    expect(phaseOf(false, questionOf(r), r)).toBe('idle')
  })

  test('PR이 머지됐고 질문이 없으면 완료', () => {
    expect(phaseOf(false, '', '테스트를 고쳤습니다.', 'MERGED')).toBe('done')
  })

  test('머지·배포를 마쳤다는 보고는 완료', () => {
    const r = 'PR #12를 머지했고 운영 배포까지 확인했습니다. 이 세션에서 남은 작업은 없습니다.'
    expect(phaseOf(false, questionOf(r), r)).toBe('done')
  })

  test('완료 문구가 있어도 질문이 있으면 답변 대기', () => {
    const r = 'PR을 머지했습니다.\n\n다음 작업도 진행할까요?'
    expect(phaseOf(false, questionOf(r), r, 'MERGED')).toBe('waiting')
  })

  test('repo는 폴더 마지막 이름', () => {
    expect(repoOf('C:\\work\\my-app')).toBe('my-app')
    expect(repoOf('/home/me/api/')).toBe('api')
    expect(repoOf(undefined)).toBe('-')
    expect(repoOf('C:\\work\\my-app\\.claude\\worktrees\\brave-cat-1a2b3c')).toBe('my-app')
    expect(repoOf('/home/me/api/.claude/worktrees/x')).toBe('api')
  })

  test('요약은 첫 문장, 마크다운 제거', () => {
    expect(summaryOf('**PR #34**를 열었습니다. CI 통과.', 't')).toBe('PR #34를 열었습니다.')
    expect(summaryOf('', '제목')).toBe('제목')
  })
}
