// Changing file access can reload the extension. Keep the short-lived request
// across worker restarts and only return from the details tab setup opened.
export function watchFileAccess(api) {
  const setupUrl = api.runtime.getURL('welcome/index.html#desktop');
  let current, timer;

  function stop() {
    clearTimeout(timer);
    current = undefined;
    void api.storage.local.remove('pendingFileAccess');
  }

  async function check(request) {
    if (request !== current) return;
    if (Date.now() >= request.expires) return stop();
    try {
      const allowed = await api.extension.isAllowedFileSchemeAccess();
      if (request !== current) return;
      if (!allowed) {
        timer = setTimeout(check, 500, request);
        return;
      }
      const [details, setup] = await Promise.all([
        api.tabs.get(request.detailsId),
        api.tabs.get(request.setupId).catch(() => null),
      ]);
      if (request !== current) return;
      const url = new URL(details.pendingUrl || details.url);
      if (!details.active || !['chrome:', 'edge:', 'dia:', 'brave:', 'vivaldi:'].includes(url.protocol)
          || url.hostname !== 'extensions' || !['', '/'].includes(url.pathname)
          || url.searchParams.get('id') !== api.runtime.id) return stop();
      if (!setup) {
        // Some browsers discard extension pages during the permission reload.
        await api.tabs.update(details.id, { url: setupUrl });
      } else if (setup.windowId === details.windowId && (setup.pendingUrl || setup.url) === setupUrl) {
        // Reconnect a setup page whose extension context was invalidated.
        if (request.restored) await api.tabs.reload(setup.id);
        await api.tabs.update(setup.id, { active: true });
        const previous = await api.tabs.get(details.id);
        if (!previous.active && !previous.pendingUrl && previous.url === url.href)
          await api.tabs.remove(details.id);
      }
    } catch {
      // The user may have closed either tab while the check was in flight.
    }
    if (current === request) stop();
  }

  function start(request) {
    clearTimeout(timer);
    current = request;
    if (request) void check(request);
  }
  api.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.pendingFileAccess) start(changes.pendingFileAccess.newValue);
  });
  api.tabs.onRemoved.addListener(id => {
    if (current && (current.detailsId === id || current.setupId === id)) stop();
  });
  api.storage.local.get('pendingFileAccess').then(({ pendingFileAccess }) => {
    if (!current && pendingFileAccess) start({ ...pendingFileAccess, restored: true });
  });
}
