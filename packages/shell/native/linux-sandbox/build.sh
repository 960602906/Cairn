#!/bin/sh
# 构建静态链接的 Linux 沙箱包装器（ADR-0054）。
#
# 本地构建需要 Linux/amd64 环境；macOS 上通过 Docker（debian:bookworm-slim + musl-tools）
# 交叉构建。CI 的 build-linux 任务直接在 ubuntu-latest 上用 build-linux-native.sh 或
# 同样的 apt 步骤构建。产物为约 50 KB 的 x86_64 静态二进制。
#
# 用法：
#   ./build.sh                     # 当前机器是 Linux x86_64 时直接用 cc/musl-gcc
#   ./build.sh --docker            # 在 Docker（linux/amd64 debian:bookworm-slim）中构建
#   ./build.sh --docker --mirror   # Docker 构建时把 apt 源换成清华镜像（境内网络）
set -e
cd "$(dirname "$0")"

CC_FLAGS="-O2 -std=c11 -Wall -Wextra -Werror -static -o cairn-linux-sandbox cairn-linux-sandbox.c"

build_native() {
  if command -v musl-gcc >/dev/null 2>&1; then
    musl-gcc $CC_FLAGS
  else
    cc $CC_FLAGS
  fi
}

build_docker() {
  MIRROR=""
  if [ "${2:-}" = "--mirror" ] || [ "${1:-}" = "--mirror" ]; then
    MIRROR='sed -i "s|deb.debian.org|mirrors.tuna.tsinghua.edu.cn|g" /etc/apt/sources.list.d/debian.sources 2>/dev/null || true'
  fi
  docker run --platform linux/amd64 --rm -u root \
    -v "$(pwd)":/src:ro -v "$(pwd)":/out \
    docker.m.daocloud.io/library/debian:bookworm-slim \
    sh -c "
      set -e
      $MIRROR
      apt-get update -qq
      apt-get install -y -qq musl-tools linux-libc-dev >/dev/null
      MUSL_INC=/usr/include/x86_64-linux-musl
      cp -r /usr/include/linux \$MUSL_INC/linux
      mkdir -p \$MUSL_INC/asm
      cp /usr/include/x86_64-linux-gnu/asm/* \$MUSL_INC/asm/
      cp -r /usr/include/asm-generic \$MUSL_INC/asm-generic
      musl-gcc -O2 -std=c11 -Wall -Wextra -Werror -static -o /out/cairn-linux-sandbox /src/cairn-linux-sandbox.c
    "
}

if [ "${1:-}" = "--docker" ]; then
  build_docker "$@"
else
  build_native
fi
echo "built: $(pwd)/cairn-linux-sandbox"
