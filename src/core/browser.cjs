'use strict';
const { WebContentsView, session, Menu } = require('electron');
const { url, check } = require('./policy.cjs');
class Reader {
  // typed and pressed hear of the keys and the mouse before the page does.
  constructor(win, send, { typed, pressed }) {
    this.win = win;
    this.send = send;
    this.typed = typed;
    this.pressed = pressed;
    this.visible = false;
  }
  create() {
    const isolated = session.fromPartition('weave-reader-' + require('node:crypto').randomUUID(), {
      cache: false,
    });
    isolated.setPermissionRequestHandler((_wc, _name, cb) => cb(false));
    isolated.setPermissionCheckHandler(() => false);
    isolated.on('will-download', (event) => event.preventDefault());
    isolated.webRequest.onBeforeRequest((req, cb) => {
      let allow = false;
      try {
        allow = !!url(req.url);
      } catch {}
      cb({ cancel: !allow });
    });
    this.view = new WebContentsView({
      webPreferences: {
        session: isolated,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webviewTag: false,
        webSecurity: true,
        devTools: false,
        navigateOnDragDrop: false,
        // Native confirmations carry authority in Weave. A page gets none.
        disableDialogs: true,
      },
    });
    const wc = this.view.webContents;
    // A page cannot hold the reader on itself with a beforeunload prompt.
    wc.on('will-prevent-unload', (event) => event.preventDefault());
    wc.on('context-menu', (_event, params) => {
      if (
        !this.visible ||
        this.view?.webContents !== wc ||
        params.isEditable ||
        !params.selectionText?.trim()
      )
        return;
      const page = wc.getURL();
      if (params.frameURL && params.frameURL !== page) return;
      let origin;
      try {
        origin = new URL(url(page)).origin;
      } catch {
        return;
      }
      const quote = require('./lens.js').safe(params.selectionText, 1200);
      if (!quote) return;
      Menu.buildFromTemplate([
        { role: 'copy' },
        { type: 'separator' },
        {
          label: '작업 브리핑에 선택문 가져오기',
          click: () => {
            if (
              !this.visible ||
              this.view?.webContents !== wc ||
              wc.isDestroyed() ||
              wc.getURL() !== page
            )
              return;
            this.send('reference', { origin, quote });
          },
        },
      ]).popup({ window: this.win });
    });
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    const allowed = (event, target) => {
      try {
        url(target);
      } catch {
        event.preventDefault();
      }
    };
    wc.on('will-navigate', allowed);
    wc.on('will-redirect', allowed);
    wc.on('did-navigate', (_, u) => this.send('location', u));
    wc.on('did-navigate-in-page', (_, u, main) => {
      if (main) this.send('location', u);
    });
    wc.on('before-input-event', (e, k) => {
      if (k.type === 'keyDown' && k.key === 'F11') e.preventDefault();
      this.typed(e, k);
    });
    wc.on('before-mouse-event', this.pressed);
    wc.on('enter-html-full-screen', () => {
      wc.executeJavaScript('document.exitFullscreen()').catch(() => {});
    });
  }
  async browse({ address, bounds }) {
    const target = url(address);
    if (!this.view) this.create();
    if (!this.visible) this.win.contentView.addChildView(this.view);
    this.visible = true;
    this.resize(bounds);
    if (this.view.webContents.getURL() !== target) {
      try {
        await this.view.webContents.loadURL(target);
      } catch (err) {
        if (err.code !== 'ERR_ABORTED') {
          this.hide();
          throw Error('주소에 연결할 수 없습니다. HTTPS 주소와 네트워크를 확인하세요.');
        }
      }
    }
  }
  reveal(bounds) {
    if (!this.view || this.visible) return;
    this.win.contentView.addChildView(this.view);
    this.visible = true;
    this.resize(bounds);
  }
  resize(b) {
    if (!this.visible) return;
    check([b.x, b.y, b.width, b.height].every(Number.isFinite));
    const [w, h] = this.win.getContentSize();
    const x = Math.max(0, Math.round(b.x)),
      y = Math.max(92, Math.round(b.y));
    this.view.setBounds({
      x,
      y,
      width: Math.max(0, Math.min(w - x, Math.round(b.width))),
      height: Math.max(0, Math.min(h - y, Math.round(b.height))),
    });
  }
  hide() {
    if (this.visible) {
      this.win.contentView.removeChildView(this.view);
      this.visible = false;
    }
  }
  close() {
    this.hide();
    this.view?.webContents.close();
    this.view = null;
  }
}
module.exports = { Reader };
