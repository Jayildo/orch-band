---
name: start
description: |
  새 세션에서 작업을 이어받기 위한 한 화면 브리핑. /end가 남긴 HANDOFF와 dev-plan을 읽어
  "이 프로젝트가 지금 어디까지 왔는지"를 4블록으로 보여 주고, 작업은 시작하지 않고 지시를 기다린다. /end의 짝.
  사용 시점: "/start", "이어받기 브리핑", "지금 어디까지 왔지", "작업 이어서", "어디서부터 하지".
allowed-tools:
  - Bash
  - Read
  - Glob
  - Grep
---

# /start — 이어받기 브리핑

자료는 충분히 읽되, 출력은 **4블록 한 화면**으로 압축한다. 작업은 스스로 시작하지 않는다.

## 1. 읽기 (출력하지 않음)

있는 것만 읽고, 없는 파일은 조용히 건너뛴다.

- dev-plan: `docs/dev-plan.md` → `dev-plan.md` → `.claude/dev-plan.md`
- 핸드오프(/end 산출물): `.claude/HANDOFF.md` → `HANDOFF.md`
- 세션에 로드된 `MEMORY.md`의 상태 줄
- git 상태(어긋남 확인용): `git status -sb`, `git log --oneline -10`, `git stash list`

```bash
for f in docs/dev-plan.md dev-plan.md .claude/dev-plan.md .claude/HANDOFF.md HANDOFF.md; do
  [ -f "$f" ] && echo "=== $f ===" && cat "$f"
done
git status -sb 2>/dev/null; git log --oneline -10 2>/dev/null; git stash list 2>/dev/null
```

읽는 양은 수백 줄을 넘지 않아야 한다. 넘으면 잘못된 파일을 읽고 있는 것이다.

## 2. 출력 (4블록만)

```
🚀 {프로젝트명} — YYYY-MM-DD HH:MM
NOW:      <한 줄>
NEXT:     <한 줄>
BLOCKERS: <한 줄, 없으면 "없음">

🚧 미완료 Top 3:
  1. [높] <작업> — <재개 지점>
  2. [중] <작업> — <재개 지점>
  3. [중] <작업> — <재개 지점>

🎯 지금 시작:
  A) <옵션>
  B) <옵션>
  C) <옵션>

⚠️ 문제: 없음 (또는 HANDOFF와 git이 어긋나는 점 한 줄)
```

- 읽은 파일 목록, 이미 끝난 일, 지난 결정, 브랜치·미커밋 상세는 출력하지 않는다.
- 미완료는 3개까지, 한 줄 40자 안팎으로 쓴다. 자료가 부족하면 억지로 채우지 않는다.
- HANDOFF와 git 상태가 어긋나면 ⚠️에 한 줄로 적고, 해결 전에는 "이어서 작업"을 권하지 않는다.

## 3. 지시 대기

A/B/C나 다른 지시를 기다린다. 애매하면 묻는다.
