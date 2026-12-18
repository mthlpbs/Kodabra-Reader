// Only document identity crosses the page boundary. Prompts stay in extension messages.
if (window !== top) {
  addEventListener('message', async event => {
    if (event.source !== parent || event.data?.type !== 'kodabra:identify-chat') return;
    const { documentId } = await chrome.runtime.sendMessage({ type: 'ink:chatDocument' });
    parent.postMessage({ type: 'kodabra:chat-ready', documentId }, event.origin);
  });
}
