// Runs inside the search sheet only. Asks the browser to attach this
// site's normal cookies before the next page in the sheet is requested.
(() => {
  if (window.name !== 'kodabra-search') return;
  if (!/^https?:/i.test(location.href)) return;
  const share = () => {
    chrome.runtime.sendMessage({ type: 'ink:popupCookies', url: location.href }).catch(() => {});
  };
  share();
  addEventListener('pageshow', share);
})();
