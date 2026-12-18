// Only the frame identified by the panel may receive selected text.
export async function askChatGPT(tabId, parentFrameId, documentId, text) {
  const frame = await chrome.webNavigation.getFrame({ tabId, documentId });
  if (!frame || frame.parentFrameId !== parentFrameId || !frame.url.startsWith('https://chatgpt.com/')) {
    throw Error('ChatGPT changed pages. Select the text again.');
  }
  const [result] = await chrome.scripting.executeScript({
    target: { tabId, documentIds: [documentId] },
    func: submitSelection, args: [text], injectImmediately: true,
  });
  if (!result?.result?.ok) throw Error(result?.result?.error || 'Check the ChatGPT panel before sending again.');
}

async function submitSelection(text) {
  if (window === top || location.origin !== 'https://chatgpt.com') return;
  if (window.__kodabraSending) return { error: 'Please wait for the previous message to send.' };
  window.__kodabraSending = true;
  try {
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
    const find = selectors => [...document.querySelectorAll(selectors)].find(visible);
    const editorNow = () => find('#prompt-textarea[contenteditable]:not([contenteditable="false"]), form .ProseMirror[contenteditable="true"], [data-testid="composer-text-input"][contenteditable="true"]')
      || find('textarea#mobile-composer-prompt, textarea#prompt-textarea, textarea[name="prompt-textarea"], form textarea[name="prompt"], textarea[aria-label="Chat with ChatGPT"]');
    const busy = () => find('[data-testid="stop-button"], [data-testid="stop-generating-button"], button[aria-label^="Stop generating" i]');
    const normalize = s => s.replace(/[\u200B\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
    const read = el => normalize(el.isContentEditable ? el.innerText : el.value);
    const expected = normalize(text);
    const userCount = () => document.querySelectorAll('[data-message-author-role="user"]').length;
    let inserted = false;
    let attempts = 0;
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      await wait(150);
      const editor = editorNow();
      if (document.readyState === 'loading' || !editor || editor.disabled || editor.readOnly || busy()) continue;
      if (!read(editor)) {
        if (attempts >= 4) break;
        // Wait for hydration. ChatGPT can replace its initial textarea with ProseMirror.
        await wait(450);
        if (editor !== editorNow() || read(editor) || busy()) continue;
        editor.focus({ preventScroll: true });
        attempts++;
        if (editor.isContentEditable) {
          const range = document.createRange();
          range.selectNodeContents(editor);
          const selection = getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          const data = new DataTransfer();
          data.setData('text/plain', text);
          editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
          await wait(120);
          if (editor !== editorNow()) continue;
          if (!read(editor)) document.execCommand('insertText', false, text);
        } else {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, text);
          editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
        }
        inserted = true;
        await wait(350);
        continue;
      }
      if (!inserted || read(editor) !== expected) {
        return { error: 'ChatGPT has an unsent draft. Check it before asking again.' };
      }
      const form = editor.closest('form');
      const submit = form?.querySelector('button[type="submit"][aria-label^="Send" i]');
      const button = submit && visible(submit) ? submit : find('[data-testid="send-button"], #composer-submit-button:not([data-testid*="voice"]):not([data-testid*="stop"]), button[aria-label^="Send message" i], button[aria-label^="Send prompt" i]');
      if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true'
          || /voice|dictat|stop/i.test(button.getAttribute('aria-label') || '')) continue;
      const before = userCount();
      button.click();
      // Never click twice if a slow response leaves the draft on screen.
      for (let n = 0; n < 70; n++) {
        await wait(150);
        if (busy() || userCount() > before) return { ok: true };
        if (n >= 6 && editorNow() && !read(editorNow()) && location.pathname.includes('/c/')) return { ok: true };
      }
      return { error: 'Could not confirm submission. Check the conversation before sending again.' };
    }
    return { error: 'ChatGPT is not ready. Check sign-in or the draft in the panel.' };
  } finally { delete window.__kodabraSending; }
}
