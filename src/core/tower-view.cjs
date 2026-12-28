'use strict';
const { randomUUID } = require('node:crypto');
const { check } = require('./policy.cjs');

// Validate what was printed, before URL can normalize hosts, whitespace or paths.
// Only the invited page sees the ticket. It claims it and replaces its own hash.
const link = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/#ticket=([A-Za-z0-9_-]{32})(?:&next=%2Fpad)?$/;
function invitation(value) {
  const match = typeof value === 'string' && link.exec(value);
  check(
    match && Number(match[1]) <= 65535,
    '이 PC의 Centaur Tower에서 새 페이지 링크를 받으세요.'
  );
  return 'http://127.0.0.1:' + match[1] + '/#ticket=' + match[2] + '&next=%2Fpad';
}

function count(title) {
  if (title === 'Centaur Tower') return 0;
  const match = /^\(([0-9]{1,4})\) Centaur Tower$/.exec(title);
  return match ? Number(match[1]) : null;
}

const stop = (event) => event.preventDefault();
const deny = (_request, reply) => reply({ cancel: true });
const restrict =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
  "font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; " +
  "worker-src 'none'; sandbox allow-scripts allow-same-origin";

// On a network error Electron logs loadURL's full argument, including the hash.
// Get the small index without the hash first. Only this partition's first
// navigation gets those bytes, at Tower's real origin, with both CSPs intact.
async function openPage(wc, address, signal) {
  const isolated = wc.session;
  await isolated.setProxy({ mode: 'direct' });
  if (signal.aborted) return;
  const root = new URL(address).origin + '/';
  const response = await isolated.fetch(root, { redirect: 'error', signal });
  check(response.status === 200 && /^text\/html(?:;|$)/i.test(response.headers.get('content-type')));
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    check(size <= 65536);
    chunks.push(chunk);
  }
  if (signal.aborted) return;
  const policy = response.headers.get('content-security-policy');
  const page = new Response(Buffer.concat(chunks), {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': policy ? policy + ', ' + restrict : restrict,
      'permissions-policy': 'fullscreen=(), display-capture=(), camera=(), microphone=()',
      'referrer-policy': 'no-referrer',
      'x-dns-prefetch-control': 'off',
      'x-content-type-options': 'nosniff',
    },
  });
  let served = false;
  isolated.protocol.handle('http', (request) => {
    served = true;
    isolated.protocol.unhandle('http');
    if (request.method !== 'GET' || request.url.split('#')[0] !== root) return Response.error();
    return page;
  });
  try {
    await wc.loadURL(address);
  } finally {
    if (!served) isolated.protocol.unhandle('http');
  }
}

