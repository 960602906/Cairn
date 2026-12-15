/**
 * 离线受控沙箱协议（`cairn-sandbox://`）：
 * 为对话内嵌交互设计稿与 HTML 产物预览提供独立 CSP（允许内联样式与脚本，禁止网络请求与导航）。
 */
import { protocol } from 'electron'

export const SANDBOX_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:;"

export const SANDBOX_HOST_HTML = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}" />
</head>
<body>
<script>
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent) return;
    const data = event.data;
    if (!data || data.type !== 'cairn-sandbox-render' || typeof data.html !== 'string') return;
    document.open();
    document.write(data.html);
    document.close();
  });
  window.parent.postMessage({ type: 'cairn-sandbox-ready' }, '*');
</script>
</body>
</html>`

export function registerSandboxProtocol(): void {
  protocol.handle('cairn-sandbox', () => {
    return new Response(SANDBOX_HOST_HTML, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': SANDBOX_CSP,
      },
    })
  })
}
