# orch-band

Claude Code 데스크톱 앱에서 마스터(오케스트레이터) 세션을 쓸 때, 그 세션이 띄운 하위 세션들의 상태를 입력창 위 띠에 보여 주는 mod입니다.

- 하위 세션마다 한 줄씩 `● 작업 중` / `○ 대기` 상태, 세션 이름, 제목, PR 번호와 상태를 표시합니다.
- 세션 이름을 누르면 오른쪽 세부창이 열립니다. 세부창에는 폴더, 모델, 권한 모드, PR, 마지막 활동 시각과 그 세션이 마지막으로 남긴 보고문이 나옵니다.
- 30초마다, 그리고 마스터 세션의 턴이 끝날 때마다 갱신됩니다. 띠의 `↻ 새로고침`으로 바로 갱신할 수 있습니다.
- `숨기기`로 띠를 접고, `/orch`로 다시 켭니다.

세션 정보는 데스크톱 앱의 세션 관리 MCP 서버(`ccd_session_mgmt`)의 `list_sessions`, `get_session`, `list_events`로 읽습니다. 그래서 Claude Code 데스크톱 앱의 Code 탭에서만 동작합니다. 쓰기 작업은 하지 않습니다.

## 설치

터미널 세션의 프롬프트에서:

```
/plugin install orch-band --marketplace Jayildo/orch-band
```

셸에서:

```
claude plugin install orch-band --marketplace Jayildo/orch-band
```

데스크톱 앱에서는 `/plugin`이 동작하지 않습니다. 대신 프롬프트 옆 **+** → **Plugins** → **Add marketplace**에 `Jayildo/orch-band`를 넣고 **Add plugin**을 누릅니다.

## 라이선스

MIT
