import { SUPPORTED_EXT_MAP } from './folder-filter.js';

export const onlineRuleIds = [1001, 1002, 1003, 1004];

export function onlineRules(viewerUrl, supportsHeaders) {
  // Match the path, never an extension inside a query, a subframe, or the
  // reader's own fetch. boot-head.js encodes the full URL as one parameter.
  // Let the document host handle inline text on older Chromium versions.
  const extensions = Object.keys(SUPPORTED_EXT_MAP).filter(ext =>
    ext !== 'pdf' && (supportsHeaders || !['md', 'txt'].includes(SUPPORTED_EXT_MAP[ext])));
  extensions.push('fb2\\.zip');
  const rule = (id, formats, conditions) => ({
    id, priority: 1,
    action: { type: 'redirect', redirect: { regexSubstitution: viewerUrl + '?online=\\0' } },
    condition: {
      resourceTypes: ['main_frame'], requestMethods: ['get'],
      regexFilter: '^https?://[^/?#]+/[^?#]*\\.(' + formats + ')(\\?[^#]*)?$',
      isUrlFilterCaseSensitive: false,
      ...conditions,
    },
  });
  const skipPages = supportsHeaders ? {
    excludedResponseHeaders: [{ header: 'content-type', values: ['text/html*', 'application/xhtml+xml*'] }],
  } : {};
  const rules = [rule(onlineRuleIds[0], extensions.join('|'), skipPages)];
  // Keep inline PDFs at their original web address using pdf-host.js.
  if (supportsHeaders) rules.push(rule(onlineRuleIds[1], 'pdf', {
    ...skipPages, responseHeaders: [{ header: 'content-disposition', values: ['attachment*'] }],
  }));
  if (supportsHeaders) {
    // Download endpoints can put the only filename in Content-Disposition.
    const filenames = [...Object.keys(SUPPORTED_EXT_MAP), 'fb2.zip'].flatMap(ext =>
      ['attachment*filename*=*.' + ext, 'attachment*filename*=*.' + ext + '"', 'attachment*filename*=*.' + ext + '";*']);
    const web = { ...skipPages, regexFilter: '^https?://.+$' };
    rules.push(rule(onlineRuleIds[2], '', {
      ...web, responseHeaders: [{ header: 'content-disposition', values: filenames }],
    }));
    rules.push(rule(onlineRuleIds[3], '', {
      ...web, responseHeaders: [{ header: 'content-type', values: [
        'application/epub+zip*', 'application/x-mobipocket-ebook*', 'application/x-fictionbook+xml*',
        'application/vnd.comicbook+zip*', 'application/vnd.comicbook-rar*', 'application/x-cbz*', 'application/x-cbr*',
      ] }],
    }));
  }
  return rules;
}
