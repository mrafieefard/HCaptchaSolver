import { BrowserWindow, WebContentsView, session, net } from 'electron'
import { anonymizeProxy, closeAnonymizedProxy } from 'proxy-chain'

// Static asset extensions — served directly from worker IP (no proxy needed)
const STATIC_EXTENSIONS = new Set([
  '.js', '.mjs', '.css', '.png', '.jpg', '.jpeg', '.gif', '.webp',
  '.woff', '.woff2', '.ttf', '.eot', '.svg', '.ico', '.mp3', '.mp4', '.wav'
])

function isStaticAsset(pathname: string): boolean {
  const dot = pathname.lastIndexOf('.')
  return dot !== -1 && STATIC_EXTENSIONS.has(pathname.slice(dot).toLowerCase())
}

function buildCaptchaHtml(sitekey: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body {
      width: 100%; height: 100%;
      background: #1a1a2e;
      display: flex;
      align-items: center;
      justify-content: center;
    }
  </style>
  <script src="https://js.hcaptcha.com/1/api.js" async defer></script>
</head>
<body>
  <div
    class="h-captcha"
    data-sitekey="${sitekey}"
    data-callback="onSolved"
    data-theme="dark"
  ></div>
  <script>
    function onSolved(token) { window.__captchaToken = token; }
  </script>
</body>
</html>`
}

export class CaptchaView {
  private view: WebContentsView | null = null
  private pollTimer: NodeJS.Timeout | null = null
  private active = false
  private localProxyUrl: string | null = null

  private static readonly TAB_BAR_HEIGHT = 40

  async show(
    win: BrowserWindow,
    sitekey: string,
    siteurl: string,
    proxy: string,
    onToken: (token: string) => void,
    attachNow = true
  ): Promise<void> {
    const targetUrl = new URL(siteurl)
    const targetOrigin = targetUrl.origin
    const targetScheme = targetUrl.protocol.replace(':', '')

    // proxy-chain wraps any proxy type (HTTP/SOCKS4/SOCKS5 + auth) as a plain
    // local HTTP proxy that Chromium can use without credential parsing issues.
    this.localProxyUrl = await anonymizeProxy(proxy)

    const ses = session.fromPartition(`captcha-${Date.now()}`)
    await ses.setProxy({ proxyRules: this.localProxyUrl, proxyBypassRules: '<-loopback>' })

    ses.webRequest.onBeforeSendHeaders(
      { urls: ['*://*.hcaptcha.com/*', '*://hcaptcha.com/*'] },
      (details, callback) => {
        callback({
          requestHeaders: {
            ...details.requestHeaders,
            Origin: targetOrigin,
            Referer: siteurl
          }
        })
      }
    )

    const schemeHandler = async (request: Request): Promise<Response> => {
      const reqUrl = new URL(request.url)

      // Serve our captcha HTML for the target page — window.location = siteurl ✓
      if (reqUrl.origin === targetOrigin) {
        return new Response(buildCaptchaHtml(sitekey), {
          headers: { 'Content-Type': 'text/html; charset=utf-8' }
        })
      }

      const isHcaptcha = reqUrl.hostname.endsWith('hcaptcha.com')

      // Static assets (JS, CSS, images…) go direct — worker IP, saves proxy bandwidth.
      // API calls (POST /getcaptcha, /checkcaptcha, etc.) must go through the proxy
      // so hCaptcha's server sees the proxy IP, not the worker IP.
      const viaProxy =
        isHcaptcha &&
        (request.method !== 'GET' || !isStaticAsset(reqUrl.pathname))

      if (isHcaptcha) {
        console.log(`[mitm] ${request.method} ${reqUrl.hostname}${reqUrl.pathname} → ${viaProxy ? 'PROXY' : 'direct'}`)
      }

      const hasBody = !['GET', 'HEAD'].includes(request.method)
      const filteredHeaders = Object.fromEntries(
        [...request.headers.entries()].filter(
          ([k]) => !['referer', 'origin', 'host'].includes(k.toLowerCase())
        )
      )
      const body = hasBody ? await request.arrayBuffer() : undefined

      if (viaProxy) {
        // Through proxy-chain → real proxy → hCaptcha (proxy IP visible)
        return ses.fetch(request.url, {
          method: request.method,
          headers: filteredHeaders,
          body,
          bypassCustomProtocolHandlers: true
        })
      } else {
        // Direct — worker IP (acceptable for static assets)
        return net.fetch(request.url, {
          method: request.method,
          headers: filteredHeaders,
          body,
          bypassCustomProtocolHandlers: true
        })
      }
    }

    ses.protocol.handle(targetScheme, schemeHandler)
    const altScheme = targetScheme === 'https' ? 'http' : 'https'
    try { ses.protocol.handle(altScheme, schemeHandler) } catch { /* already registered */ }

    this.view = new WebContentsView({ webPreferences: { session: ses, contextIsolation: true } })
    this.active = true

    if (attachNow) this.attachToWindow(win)

    await this.view.webContents.loadURL(siteurl)

    this.pollTimer = setInterval(async () => {
      if (!this.active || !this.view) return
      try {
        const token = await this.view.webContents.executeJavaScript(
          'window.__captchaToken ?? null'
        )
        if (typeof token === 'string' && token.length > 0) {
          this.cleanup(win)
          onToken(token)
        }
      } catch {
        // view destroyed between poll ticks
      }
    }, 500)
  }

  attachToWindow(win: BrowserWindow): void {
    if (!this.view) return
    const [w, h] = win.getContentSize()
    const y = CaptchaView.TAB_BAR_HEIGHT
    this.view.setBounds({ x: 0, y, width: w, height: h - y })
    try { win.contentView.addChildView(this.view) } catch { /* already attached */ }
  }

  detachFromWindow(win: BrowserWindow): void {
    if (!this.view) return
    try { win.contentView.removeChildView(this.view) } catch { /* already detached */ }
  }

  resize(win: BrowserWindow): void {
    if (!this.view) return
    const [w, h] = win.getContentSize()
    const y = CaptchaView.TAB_BAR_HEIGHT
    this.view.setBounds({ x: 0, y, width: w, height: h - y })
  }

  cleanup(win: BrowserWindow): void {
    this.active = false
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
    if (this.view) {
      this.detachFromWindow(win)
      this.view.webContents.close()
      this.view = null
    }
    if (this.localProxyUrl) {
      closeAnonymizedProxy(this.localProxyUrl, true).catch(console.error)
      this.localProxyUrl = null
    }
  }

  get isShowing(): boolean {
    return this.view !== null
  }
}
