export function connectLivePreview({ iframe, body, onReady, onError }) {
  let latestBody = body;
  let sentBody;
  let port;
  let ready = false;
  let rendering = false;
  let error;
  let disposed = false;
  let retry;
  let renderTimeout;
  const waiters = new Set();

  function close(reason, report = false) {
    if (disposed) return;
    disposed = true;
    ready = false;
    error = reason;
    clearInterval(retry);
    clearTimeout(renderTimeout);
    if (port) {
      port.onmessage = null;
      port.close();
    }
    waiters.forEach(({ reject }) => reject(reason));
    waiters.clear();
    if (report) onError(reason);
  }

  function send() {
    if (disposed || !ready || rendering) return;
    if (!latestBody) {
      if (waiters.size && !renderTimeout) {
        renderTimeout = setTimeout(() => {
          close(new Error('The Layout preview did not receive the current draft.'), true);
        }, 30000);
      }
      return;
    }
    if (latestBody === sentBody) {
      waiters.forEach(({ resolve }) => resolve());
      waiters.clear();
      return;
    }
    rendering = true;
    sentBody = latestBody;
    clearTimeout(renderTimeout);
    renderTimeout = setTimeout(() => {
      close(new Error('The Layout preview did not acknowledge the draft update.'), true);
    }, 30000);
    port.postMessage({ set: 'body', body: sentBody });
  }

  function initialize() {
    if (disposed || ready) return;
    if (port) {
      port.onmessage = null;
      port.close();
    }
    const { port1, port2 } = new MessageChannel();
    port = port1;
    port.onmessage = ({ data }) => {
      if (data?.ready === true && !ready) {
        ready = true;
        clearInterval(retry);
        onReady();
        send();
      } else if (data?.updated === true && rendering) {
        rendering = false;
        clearTimeout(renderTimeout);
        renderTimeout = undefined;
        send();
      }
    };
    try {
      iframe.contentWindow.postMessage({ ready: true }, new URL(iframe.src).origin, [port2]);
    } catch (failure) {
      close(failure, true);
    }
  }

  let attempts = 0;
  retry = setInterval(() => {
    attempts += 1;
    if (attempts >= 25) {
      close(new Error('The Layout live-preview bridge did not connect.'), true);
    } else {
      initialize();
    }
  }, 400);
  initialize();

  return {
    get ready() { return ready && !disposed; },
    update(value) {
      if (!value) return;
      latestBody = value;
      send();
    },
    flush() {
      if (error) return Promise.reject(error);
      if (ready && !rendering && latestBody && latestBody === sentBody) return Promise.resolve();
      return new Promise((resolve, reject) => {
        waiters.add({ resolve, reject });
        send();
      });
    },
    dispose() {
      close(new DOMException('The Layout preview was closed.', 'AbortError'));
    },
  };
}
