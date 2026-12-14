/**
 * 渲染进程崩溃 / 加载失败兜底页（M12-01）：
 * - 当 `did-fail-load`、15 秒加载超时或短时间二次 `render-process-gone` 发生时，写入本地 `fallback.html`；
 * - 自包含样式（跟随系统浅/深色）与受控按钮（重试、打开日志目录、打开数据目录、复制诊断信息），
 *   明确提示“本地崩溃转储不会自动上传”。
 */
import { writeFileSync } from 'node:fs'

export interface FallbackPageContent {
  readonly code: string
  readonly reason: string
  readonly logsDir: string
  readonly dataDir: string
  readonly title: string
  readonly heading: string
  readonly description: string
  readonly retryLabel: string
  readonly openLogsLabel: string
  readonly openDataLabel: string
  readonly copyLabel: string
  readonly copiedLabel: string
  readonly noUploadNote: string
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export function renderFallbackHtml(content: FallbackPageContent): string {
  const summary = `Cairn Fallback (${content.code})\nReason: ${content.reason}\nLogs: ${content.logsDir}\nData: ${content.dataDir}`
  const summaryJson = JSON.stringify(summary).replaceAll('<', '\\u003c')
  const copiedJson = JSON.stringify(content.copiedLabel).replaceAll('<', '\\u003c')
  const copyJson = JSON.stringify(content.copyLabel).replaceAll('<', '\\u003c')

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${escapeHtml(content.title)}</title>
<style>
  :root { color-scheme: light dark; --bg: #f6f7f9; --card: #ffffff; --fg: #11161f; --muted: #5a6475; --border: rgba(0,0,0,0.1); --btn: #11161f; --btn-fg: #ffffff; --btn2: #eef1f5; }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #0f1217; --card: #171c23; --fg: #edf0f6; --muted: #98a2b1; --border: rgba(255,255,255,0.1); --btn: #8b93ff; --btn-fg: #0a0f1e; --btn2: #222934; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: var(--bg); color: var(--fg); display: grid; place-items: center; min-height: 100vh; padding: 24px; }
  main { max-width: 560px; width: 100%; background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 24px; }
  h1 { margin: 0 0 8px; font-size: 18px; }
  p { margin: 0 0 12px; font-size: 14px; line-height: 1.5; color: var(--muted); }
  pre { margin: 0 0 16px; padding: 12px; border-radius: 8px; background: var(--bg); font-size: 12px; overflow-x: auto; white-space: pre-wrap; word-break: break-word; }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
  button { border: 0; border-radius: 8px; padding: 8px 14px; font-size: 13px; font-weight: 500; cursor: pointer; background: var(--btn2); color: var(--fg); }
  button.primary { background: var(--btn); color: var(--btn-fg); }
  .note { font-size: 12px; color: var(--muted); margin: 0; }
</style>
</head>
<body>
  <main>
    <h1>${escapeHtml(content.heading)}</h1>
    <p>${escapeHtml(content.description)}</p>
    <pre>${escapeHtml(summary)}</pre>
    <div class="actions">
      <button id="retry" class="primary" type="button">${escapeHtml(content.retryLabel)}</button>
      <button id="open-logs" type="button">${escapeHtml(content.openLogsLabel)}</button>
      <button id="open-data" type="button">${escapeHtml(content.openDataLabel)}</button>
      <button id="copy" type="button">${escapeHtml(content.copyLabel)}</button>
    </div>
    <p class="note">${escapeHtml(content.noUploadNote)}</p>
  </main>
  <script>
    const send = (action) => window.cairn?.request('app.fallbackAction', { action }).catch(() => {});
    document.getElementById('retry')?.addEventListener('click', () => send('retry'));
    document.getElementById('open-logs')?.addEventListener('click', () => send('openLogs'));
    document.getElementById('open-data')?.addEventListener('click', () => send('openData'));
    document.getElementById('copy')?.addEventListener('click', async (ev) => {
      try {
        await navigator.clipboard.writeText(${summaryJson});
        ev.currentTarget.textContent = ${copiedJson};
        setTimeout(() => { ev.currentTarget.textContent = ${copyJson}; }, 2000);
      } catch {}
    });
  </script>
</body>
</html>`
}

export function writeFallbackHtml(filePath: string, content: FallbackPageContent): void {
  writeFileSync(filePath, renderFallbackHtml(content), 'utf8')
}
