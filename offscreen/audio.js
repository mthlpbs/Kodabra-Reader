let current = null;

function stop() {
  if (!current) return;
  current.pause();
  current.src = '';
  current = null;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen-audio') return;
  if (msg.type === 'stop') { stop(); sendResponse({ ok: true }); return; }
  if (msg.type !== 'play') return;
  stop();
  const blob = new Blob([Uint8Array.from(atob(msg.audio), char => char.charCodeAt(0))], { type: 'audio/mpeg' });
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  current = audio;
  audio.onended = () => { URL.revokeObjectURL(url); if (current === audio) current = null; sendResponse({ ok: true }); };
  audio.onerror = () => { URL.revokeObjectURL(url); if (current === audio) current = null; sendResponse({ ok: false }); };
  audio.play().catch(() => { URL.revokeObjectURL(url); sendResponse({ ok: false }); });
  return true;
});
