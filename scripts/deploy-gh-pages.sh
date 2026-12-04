#!/usr/bin/env bash
# 把构建产物发到 GitHub Pages —— 目标是本仓库自身的 gh-pages 分支（站点仓库已停用删除）
# 用法：bash scripts/deploy-gh-pages.sh [--fast]
#   --fast  复用已有 dist/，不重新构建（只改文档/脚本时用）
#
# 只做「真实克隆 + 快进推送」：远端一旦分叉就停下报错，不强推覆盖历史。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SITE_REPO="$(git -C "$ROOT" remote get-url origin)"
# 站点仓库停用后的兜底：Pages 地址由 origin 推导成 https://<user>.github.io/<repo>/
# 不解析远端 Pages 配置（没开启时 API 会返回 HTML 错误页，别拿它当 URL 印出来）
derive_site_url() {
  local origin owner slug
  origin="$(git -C "$ROOT" remote get-url origin)"
  slug="${origin##*/}"
  slug="${slug%.git}"
  origin="${origin#*://}"; origin="${origin#git@}"   # 去掉协议 / git@ 前缀
  origin="${origin/:/\/}"                            # SSH 形式 github.com:owner/repo → github.com/owner/repo
  origin="${origin#*/}"                              # 去掉 host（github.com/）
  owner="${origin%%/*}"                              # 剩下第一段即 owner
  echo "https://${owner}.github.io/${slug}/"
}
SITE_URL="${DEPLOY_SITE_URL:-$(derive_site_url)}"
ORIGIN_URL="$(git -C "$ROOT" remote get-url origin | sed 's|\.git$||')"
BRANCH=gh-pages
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "==> 构建网页版..."
# 已有 dist/ 时复用（--fast），改动没进前端代码就别再花十秒重编
[ "${1:-}" = "--fast" ] && [ -d "$ROOT/dist" ] || (cd "$ROOT" && npm run build)

echo "==> 准备 $BRANCH 分支（仓库：$SITE_REPO）..."
is_transient_git_err() {
  case "$1" in
    *timed*out*|*timeout*|*Timeout*|*"connection reset"*|*"Connection reset"*|*"connection refused"*|*"Connection refused"*|*"connection closed"*|*"forcibly closed"*|*"unexpected EOF"*|*"unexpected eof"*|*"SSL"*|*"TLS"*|*"502"*|*"503"*|*"504"*|*"Could not resolve host"*|*"Failed to connect"*|*"RPC failed"*)
      return 0 ;;
    *)
      return 1 ;;
  esac
}

LS_OUT=""
LS_OK=0
for attempt in 1 2 3; do
  if LS_OUT="$(git -C "$ROOT" ls-remote --heads "$SITE_REPO" "$BRANCH" 2>&1)"; then
    LS_OK=1
    break
  fi
  echo "    ls-remote 暂时失败（$attempt/3）：$LS_OUT" >&2
  [ "$attempt" -lt 3 ] && sleep $((3 * attempt))
done
if [ "$LS_OK" -ne 1 ]; then
  echo "!! 无法查询远端 $BRANCH 分支（网络或认证错误），中止以免误建孤立历史。" >&2
  exit 1
fi

if printf '%s\n' "$LS_OUT" | grep -q "refs/heads/$BRANCH"; then
  # 只取那一支分支，历史浅一点即可：产物分支没有源码可翻
  CLONE_OK=0
  for attempt in 1 2 3; do
    rm -rf "$WORK/site"
    if CLONE_OUT="$(git -c core.autocrlf=false -c core.eol=lf clone -q --depth 5 --branch "$BRANCH" "$SITE_REPO" "$WORK/site" 2>&1)"; then
      CLONE_OK=1
      break
    fi
    echo "    clone $BRANCH 暂时失败（$attempt/3）：$CLONE_OUT" >&2
    [ "$attempt" -lt 3 ] && sleep $((3 * attempt))
  done
  if [ "$CLONE_OK" -ne 1 ]; then
    echo "!! 克隆远端 $BRANCH 失败，请检查网络连接后重试。" >&2
    exit 1
  fi
  git -C "$WORK/site" config core.autocrlf false
  git -C "$WORK/site" config core.eol lf
