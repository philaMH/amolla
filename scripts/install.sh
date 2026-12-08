#!/bin/sh
# amolla 로컬 호스트를 설치한다. Node.js는 필요 없다.
#
#   curl -fsSL https://github.com/philaMH/amolla/releases/latest/download/install.sh | sh
#
# 이 컴퓨터에 맞는 실행 파일을 릴리스에서 받아 한 번 실행한다. 실행 파일은 자신을 사용자 폴더에 복사하고
# 설치된 Chromium 계열 브라우저마다 네이티브 메시징 호스트로 등록한다. 관리자 권한을 쓰지 않는다.
# macOS에서도 쓸 수 있다. 터미널로 받은 파일에는 격리 속성이 붙지 않아서 "그래도 열기" 허용이 필요 없다.
set -eu

base="${AMOLLA_RELEASE_BASE:-https://github.com/philaMH/amolla/releases/latest/download}"

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) echo "지원하지 않는 운영체제입니다: $(uname -s). Windows에서는 amolla-helper-windows-x64.exe를 내려받아 실행하세요." >&2; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) echo "지원하지 않는 CPU입니다: $(uname -m)" >&2; exit 1 ;;
esac

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "amolla-host-$os-$arch 를 내려받는 중..."
curl -fSL --progress-bar "$base/amolla-host-$os-$arch.gz" -o "$tmp/amolla-host.gz"
gunzip "$tmp/amolla-host.gz"
chmod +x "$tmp/amolla-host"

AMOLLA_NO_DIALOG=1 "$tmp/amolla-host"
