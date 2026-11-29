#!/bin/zsh
# 종가매매 연구 앱 실행 (더블클릭하면 터미널이 열리고 서버가 시작됩니다)
cd "$(dirname "$0")" || exit 1

PORT="${PORT:-5173}"
export PORT

if ! command -v node >/dev/null 2>&1; then
  echo "node 가 설치되어 있지 않습니다. https://nodejs.org 에서 설치해 주세요."
  read -r "?엔터를 누르면 닫힙니다."
  exit 1
fi

# 이미 같은 포트에서 실행 중이면 브라우저만 연다
if lsof -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "이미 포트 $PORT 에서 실행 중입니다. 브라우저만 엽니다."
  open "http://127.0.0.1:$PORT"
  exit 0
fi

# 서버가 뜬 뒤 브라우저를 연다
(sleep 1 && open "http://127.0.0.1:$PORT") &

echo "서버를 시작합니다 (종료: Ctrl+C 또는 이 창 닫기)"
node server.js