// One document and one ticket claim per partition. Subsequent routes are hashes.
// Require this document, its own HTTP origin and the resource kinds Tower uses.
// A detached WebContentsView can keep running even without a visibilitychange.
function guard(isolated, wc, origin, { current, present, failed, live }) {
  let document = false;
  let claim = null;
  let accepted = false;
  let stream = null;
  const allowed = (request) => {
    if (!document && !request.webContentsId && request.method === 'GET' && request.url === origin + '/')
      return current();
    if (!current() || request.webContentsId !== wc.id) return false;
    const { resourceType, method } = request;
    const url = URL.parse(request.url);
    if (url?.protocol !== 'http:' || url.origin !== origin || url.username || url.password)
      return false;
    const path = url.pathname;
    if (resourceType === 'mainFrame') {
      if (document || method !== 'GET' || path !== '/' || url.search) return false;
      document = true;
      return true;
    }
    if (!document) return false;
    if (resourceType !== 'xhr')
      return (
        method === 'GET' &&
        !path.startsWith('/api/') &&
        ['script', 'stylesheet', 'image', 'font'].includes(resourceType)
      );
    if (path === '/cast/cast.json') return method === 'GET';
    if (!/^\/api\/[a-z][a-z0-9-]*(?:\/|$)/.test(path)) return false;
    if (path === '/api/claim' || path.startsWith('/api/claim/')) {
      if (claim !== null || method !== 'POST' || url.search || path !== '/api/claim') return false;
      claim = request.id;
      return true;
    }
    if (!accepted) return false;
    if (/^\/api\/presence(?:\/|$)/.test(path)) return method === 'POST' && present();
    return method === 'GET' || (present() && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method));
  };
  const web = isolated.webRequest;
  web.onBeforeRequest((request, reply) => reply({ cancel: !allowed(request) }));
  // A queued request can reach the socket after the person changed screens.
  web.onBeforeSendHeaders((request, reply) => {
    const write = request.method !== 'GET' && request.id !== claim;
    reply({ cancel: !current() || (write && !present()) });
  });
  web.onHeadersReceived((request, reply) => {
    const { statusCode } = request;
    const redirect = statusCode >= 300 && statusCode < 400;
    reply({ cancel: redirect || !current() });
  });
  const streamURL = origin + '/api/stream';
  web.onResponseStarted((request) => {
    if (!current() || request.resourceType !== 'xhr') return;
    if (request.id === claim) {
      accepted = request.statusCode === 200;
      if (!accepted) failed();
    } else if (
      request.url === streamURL &&
      request.method === 'GET' &&
      request.statusCode === 200 &&
      Object.entries(request.responseHeaders || {}).some(
        ([key, values]) =>
          key.toLowerCase() === 'content-type' && /^text\/event-stream(?:;|$)/i.test(values[0])
      )
    ) {
      stream = request.id;
      live(true);
    }
  });
  const ended = (request) => {
    if (!current()) return;
    if (request.id === claim && !accepted) failed();
    if (request.id === stream) {
      stream = null;
      live(false);
    }
  };
  web.onCompleted(ended);
  web.onErrorOccurred(ended);
  return () => {
    web.onBeforeRequest(deny);
    web.onBeforeSendHeaders(deny);
    web.onHeadersReceived(null);
    web.onResponseStarted(null);
    web.onCompleted(null);
    web.onErrorOccurred(null);
    // The partition is never reused or persisted, including on a failed clear.
    isolated.clearData().catch(() => {});
  };
}

class TowerView {
  #pending = null;
  #loading = null;
  #timer = null;
  #release = null;
  #waiting = null;
  #status = 'off';

  constructor(win, { changed, typed, pressed }) {
    this.win = win;
    this.changed = changed;
    this.typed = typed;
    this.pressed = pressed;
    this.view = null;
    this.visible = false;
    win.once('closed', () => this.close());
  }

  info() {
    return {
      connected: !!this.view,
      visible: this.visible,
      status: this.#status,
      waiting: this.#status === 'ready' ? this.#waiting : null,
    };
  }

