export async function openEpubPackage(input) {
  const zip = await JSZip.loadAsync(input);
  const fileOf = (path) => {
    let decoded = path;
    try { decoded = decodeURIComponent(path); } catch { /* try the literal path */ }
    return zip.file(path) || zip.file(decoded) ||
      zip.file(Object.keys(zip.files).find((key) => key.toLowerCase() === decoded.toLowerCase()) || '\0');
  };
  const text = async (path) => {
    const file = fileOf(path);
    if (!file) throw new Error('Missing file in EPUB: ' + path);
    return file.async('string');
  };
  const xml = (value, type = 'application/xml') => new DOMParser().parseFromString(value, type);
  const container = xml(await text('META-INF/container.xml'));
  const opfPath = container.getElementsByTagNameNS('*', 'rootfile')[0]?.getAttribute('full-path');
  if (!opfPath) throw new Error('Invalid EPUB (no package file)');
  const opf = xml(await text(opfPath));
  if (opf.documentElement.localName !== 'package') throw new Error('Invalid EPUB package file');
  return { zip, fileOf, text, xml, opf, opfPath };
}

const DC_NAMESPACE = 'http://purl.org/dc/elements/1.1/';
const DESCRIPTION_FIELDS = [
  ['Title', 'title'],
  ['Author', 'creator'],
  ['Contributor', 'contributor'],
  ['Publisher', 'publisher'],
  ['Language', 'language'],
  ['Subject', 'subject'],
  ['Publication date', 'date'],
  ['Description', 'description'],
  ['Rights', 'rights'],
];

const PACKAGE_FIELDS = new Map([
  ['dcterms:modified', 'Modified on'],
  ['belongs-to-collection', 'Collection'],
  ['collection-type', 'Collection type'],
  ['group-position', 'Position in collection'],
  ['calibre:series', 'Series'],
  ['calibre:series_index', 'Series number'],
  ['rendition:layout', 'Layout'],
  ['rendition:orientation', 'Orientation'],
  ['rendition:spread', 'Spread'],
  ['rendition:flow', 'Flow'],
  ['schema:accessibilitySummary', 'Accessibility summary'],
  ['schema:accessMode', 'Access mode'],
  ['schema:accessibilityFeature', 'Accessibility features'],
  ['schema:accessibilityHazard', 'Accessibility hazards'],
]);

export function readEpubProperties(opf) {
  const pkg = opf.documentElement;
  const metadata = [...(opf.getElementsByTagNameNS('*', 'metadata')[0]?.children || [])];
  const spine = opf.getElementsByTagNameNS('*', 'spine')[0];
  const dc = (name) => metadata
    .filter((el) => el.namespaceURI === DC_NAMESPACE && el.localName === name)
    .map((el) => el.textContent.trim()).filter(Boolean);
  const metaRows = new Map();
  const additional = new Map();
  const add = (rows, label, value) => {
    if (!value) return;
    if (!rows.has(label)) rows.set(label, new Set());
    rows.get(label).add(value);
  };

  for (const el of metadata) {
    if (el.localName === 'meta') {
      const key = el.getAttribute('property') || el.getAttribute('name');
      const value = (el.getAttribute('content') ?? el.textContent).trim();
      const label = PACKAGE_FIELDS.get(key);
      if (label) add(metaRows, label, value === 'pre-paginated' && key === 'rendition:layout' ? 'Fixed layout' : value);
      else if (key && key !== 'cover') {
        const target = el.getAttribute('refines');
        const context = target?.startsWith('#') && opf.getElementById(target.slice(1))?.textContent.trim();
        add(additional, context ? `${key} (${context})` : key, value);
      }
    } else if (el.localName === 'link') {
      add(additional, el.getAttribute('rel') || 'Related resource', el.getAttribute('href'));
    } else if (el.namespaceURI === DC_NAMESPACE &&
        !DESCRIPTION_FIELDS.some(([, name]) => name === el.localName) &&
        !['identifier', 'source'].includes(el.localName)) {
      add(additional, el.localName, el.textContent.trim());
    }
  }
  const toRows = (rows) => Array.from(rows, ([label, values]) => [label, [...values]]);
  const description = DESCRIPTION_FIELDS.map(([label, name]) => [label, dc(name)])
    .filter(([label, entries]) => entries.length || ['Title', 'Author', 'Language'].includes(label));
  return {
    title: dc('title')[0],
    author: dc('creator'),
    description,
    advanced: [
      ['EPUB version', pkg.getAttribute('version')],
      ['Identifier', dc('identifier')],
      ['Spine items', spine?.getElementsByTagNameNS('*', 'itemref').length],
      ...[['Source', dc('source')], ['Reading direction', spine?.getAttribute('page-progression-direction')]]
        .filter(([, value]) => value?.length),
      ...toRows(metaRows),
    ],
    additional: toRows(additional),
  };
}
