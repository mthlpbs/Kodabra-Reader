// Keep each site's own palette inside Kodabra's browser. Leave ordinary tabs alone.
(() => {
  if (window === top || window.name !== 'kodabra-search' || !/^https?:$/.test(location.protocol)) return;

  // Dark Reader checks for this opt-out when the document head becomes available.
  function keepNativeTheme() {
    if (!document.head) return false;
    if (!document.head.querySelector('meta[name="darkreader-lock"]')) {
      const lock = document.createElement('meta');
      lock.name = 'darkreader-lock';
      lock.content = 'true';
      document.head.prepend(lock);
    }
    return true;
  }

  if (!keepNativeTheme()) {
    const observer = new MutationObserver(() => {
      if (keepNativeTheme()) observer.disconnect();
    });
    observer.observe(document, { childList: true, subtree: true });
    document.addEventListener('DOMContentLoaded', () => observer.disconnect(), { once: true });
  }
})();