  connect(value) {
    const address = invitation(value);
    check(
      !this.view,
      '작성 중인 글을 확인하고 현재 관제탑 연결을 먼저 끊으세요.'
    );
    const { session, WebContentsView } = require('electron');
    const isolated = session.fromPartition('weave-tower-' + randomUUID(), { cache: false });
    isolated.setPermissionRequestHandler((_wc, _permission, reply) => reply(false));
    isolated.setPermissionCheckHandler(() => false);
    isolated.setDevicePermissionHandler(() => false);
    isolated.setDisplayMediaRequestHandler((_request, reply) => reply(null));
    isolated.on('will-download', stop);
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
        disableDialogs: true,
        disableHtmlFullscreenWindowResize: true,
        disableBlinkFeatures: 'FileSystemAccess,FileSystemAccessLocal,FileSystem',
        spellcheck: false,
      },
    });
    // A WebContentsView loses its webContents property on 'destroyed'. The
    // view itself still identifies the connection until it has been detached.
    const view = this.view;
    const wc = view.webContents;
    const current = () => this.view === view;
    const onScreen = () =>
      current() &&
      this.visible &&
      !this.win.isDestroyed() &&
      this.win.isVisible() &&
      !this.win.isMinimized() &&
      this.view.getVisible() &&
      this.view.getBounds().height > 0;
    const failed = () =>
      setImmediate(() => {
        if (current()) this.#dispose('failed');
      });
    // An interrupted stream is retried by Tower. Keep the document and its draft,
    // withdraw the old count, and allow no writes until the stream returns.
    let loaded = false;
    let streaming = false;
    const update = () => {
      if (!loaded || !current() || wc.isDestroyed()) return;
      if (streaming) {
        clearTimeout(this.#timer);
        this.#status = 'ready';
        this.#waiting = count(wc.getTitle());
      } else if (this.#status === 'ready') this.#status = 'failed';
      else return;
      this.changed();
    };
    this.#release = guard(isolated, wc, new URL(address).origin, {
      current,
      present: () => onScreen() && this.#status === 'ready',
      failed,
      live(on) {
        streaming = on;
        update();
      },
    });
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    for (const name of [
      'will-navigate',
      'will-frame-navigate',
      'will-redirect',
      'will-attach-webview',
      'will-prevent-unload',
      'console-message',
    ]) wc.on(name, stop);
    wc.on('login', (event, _details, _info, reply) => {
      event.preventDefault();
      reply();
    });
    wc.on('before-input-event', (event, key) => {
      if (!onScreen()) return event.preventDefault();
      if (
        ['F5', 'F11'].includes(key.key) ||
        (key.control && ['r', 'p'].includes(key.key.toLowerCase()))
      )
        event.preventDefault();
      this.typed(event, key);
    });
    wc.on('before-mouse-event', (event, key) => {
      if (!onScreen()) return event.preventDefault();
      this.pressed(event, key);
    });
    wc.on('page-title-updated', (event, title) => {
      event.preventDefault();
      const waiting = count(title);
      if (!current() || this.#status !== 'ready' || waiting === this.#waiting) return;
      this.#waiting = waiting;
      this.changed();
    });
    wc.once('render-process-gone', failed);
    wc.once('destroyed', failed);
    wc.once('did-finish-load', () => {
      loaded = true;
      update();
    });
    this.#pending = address;
    this.#status = 'loading';
    this.changed();
  }

  show(top) {
    const view = this.view;
    const wc = view?.webContents;
    check(wc && !wc.isDestroyed(), '관제탑을 먼저 연결하세요.');
    this.resize(top);
    const added = !this.visible;
    this.win.contentView.addChildView(view);
    view.setVisible(true);
    this.visible = true;
    this.focus();
    const address = this.#pending;
    if (address) {
      this.#pending = null;
      const fail = () => {
        if (this.view === view) this.#dispose('failed');
      };
      this.#timer = setTimeout(fail, 20000);
      this.#loading = new AbortController();
      openPage(wc, address, this.#loading.signal).catch(fail);
    }
    if (added) this.changed();
  }

  focus() {
    const wc = this.view?.webContents;
    if (this.visible && wc && !wc.isDestroyed()) wc.focus();
  }

  resize(top) {
    if (!this.view) return;
    check(Number.isFinite(top), '관제탑 상단 높이를 확인하세요.');
    const [width, height] = this.win.getContentSize();
    const y = Math.min(height, Math.max(48, Math.ceil(top)));
    this.view.setBounds({ x: 0, y, width, height: height - y });
  }

  hide() {
    if (!this.visible) return;
    this.visible = false;
    this.view.setVisible(false);
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(this.view);
    this.changed();
  }

  #dispose(status) {
    const view = this.view;
    const attached = this.visible;
    this.view = null;
    this.visible = false;
    this.#pending = null;
    this.#status = status;
    this.#waiting = null;
    clearTimeout(this.#timer);
    this.#loading?.abort();
    this.#loading = null;
    this.#release?.();
    this.#release = null;
    if (attached && !this.win.isDestroyed()) this.win.contentView.removeChildView(view);
    const wc = view?.webContents;
    if (wc && !wc.isDestroyed()) wc.close();
    this.changed();
  }

  close() {
    if (this.#status !== 'off') this.#dispose('off');
  }
}

module.exports = { TowerView, invitation };
