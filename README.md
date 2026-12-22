<div align="center">
  <img src="icons/icon128.png" width="76" alt="">
  <h1>Kodabra Reader</h1>
  <p><strong>Read a book. Mark up a paper. Turn the useful parts into notes.</strong></p>
  <p>A PDF editor, ebook and comic reader, and Markdown workspace for Chromium browsers.</p>
  <p><a href="https://github.com/mthlpbs/Kodabra-Reader/releases"><strong>Download from GitHub Releases ↗</strong></a> · <a href="#installation">Install</a> · <a href="#shortcuts">Shortcuts</a> · <a href="LICENSE">MIT license</a></p>
</div>

![Kodabra Library showing twelve illustrated field guides, reading history and the Merge PDFs and Split PDF tools](docs/images/library.png)

**Try this with a research paper.** Open a PDF, drag a box around a table and choose **Copy area as → Markdown table**. Open **New Markdown** from Home, paste the table and click the eye icon to see it rendered alongside your notes.

[Library](#library) · [PDF](#pdf) · [Books](#books) · [Comics](#comics) · [Markdown](#markdown) · [Copy and OCR](#copy-and-ocr) · [Web and audio](#web-and-audio) · [Windows](#windows-companion)

## Installation

1. Go to **[Releases](https://github.com/mthlpbs/Kodabra-Reader/releases)** and choose the versioned **KodabraReader** ZIP under **Assets**. Extract it to a permanent folder. The release ZIP includes the runtime libraries.
2. Open your Chromium browser’s **Extensions** menu and select **Manage extensions**. Enable **Developer mode**, choose **Load unpacked** and select the folder containing `manifest.json`.
3. In the setup guide, choose a theme and decide whether Kodabra should open supported web links and local files automatically. Both switches start on and work independently.
4. For local file links, open **Connect your files → Open extension details** and enable **Allow access to file URLs**. Kodabra returns to the same setup step. Choose **Open library** to finish.

The extension targets Chromium 120 or newer. A signed CRX is also available in builds for browsers that permit direct installation. To revisit the guide, open **Settings → General → Setup guide**.

<details>
<summary><strong>See the first-run guide</strong></summary>

![The setup guide with a book preview, six theme choices, automatic opening switches and optional reading breaks](docs/images/setup.png)

</details>

<details>
<summary><strong>Install from source or build a release</strong></summary>

If a packaged release is unavailable, use a checkout of this repository. From the project root, run `.\setup.ps1` in PowerShell or `sh setup.sh` on macOS or Linux to fetch the reader dependencies. Load the project folder using step 2 above. Keep the bundled assets in `lib/` alongside the source.

| Task | Command |
| --- | --- |
| Rebuild Markdown dependencies | Run `npm ci`, then `npm run build` inside `tools/markdown` |
| Build the Windows companion and installer ZIP | Run `.\windows-shell\build-windows.ps1` on a Windows build machine |
| Package the extension | Run `node tools/package-release.cjs` from the root with the matching release key and companion build |

The packager checks the release ID against the companion and writes the ZIP, CRX, setup archive and SHA-256 checksums to `dist/`. Contributors can use **Load unpacked** without a signing key.

</details>

## Library

Open a file, paste a URL, drop a folder onto Home or start a blank Markdown document. **Library** keeps the latest 30 linked documents close at hand. **History** gives you a separate list of previous reads.

- **Find a document.** Search by name, scan covers and progress in Grid, or compare dates, types and sizes in Details. Protected PDFs have a lock badge. Files without previews use a format icon.
- **Arrange folders.** Add a folder or local path, browse subfolders, refresh a directory and reorder sidebar folders with drag and drop or **Move up / Move down**. Each directory remembers its view and sort order.
- **Keep the original in place.** Library entries point to the source file, file handle or web address. If a file moves, reopen it from its new location. Removing a library entry leaves the original file in place.
- **Work with web documents.** Follow loading progress in the reader. Use **Download** in the header when you want a local copy.

## PDF

![Tidal Lines open in the PDF editor with a page thumbnail sidebar, markup tools and zoom controls](docs/images/pdf.png)

**Read and navigate.** Switch between single and two-page layouts, fit the width or page, zoom with Ctrl and the wheel, or enter full screen. Search text, follow links and use the outline, thumbnail strip and notes panel. Supported citations, footnotes and cross-references lead to previews or destinations with a shortcut back.

**Mark up a page.** Highlight, underline, strike through, draw freehand or add shapes, arrows, text boxes, sticky notes, images and stamps. Draw, type or upload a signature and save it for reuse. Adjust color, opacity, type and alignment. Duplicate, arrange, erase, undo or redo changes.

**Edit and save.** Press **E** to edit a paragraph or diagram label. Select part of the text to format it. Replace flattened labels, edit supported graphics and resize ruled tables. Fill text fields, checkboxes, radio buttons and dropdowns, optionally flatten forms, restore draft edits, export notes to Markdown, save a PDF or print.

| Task | Where to start |
| --- | --- |
| Combine parts of several papers | **Home → Tools → Merge PDFs**. Choose page ranges for each file, arrange the files and save the result. |
| Divide a book into chapters | **Home → Tools → Split PDF**. Split after a page, every few pages or by custom ranges. For example, `1-4, 5-12` creates two files. |
| Clean up scanned PDFs or page photos | **Home → Tools → Restore scans**. Straighten pages, correct perspective, soften shadows, crop, balance margins across pages, adjust per-page angle or shift, and apply live filters (**Natural**, **Auto**, **Vivid**, **Grayscale**, **B&W**, **Old paper**). |
| Password-protect a PDF | **Home → Tools → Encrypt PDF**. Add AES-256 encryption with an open password and optional printing, editing and copying permissions. |
| Unlock a protected PDF | **Home → Tools → Decrypt PDF**. Remove open passwords and permission restrictions from AES-256, AES-128 or RC4 PDFs. |
| Rearrange an open document | In **Pages**, select thumbnails, drag to reorder, rotate, extract, delete, add a blank page or insert another PDF. |
| Correct document information | Choose **Edit PDF metadata** from the library context menu or the reader’s **⋯** menu. Edit title, author, subject, keywords and creator. |

> **PDF limits** · Password-protected PDFs open read-only with the correct password, or can be unlocked via **Home → Tools → Decrypt PDF**. Existing text edits cover and replace content visually within a fixed layout. Whiteout is unsuitable for removing confidential information. Some added text, including non-Latin scripts, may be rendered as an image.

## Books

![A two-column FB2 chapter in Sepia with the current chapter beneath the title and page controls at the lower right](docs/images/book.png)

Read **EPUB, MOBI, PRC, compatible AZW, FB2, FBZ, FB2.zip and TXT** in one or two columns or as a continuous scroll.

- Tune the font, size, spacing, margins, alignment, paragraph indents and publisher styling. Zoom reflows the text.
- Follow the current chapter in the header and contents tree. Navigate by keyboard, wheel, swipe, click zones, progress slider or page number. Resume at your last position and check estimated time remaining.
- Search across chapters, preview footnotes, bookmark pages, highlight in several colors, underline passages, add notes and export highlights.
- Start listening at a paragraph and follow the highlighted text across pages and chapters.

DRM-protected ebooks, HUFF/CDIC-compressed MOBI and pure KF8/AZW3 files are unsupported.

## Comics

**CBZ · CBR · CB7** — Read a single page, a two-page spread or a vertical webtoon. Keep covers separate, accommodate wide spreads and switch to right-to-left manga order. Browse the page strip, fit width or height, zoom to original size and copy or save individual pages.

**Translate a conversation.** Right-click a page to translate it once, or choose **Translate → Translate as I read**. Kodabra recognizes English dialogue on your device and sends the extracted text to Google Translate. As you move through the comic, it prepares up to five more pages. Edit a caption, switch back to original artwork or choose conversational Sinhala for Sinhala translations.

## Markdown

![Markdown workspace with a heading outline, editable source and a live preview of a Mermaid diagram, table and LaTeX equation](docs/images/markdown.png)

Open **MD, MARKDOWN, MDOWN, MKD or MKDN** files. Use **Read** for the finished document and **Edit** for the source. In Edit, the eye icon opens a synchronized preview. Files opened through the Windows companion start in Read.

| In the editor | What you can do |
| --- | --- |
| Structure | Navigate the live outline, search the document, inspect content, fold sections and jump from preview to source. |
| Formatting | Insert headings, emphasis, underline, strikeout, highlights, inline code, superscript, subscript, lists, tasks, quotations, callouts and dividers. |
| References and media | Build a table, add links, footnotes and images, or include fenced code and supported HTML such as expandable sections. |
| Equations | Compose inline or display LaTeX with templates, symbols and a rendered preview. |
| Diagrams | Start with a Mermaid template, edit its source, preview the diagram and copy the source or SVG. |
| Review | Check Markdown, LaTeX and Mermaid issues. Switch between GitHub and VS Code color schemes or turn syntax coloring off. |

## Copy and OCR

Drag from an empty part of a page to draw a rectangle. Check the highlighted content, then right-click and choose **Copy area as** or **Save area as**. Available formats depend on what the reader finds.

| Selected content | Useful output |
| --- | --- |
| Text | Plain text or Markdown |
| Table | An editable table for a spreadsheet, HTML or a Markdown table |
| Vector artwork | SVG or a Word drawing (EMF) for supported shapes and tables |
| An illustration or mixed region | PNG, JPEG, WebP, AVIF or JPEG XL |
| Equation or connected flowchart | Copy as LaTeX or Mermaid.js when source or recognizable structure is available |
| Scan or image of text | **Recognize text (English)** creates selectable words on the page. Select them to copy, listen, define or translate. Press **Esc** to dismiss. |

English OCR runs locally. **Google Lens** sends the selected image to Google for visual search. Check inferred equations and diagram connections before reusing them. A scan may contain no recoverable vector shapes or editable source.

## Web and audio

- **Select text.** The compact floating toolbar reads it aloud, looks it up, translates it, searches the web, or sends the selection to ChatGPT when you click **Ask ChatGPT**, and adapts automatically to the light or dark surface behind your selection on websites and inside the reader. Search and ChatGPT each reuse their own built-in browser panel. Switching between them minimizes the previous panel and keeps the conversation or results available. Drag each site icon to reposition it. Define appears for single words only. Enable **Read aloud with ElevenLabs** in Settings after adding a key to use a cloud voice instead of system speech. Turn on **Selection toolbar on websites** to use it outside Kodabra. Highlight stays in the reader.
- **Look something up without losing your place.** Choose a search engine or add your own. Open supported links in a resizable web popup with navigation, pinning, full screen and desktop, tablet or phone layouts. Built-in browser popups (Search, Ask ChatGPT, Google Lens and framed links) load in isolated `credentialless` frames without reading or sharing your browser cookies, and filter ads inside framed pages. Some sites prevent embedding.
- **Listen while reading.** Choose a voice, adjust speed and pitch, pause or resume, and follow the current passage with theme-aware highlighting. Optional ElevenLabs integration adds voice and model selection, stability, similarity and usage information.

### Reading comfort

Use **Adaptive** to follow your system appearance with white pages, or pick **Light**, **Sepia**, **Parchment**, **Dark** or **Black**. Match the interface to the page color or set them independently. In dark PDFs, **Keep image and graphic colors** preserves artwork where supported.

Use full screen, hide controls while reading, display the clock or adjust zoom from the bottom corner. Swipe horizontally between sidebar sections and double-click the reading surface to dismiss the sidebar. Optional **Reading breaks** offer a configurable interval, rest duration and breathing guide. They start turned off.

## Windows Companion

The optional Desktop Companion connects File Explorer to your selected browser. It adds document thumbnails with format badges, protected PDF indicators, file associations and support for local images referenced by Markdown files.

1. Open **Settings → Desktop** or the second step of the setup guide.
2. Choose **Download setup**, extract `KodabraReader-Setup.zip` and run the enclosed Kodabra Reader installer.
3. Select your browser in the installer. Return to the guide to see the connection status. Use **Check again** if needed.

You can also get the [standalone setup archive from Releases](https://github.com/mthlpbs/Kodabra-Reader/releases). Use **Settings → Desktop** to refresh, reinstall or uninstall the companion. Windows also lists it under **Installed apps**.

## Shortcuts

| Keys | Action |
| --- | --- |
| `Alt+Shift+R` · `Ctrl+O` | Open Kodabra · Open a file |
| `F4` | Toggle the sidebar |
| `Alt+↑` · `Alt+↓` | Move a focused library folder up or down |
| `←` · `→` · `Space` | Navigate paged books and comics |
| `B` | Bookmark an ebook page |
| `Ctrl+E` | Switch Markdown between Read and Edit |
| `Ctrl+wheel` | Zoom in or out |
| `Ctrl+S` · `Ctrl+P` | Save · Print a PDF |
| `Ctrl+Z` · `Ctrl+Y` | Undo · Redo |

<details>
<summary><strong>PDF tool keys</strong></summary>

| Keys | Tools, in order |
| --- | --- |
| `V` · `H` · `E` | Select text, annotations or an area · Pan · Edit text |
| `Alt+H` · `P` | Highlight · Pen |
| `R` · `O` · `L` · `A` | Rectangle · Ellipse · Line · Arrow |
| `T` · `N` · `I` · `S` | Text box · Note · Image · Signature |
| `W` · `X` | Whiteout · Eraser |
| `Delete` · `Ctrl+D` | Delete · Duplicate the selected annotation |

</details>

## Where your data goes

Library links, thumbnails, progress, drafts and saved signatures can remain in local browser storage. The browser may synchronize preferences and book settings across devices. The Windows companion passes file information to the extension through a local connection.

Scan restoration and PDF encryption/decryption run completely offline on your device. Built-in web popups do not read or share your browser cookies. Online documents and linked resources contact their hosts. Translation sends text to Google, dictionary lookup sends the term to DictionaryAPI or Google, and visual search sends the selected image to Google Lens. ElevenLabs receives your API key and requested text when you use its voices. The extension keeps the key in local storage. The web popup downloads updates for EasyList, EasyPrivacy and [additional ad filters](https://github.com/brave/adblock-lists).

## License

Kodabra Reader’s original code is available under the [MIT License](LICENSE). Bundled libraries, fonts, models and filter lists retain their respective licenses — including [Papero Engine](https://github.com/joshpuckett/papero-engine) (MIT) and [qpdf-wasm](https://github.com/neslinesli93/qpdf-wasm) (ISC). See the [Markdown dependency notices](lib/markdown/NOTICES.txt) and [image codec notes](lib/image-codecs/README.md).

<div align="center">
  <a href="https://github.com/mthlpbs/Kodabra-Reader/releases"><strong>Get Kodabra Reader ↗</strong></a>
</div>