else
  echo "    远端还没有 $BRANCH，按首次发布处理"
  mkdir -p "$WORK/site/.git"
  git -C "$WORK/site" init -q -b "$BRANCH"
  git -C "$WORK/site" remote add origin "$SITE_REPO"
fi

cd "$WORK/site"
case "$PWD" in
  "$WORK"/*) ;;
  *) echo "!! 工作目录异常（$PWD），中止以免误删文件" >&2; exit 1 ;;
esac

# 备份 gh-pages 上由定时 Action 更新的榜单数据，避免被本地较旧 dist 覆盖
mkdir -p "$WORK/prev-intel"
[ -f intelligence.json ] && cp intelligence.json "$WORK/prev-intel/intelligence.json"
[ -d intelligence ] && cp -r intelligence "$WORK/prev-intel/intelligence"

# 用新构建替换旧的静态产物，只保留 .git
find . -maxdepth 1 -mindepth 1 ! -name .git -exec rm -rf {} +
cp -r "$ROOT/dist/"* .

# 若远端 gh-pages 的榜单快照比本地 dist 更新，则保留远端较新版本
is_newer_json() {
  node -e '
    const fs = require("fs");
    const readTs = (p) => {
      try {
        const d = JSON.parse(fs.readFileSync(p, "utf8"));
        const t = Date.parse(d && d.generatedAt ? d.generatedAt : "");
        return Number.isFinite(t) ? t : 0;
      } catch { return 0; }
    };
    process.exit(readTs(process.argv[1]) > readTs(process.argv[2]) ? 0 : 1);
  ' "$1" "$2"
}
if [ -f "$WORK/prev-intel/intelligence.json" ] && is_newer_json "$WORK/prev-intel/intelligence.json" "intelligence.json"; then
  cp "$WORK/prev-intel/intelligence.json" intelligence.json
fi
if [ -f "$WORK/prev-intel/intelligence/chart-meta.json" ] && is_newer_json "$WORK/prev-intel/intelligence/chart-meta.json" "intelligence/chart-meta.json"; then
  rm -rf intelligence
  cp -r "$WORK/prev-intel/intelligence" intelligence
fi

touch .nojekyll
VERSION="$(grep '"version"' "$ROOT/package.json" | head -1 | sed 's/.*: "\([^"]*\)".*/\1/')"
printf '{"version":"%s"}\n' "$VERSION" > version.json

git add -A
# 以暂存内容判断是否有变更：工作树与 HEAD 的换行差异会在 add 时被规范化掉，
# 只看 git status 会把「无实质变更」误判成有变更，进而撞上空的 commit
if git diff --cached --quiet; then
  echo "==> 产物与线上一致，无需发布"
  exit 0
fi

git commit -q -m "deploy: v$VERSION $(date '+%Y-%m-%d %H:%M')"

echo "==> 推送 $BRANCH（仅快进，不强推）..."
PUSH_OK=0
PUSH_OUT=""
for attempt in 1 2 3; do
  if PUSH_OUT="$(git push -u origin "$BRANCH" 2>&1)"; then
    PUSH_OK=1
    break
  fi
  case "$PUSH_OUT" in
    *non-fast-forward* | *'[rejected]'* | *fetch*)
      echo "$PUSH_OUT" >&2
      echo "!! 推送被拒：远端 $BRANCH 已分叉。请先核对远端历史再处理，本脚本不会覆盖它。" >&2
      exit 1 ;;
  esac
  if [ "$attempt" -lt 3 ] && is_transient_git_err "$PUSH_OUT"; then
    echo "    推送 $BRANCH 暂时网络失败（$attempt/3），稍后重试..." >&2
    sleep $((3 * attempt))
    continue
  fi
  echo "$PUSH_OUT" >&2
  echo "!! 推送失败（原因见上方 git 输出）。" >&2
  exit 1
done
if [ "$PUSH_OK" -ne 1 ]; then
  echo "!! 推送 $BRANCH 失败。" >&2
  exit 1
fi

echo "==> 完成！已推送 $BRANCH"
echo "    站点地址：$SITE_URL"
echo "    线上版本核对（Pages 重建约需几十秒）："
curl -fsS "${SITE_URL%/}/version.json?cb=$(date +%s)" 2>/dev/null || echo "    暂时取不到 version.json，稍后手动确认"
