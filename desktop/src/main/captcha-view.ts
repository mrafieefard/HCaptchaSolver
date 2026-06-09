import { BrowserWindow, WebContentsView, session, net } from 'electron'
import type { WebFrameMain } from 'electron'
import { anonymizeProxy, closeAnonymizedProxy } from 'proxy-chain'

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

// Recursively collect all frames in the frame tree
function collectFrames(frame: WebFrameMain): WebFrameMain[] {
  return [frame, ...frame.frames.flatMap(collectFrames)]
}

// Simulate a short mouse trajectory + click at the center of the target element
const AUTO_CLICK_JS = `
(function () {
  const el =
    document.querySelector('#checkbox') ||
    document.querySelector('[role="checkbox"]') ||
    document.querySelector('.checkbox') ||
    document.body

  const r  = el.getBoundingClientRect()
  const cx = r.left + r.width  / 2
  const cy = r.top  + r.height / 2

  const moves = [
    [cx - 14, cy - 10],
    [cx -  8, cy -  5],
    [cx -  3, cy -  1],
    [cx,      cy],
  ]
  moves.forEach(([x, y]) =>
    el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: x, clientY: y }))
  )
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: cx, clientY: cy }))
  el.dispatchEvent(new MouseEvent('mouseup',   { bubbles: true, cancelable: true, button: 0, clientX: cx, clientY: cy }))
  el.dispatchEvent(new MouseEvent('click',     { bubbles: true, cancelable: true, button: 0, clientX: cx, clientY: cy }))

  return el.id || el.className || el.tagName
})()`

export class CaptchaView {
  private view: WebContentsView | null = null
  private pollTimer: NodeJS.Timeout | null = null
  private autoClickTimer: NodeJS.Timeout | null = null
  private active = false
  private localProxyUrl: string | null = null

  private static readonly TAB_BAR_HEIGHT    = 40
  private static readonly BOTTOM_BAR_HEIGHT = 44

  async show(
    win: BrowserWindow,
    sitekey: string,
    siteurl: string,
    proxy: string,
    onToken: (token: string) => void,
    attachNow  = true,
    autoSolve  = false
  ): Promise<void> {
    const targetUrl    = new URL(siteurl)
    const targetOrigin = targetUrl.origin
    const targetScheme = targetUrl.protocol.replace(':', '')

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
      const reqUrl    = new URL(request.url)
      const isHcaptcha = reqUrl.hostname.endsWith('hcaptcha.com')

      if (reqUrl.origin === targetOrigin) {
        return new Response(buildCaptchaHtml(sitekey), {
          headers: { 'Content-Type': 'text/html; charset=utf-8' }
        })
      }

      const viaProxy =
        isHcaptcha && (request.method !== 'GET' || !isStaticAsset(reqUrl.pathname))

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
        return ses.fetch(request.url, {
          method: request.method,
          headers: filteredHeaders,
          body,
          bypassCustomProtocolHandlers: true
        })
      } else {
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

    if (autoSolve) this.registerAutoClick()

    if (attachNow) this.attachToWindow(win)

    await this.view.webContents.loadURL(siteurl)

    this.pollTimer = setInterval(async () => {
      if (!this.active || !this.view) return
      try {
        const token = await this.view.webContents.executeJavaScript('window.__captchaToken ?? null')
        if (typeof token === 'string' && token.length > 0) {
          this.cleanup(win)
          onToken(token)
        }
      } catch {
        // view destroyed between ticks
      }
    }, 500)
  }

  // Listen for subframe loads; click the hCaptcha checkbox frame when it's ready
  private registerAutoClick(): void {
    if (!this.view) return

    let clicked = false
    const view = this.view

    view.webContents.on('did-frame-finish-load', (_e, isMainFrame) => {
      if (!this.active || isMainFrame || clicked) return

      // Walk the live frame tree to find the checkbox iframe
      const checkboxFrame = collectFrames(view.webContents.mainFrame).find(
        (f) => f.url.includes('hcaptcha.com') && !f.url.includes('challenge')
      )

      if (!checkboxFrame) return

      console.log('[captcha-view] checkbox frame ready:', checkboxFrame.url)
      clicked = true

      // Small random delay so the widget finishes its own initialisation
      this.autoClickTimer = setTimeout(async () => {
        if (!this.active || !this.view) return
        try {
          const target = await checkboxFrame.executeJavaScript(AUTO_CLICK_JS)
          console.log('[captcha-view] auto-click dispatched on:', target)
        } catch (err) {
          console.warn('[captcha-view] auto-click error:', err)
          clicked = false // allow one retry on next frame-finish-load
        }
      }, 400 + Math.random() * 400)
    })
  }

  attachToWindow(win: BrowserWindow): void {
    if (!this.view) return
    const [w, h] = win.getContentSize()
    const y      = CaptchaView.TAB_BAR_HEIGHT
    const height = h - y - CaptchaView.BOTTOM_BAR_HEIGHT
    this.view.setBounds({ x: 0, y, width: w, height })
    try { win.contentView.addChildView(this.view) } catch { /* already attached */ }
  }

  detachFromWindow(win: BrowserWindow): void {
    if (!this.view) return
    try { win.contentView.removeChildView(this.view) } catch { /* already detached */ }
  }

  resize(win: BrowserWindow): void {
    if (!this.view) return
    const [w, h] = win.getContentSize()
    const y      = CaptchaView.TAB_BAR_HEIGHT
    const height = h - y - CaptchaView.BOTTOM_BAR_HEIGHT
    this.view.setBounds({ x: 0, y, width: w, height })
  }

  cleanup(win: BrowserWindow): void {
    this.active = false
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null }
    if (this.autoClickTimer) { clearTimeout(this.autoClickTimer); this.autoClickTimer = null }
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
