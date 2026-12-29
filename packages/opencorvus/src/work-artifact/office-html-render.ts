import { BrowserRuntime } from "@/browser/runtime"
import { BROWSER_FAILURE_PRELUDE } from "@/browser/runtime/sidecar-policy"
import { sidecarLaunchOptions } from "@/browser/runtime/sidecar-launch"
import { runExplicitBrowserNodeSidecar, type BrowserNodeSidecarAuthority } from "@/browser/runtime/node-executor"
import type { SessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Log } from "@/util/log"
import z from "zod"
import fs from "node:fs/promises"
import path from "node:path"
import pdfReader from "pdfjs-dist/build/pdf.min.mjs" with { type: "text" }
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs" with { type: "text" }
import pagedScript from "pagedjs/dist/paged.polyfill.js" with { type: "text" }
import pagedLicense from "pagedjs/LICENSE.md" with { type: "text" }
import pagedPackage from "pagedjs/package.json"
import type { officeChartValueLabels } from "./office-chart"

// This is a product document renderer. It does not connect to a user browser,
// navigate a website, or run the application's UI acceptance probes.
const renderScript = String.raw`
${BROWSER_FAILURE_PRELUDE}
const { chromium } = require(process.argv[3]);
const fs = require('node:fs/promises');
const path = require('node:path');
const input = JSON.parse(Buffer.from(process.argv[2], 'base64').toString('utf8'));
const startedAt = Date.now();
const completed = (stage, detail = {}) => process.stderr.write(JSON.stringify({
  renderer: 'office-html', stage, elapsedMs: Date.now() - startedAt, ...detail,
}) + '\n');
completed('modules-loaded');
(async () => {
  let browser;
  try {
    browser = await chromium.launch(input.launchOptions);
    completed('browser-launched');
    const context = await browser.newContext({ viewport: { width: 1600, height: 1200 },
      acceptDownloads: false, serviceWorkers: 'block' });
    await context.route('**/*', route => route.abort('blockedbyclient'));
    const page = await context.newPage();
    // Network requests are intentionally blocked for offline Office documents.
    const failures = [];
    page.on('pageerror', error => failures.push(browserFailure('pageerror', '') + ' ' + error.message));
    completed('page-created');
    page.setDefaultTimeout(input.timeoutMs);
    const html = await fs.readFile(input.htmlPath, 'utf8');
    // DOCX uses a single paged-media engine. Parse without executing OfficeCLI's
    // interactive pager; late CSS cannot repair pages it has already split.
    const content = input.format === 'docx' || input.format === 'pptx' ? await page.evaluate(({html,format}) => {
      const document = new DOMParser().parseFromString(html, 'text/html');
      document.querySelectorAll('script').forEach(script => script.remove());
      if (format === 'pptx') {
        for (const element of document.querySelectorAll('*')) for (const name of element.getAttributeNames())
          if (name.toLowerCase().startsWith('on')) element.removeAttribute(name);
        const slides = Array.from(document.querySelectorAll('.main > .slide-container > .slide-wrapper > .slide'));
        document.body.replaceChildren(...slides);
      }
      // The document element excludes the doctype. Keep standards mode when
      // reloading sanitized Office HTML, including block line-height semantics.
      return '<!DOCTYPE html>\n' + document.documentElement.outerHTML;
    }, {html,format:input.format}) : html;
    await page.setContent(content, { waitUntil: 'load', timeout: input.timeoutMs });
    if (input.chartLabelsPath) {
      const charts = JSON.parse(await fs.readFile(input.chartLabelsPath, 'utf8'));
      await page.evaluate(({ charts, format }) => {
        const byPath = new Map(charts.map(chart => [chart.path, chart]));
        const plots = Array.from(document.querySelectorAll('svg')).filter(svg => svg.querySelector('text.chart-data-label'));
        // Word charts live inside paragraphs. Its native query and document
        // use the same drawing order. Slides and worksheets expose exact paths.
        if (format === 'docx' && plots.length !== charts.length)
          throw new Error('Office document chart labels differ from the native inventory');
        for (const [index, plot] of plots.entries()) {
          const chart = format === 'docx' ? charts[index] : byPath.get(plot.closest('[data-path]')?.dataset.path);
          if (!chart?.labels.length) continue;
          const nodes = plot.querySelectorAll('text.chart-data-label');
          // A complete single series has source order even when the SVG has
          // already rounded its labels. Multiple series may be interleaved.
          const ordered = chart.singleSeries && nodes.length === chart.labels.length;
          const values = new Map(chart.labels.map(label => [label.value, label]));
          for (const [point, node] of nodes.entries()) {
            const raw = node.textContent.trim().replace(/[,¥$]/g, '');
            const value = raw.endsWith('%') ? Number(raw.slice(0, -1)) / 100 : Number(raw);
            const label = ordered ? chart.labels[point] : raw && values.get(value);
            if (!label) continue;
            node.textContent = label.text;
            if (label.color) node.setAttribute('fill', label.color);
          }
        }
      }, { charts, format: input.format });
    }
    await page.evaluate(async () => { await document.fonts.ready; });
    completed('content-loaded');
    await page.addStyleTag({ content: '* { animation: none !important; transition: none !important; } .page { transform: none !important; } .sheet-content { display:block !important; overflow:visible !important; flex:none !important; width:max-content; } .table-wrapper { overflow:visible !important; max-height:none !important; flex:none !important; } .sheet-content caption { position:static; clip:auto; width:auto; height:auto; padding:10px; text-align:left; font-size:16px; font-weight:600; }' });
    // On Windows the default Office faces can resolve Han characters to
    // DengXian glyphs shared with CJK radicals. Skia then writes the radical
    // into the PDF's ToUnicode map. Select distinct glyphs before pagination
    // so the review images and PDF share both layout and source text.
    if (process.platform === 'win32' && input.format !== 'pptx') {
      await page.evaluate(async () => {
        const defaults = new Set(['等线', 'dengxian', 'calibri', 'calibri light', 'segoe ui', 'times new roman']);
        const targets = new Map();
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const text = walker.currentNode;
          const parent = text.parentElement;
          if (!parent || targets.has(parent) || !/[\u3400-\u4dbf\u4e00-\u9fff]/u.test(text.data)) continue;
          const family = getComputedStyle(parent).fontFamily;
          const primary = family.split(',')[0].trim().replace(/["']/g, '').toLowerCase();
          if (defaults.has(primary)) targets.set(parent, family);
        }
        if (!targets.size) return;
        const unicodeRange = 'U+3400-4DBF, U+4E00-9FFF';
        for (const [weight, face] of [['400', 'Microsoft YaHei'], ['700', 'Microsoft YaHei Bold']]) {
          document.fonts.add(new FontFace('OfficePreviewHan', 'local("' + face + '")', { weight, unicodeRange }));
        }
        for (const [parent, family] of targets) parent.style.fontFamily = 'OfficePreviewHan, ' + family;
        await document.fonts.ready;
      });
    }
    if (input.format === 'pptx') await page.addStyleTag({ content:
      'html,body {margin:0!important;padding:0!important;background:white!important;overflow:visible!important;}' +
      '.slide {margin:0!important;transform:none!important;box-shadow:none!important;flex-shrink:0!important;}' });
    // Review images must expose each literal cell's content. The interactive
    // Office view clips fixed-height cells; retain its columns and typography
    // while letting review rows grow to fit wrapped text, as the PDF does.
    if (input.format === 'xlsx') {
      // Keep the native worksheet caption and expose its actual name as a
      // heading for the browser's tagged PDF outline.
      await page.evaluate(() => {
        for (const caption of document.querySelectorAll('.sheet-content caption')) {
          const heading = document.createElement('h1');
          heading.style.margin = '0';
          heading.style.font = 'inherit';
          heading.append(...caption.childNodes);
          caption.append(heading);
        }
      });
      await page.addStyleTag({ content:
        'html, body, .sheet-slider { height:auto !important; min-height:0 !important; overflow:visible !important; } .sheet-slider { display:block !important; }' +
        // Native row heights are minima in table layout. Preserve the source
        // column padding so labels that fit in Excel still fit in print.
        '.sheet-content td { white-space:pre-wrap !important; overflow:visible !important; text-overflow:clip !important; overflow-wrap:anywhere; padding-block:5px !important; } .sheet-content td .spill-text { white-space:pre-wrap !important; overflow:visible !important; max-width:100% !important; }' +
        // Interactive sticky headers paint relative to the capture viewport.
        // Whole-sheet review and PDF pages retain their ordinary grid positions.
        '.sheet-content .col-header, .sheet-content .row-header { position:static !important; }' +
        // Interactive worksheet navigation can cover a full-sheet capture after
        // it scrolls into view. Static review keeps the real caption instead.
        '.sheet-tabs { display:none !important; }' });
      // Visible captions and content-sized rows move the review grid. Bind each
      // native chart's origin to its actual source cell after that reflow while
      // retaining the source drawing dimensions and the native SVG itself.
      const maxSheetWidth = await page.evaluate(() => {
        const groups = new Map();
        for (const chart of document.querySelectorAll('.sheet-content .chart-container')) {
          const carrier = chart.parentElement;
          const wrapper = carrier?.parentElement;
          const table = wrapper?.querySelector(':scope > table');
          const row = Number(carrier?.getAttribute('data-from-row'));
          const column = Number(carrier?.getAttribute('data-from-col'));
          const cell = table?.tBodies[0]?.rows[row]?.cells[column + 1];
          if (!carrier?.hasAttribute('data-from-row') || !carrier.hasAttribute('data-from-col') ||
              !Number.isInteger(row) || row < 0 || !Number.isInteger(column) || column < 0 || !cell)
            throw new Error('Office spreadsheet chart anchor does not resolve to a rendered source cell');
          const grid = wrapper.getBoundingClientRect();
          const target = cell.getBoundingClientRect();
          carrier.style.left = (target.left - grid.left + wrapper.scrollLeft - wrapper.clientLeft) + 'px';
          carrier.style.top = (target.top - grid.top + wrapper.scrollTop - wrapper.clientTop) + 'px';
          if (!groups.has(wrapper)) groups.set(wrapper, { table, carriers: [] });
          groups.get(wrapper).carriers.push(carrier);
        }
        let maxSheetWidth = 1600;
        for (const [wrapper, { table, carriers }] of groups) {
          wrapper.style.minWidth = Math.ceil(Math.max(table.offsetWidth,
            ...carriers.map(carrier => carrier.offsetLeft + Math.max(carrier.offsetWidth, carrier.scrollWidth)))) + 'px';
          wrapper.style.minHeight = Math.ceil(Math.max(table.offsetHeight,
            ...carriers.map(carrier => carrier.offsetTop + Math.max(carrier.offsetHeight, carrier.scrollHeight)))) + 'px';
        }
        for (const sheet of document.querySelectorAll('.sheet-content')) {
          const rect = sheet.getBoundingClientRect();
          const w = Math.ceil(Math.max(rect.width, sheet.scrollWidth));
          if (w > maxSheetWidth) maxSheetWidth = w;
        }
        return maxSheetWidth;
      });
      const wideViewport = Math.min(3200, Math.max(1600, maxSheetWidth + 48));
      if (wideViewport > 1600) {
        await page.setViewportSize({ width: wideViewport, height: 1200 });
      }
    }
    if (input.format === 'docx') {
      // OfficeCLI's HTML keeps the source header marker, while its interactive
      // pager owns row splitting. Project the canonical native row semantics
      // into standard paged-media markup before the single Paged.js pass.
      await page.evaluate(documentTables => {
        const tables = Array.from(document.querySelectorAll('.page-body > table'));
        if (tables.length !== documentTables.length)
          throw new Error('Office document table render count differs from the canonical source');
        tables.forEach((table, index) => {
          const rows = Array.from(table.rows);
          const sourceRows = documentTables[index].rows;
          if (rows.length !== sourceRows.length)
            throw new Error('Office document table render row count differs from the canonical source at table ' + (index + 1));
          rows.forEach((row, rowIndex) => {
            row.style.breakInside = sourceRows[rowIndex].keepTogether ? 'avoid' : 'auto';
          });
          const header = document.createElement('thead');
          const body = document.createElement('tbody');
          let headerEnd = 0;
          while (headerEnd < sourceRows.length && sourceRows[headerEnd].header) headerEnd++;
          for (const group of Array.from(table.children)) if (group.matches('thead,tbody,tfoot')) group.remove();
          header.append(...rows.slice(0, headerEnd));
          body.append(...rows.slice(headerEnd));
          if (headerEnd) table.append(header);
          table.append(body);
        });
      }, input.documentTables);
      const sections = await page.evaluate(() => {
        const allPages = Array.from(document.querySelectorAll('.page'));
        // OfficeCLI emits an empty carrier .page for standalone pagebreak paragraphs;
        // omit empty carrier pages so Paged.js does not materialize blank sheets.
        const pages = allPages.filter((page) => {
          const body = page.querySelector('.page-body');
          if (!body) return false;
          return body.textContent.trim().length > 0 || Boolean(body.querySelector('img,svg,table,canvas,object'));
        });
        if (!pages.length && allPages.length) pages.push(allPages[0]);
        const sections = pages.map((page, index) => {
          const style = getComputedStyle(page);
          return { name:'office-section-' + (index + 1), width:style.width, height:style.minHeight,
            margin:[style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].join(' ') };
        });
        // These empty elements locate blocks in the interactive editor. They
        // carry no document text and interrupt adjacent block break semantics.
        for (const page of pages) {
          for (const marker of page.querySelectorAll('.page-body > a:empty, .page-body > .wb, .page-body > .we'))
            if (!marker.textContent) marker.remove();
          // Replace OfficeCLI's static English TOC placeholder in review HTML/PDF
          // with a live outline of actual document headings while preserving the
          // genuine native Word auto-updating TOC field inside the .docx bytes.
          for (const p of Array.from(page.querySelectorAll('.page-body p'))) {
            if (p.textContent && p.textContent.trim() === 'Update field to see table of contents') {
              const allHeadings = Array.from(document.querySelectorAll('.page-body h1, .page-body h2, .page-body h3'));
              const tocPos = p;
              const entries = allHeadings.filter((h) => {
                const txt = (h.textContent || '').trim();
                if (!txt) return false;
                return Boolean(tocPos.compareDocumentPosition(h) & Node.DOCUMENT_POSITION_FOLLOWING);
              });
              if (entries.length > 0) {
                const list = document.createElement('div');
                list.className = 'office-toc-preview';
                let anchorIndex = 0;
                for (const h of entries) {
                  if (!h.id) h.id = 'office-toc-h-' + (++anchorIndex);
                  const row = document.createElement('a');
                  const tag = h.tagName.toLowerCase();
                  row.className = 'office-toc-preview__row office-toc-preview__' + tag;
                  row.setAttribute('href', '#' + h.id);
                  const label = document.createElement('span');
                  label.className = 'office-toc-preview__label';
                  label.textContent = (h.textContent || '').trim();
                  const leader = document.createElement('span');
                  leader.className = 'office-toc-preview__leader';
                  row.append(label, leader);
                  list.append(row);
                }
                p.replaceWith(list);
              }
            }
          }
          // Place running footer elements before .page-body so CSS Paged Media
          // running(officeFooter) activates on page 1 as well as subsequent pages.
          const bodyEl = page.querySelector('.page-body');
          if (bodyEl) {
            for (const footer of Array.from(page.querySelectorAll(':scope > .doc-footer'))) {
              page.insertBefore(footer, bodyEl);
            }
          }
          for (const field of Array.from(page.querySelectorAll('.doc-footer .page-num-field, .doc-header .page-num-field'))) {
            field.textContent = '';
          }
          for (const backlink of Array.from(page.querySelectorAll('a'))) {
            if (backlink.textContent?.trim() === '\u21a9' || backlink.matches('.footnote-backref, a[href^="#fnref"]')) {
              backlink.remove();
            }
          }
        }
        // Keep a chain of consecutive headings as one semantic block. The
        // paged-media engine can then retain the entire chain with the first
        // body lines, while leaving a long body paragraph free to fragment.
        for (const body of document.querySelectorAll('.page-body')) for (const first of Array.from(body.children)) {
          if (first.parentElement !== body || !first.matches('h1,h2,h3,h4,h5,h6')) continue;
          const headings = [first];
          let next = first.nextElementSibling;
          while (next && next.matches('h1,h2,h3,h4,h5,h6')) { headings.push(next); next = next.nextElementSibling; }
          if (headings.length > 1) {
            const group = document.createElement('div');
            group.className = 'office-heading-group';
            body.insertBefore(group, first);
            group.append(...headings);
          }
        }
        document.body.replaceChildren(...pages);
        pages.forEach((page, index) => { page.dataset.officeSection = sections[index].name; });
        return sections;
      });
      if (!sections.length || sections.length > input.maxUnits)
        throw new Error('Office source section count exceeds profile limits: ' + sections.length);
      const paper = sections[0];
      if (sections.some(section => section.width !== paper.width || section.height !== paper.height))
        throw new Error('Office document profile requires uniform physical page dimensions');
      // Paged.js derives physical sheet variables from the unnamed @page;
      // named rules alone only size the inner pagebox, leaving a Letter sheet.
      const firstPageRule = input.firstPageDifferent
        ? '\n@page :first {@top-center{content:none!important;}@bottom-center{content:none!important;}}\n@page ' + sections[0].name + ':first {@top-center{content:none!important;}@bottom-center{content:none!important;}}'
        : ''
      await page.addStyleTag({content: '@page {size:' + paper.width + ' ' + paper.height + ';margin:' + paper.margin + ';@top-center{content:element(officeHeader);width:100%;vertical-align:bottom;padding-bottom:14pt;}@bottom-center{content:element(officeFooter);width:100%;vertical-align:top;padding-top:14pt;}}\n' + sections.map(section =>
        '@page ' + section.name + ' {size:' + section.width + ' ' + section.height + ';margin:' + section.margin + ';@top-center{content:element(officeHeader);width:100%;vertical-align:bottom;padding-bottom:14pt;}@bottom-center{content:element(officeFooter);width:100%;vertical-align:top;padding-top:14pt;}}' +
        '.page[data-office-section="' + section.name + '"] {page:' + section.name + ';}'
      ).join('\n') + firstPageRule + '\n' +
        'html,body {padding:0!important;margin:0!important;background:white!important;}' +
        '.page {width:auto!important;min-height:0!important;height:auto!important;padding:0!important;margin:0!important;display:block!important;box-shadow:none!important;border-radius:0!important;overflow:visible!important;transform:none!important;}' +
        '.page::before {display:none!important;}.page-body {display:block!important;flex:none!important;}' +
        '.doc-header {position:running(officeHeader)!important;top:auto!important;bottom:auto!important;left:auto!important;right:auto!important;z-index:auto!important;width:100%!important;margin:0!important;padding:0!important;box-sizing:border-box!important;}' +
        '.doc-footer {position:running(officeFooter)!important;top:auto!important;bottom:auto!important;left:auto!important;right:auto!important;z-index:auto!important;width:100%!important;margin:0!important;padding:0!important;box-sizing:border-box!important;}' +
        '.pagedjs_margin-top-left,.pagedjs_margin-top-right,.pagedjs_margin-bottom-left,.pagedjs_margin-bottom-right {display:none!important;width:0!important;}' +
        '.pagedjs_margin-top-center,.pagedjs_margin-bottom-center {width:100%!important;max-width:100%!important;flex:1 1 100%!important;}' +
        '.pagedjs_margin-top-center > .pagedjs_margin-content,.pagedjs_margin-bottom-center > .pagedjs_margin-content {width:100%!important;}' +
        '.doc-header .page-num-field::after, .doc-footer .page-num-field::after {content:counter(page);}' +
        '.office-toc-preview {margin:6pt 0 12pt;display:flex;flex-direction:column;gap:5pt;}' +
        '.office-toc-preview__row {display:flex;align-items:baseline;gap:8pt;font-size:10.5pt;line-height:1.4;color:#1F2937;text-decoration:none;}' +
        '.office-toc-preview__row::after {content:target-counter(attr(href), page);flex:0 0 auto;font-variant-numeric:tabular-nums;font-weight:500;color:#475569;}' +
        '.office-toc-preview__h1 {font-weight:600;color:#0F172A;margin-top:3pt;}' +
        '.office-toc-preview__h2 {padding-left:14pt;color:#334155;}' +
        '.office-toc-preview__h3 {padding-left:28pt;font-size:9.8pt;color:#475569;}' +
        '.office-toc-preview__label {flex:0 1 auto;}' +
        '.office-toc-preview__leader {flex:1 1 auto;border-bottom:1px dotted #CBD5E1;min-width:20pt;transform:translateY(-2pt);}' +
        'h1,h2,h3,h4,h5,h6 {break-after:avoid;break-inside:avoid;}p {orphans:2;widows:2;}' +
        '.office-heading-group {break-after:avoid;break-inside:avoid;}' +
        '.pagedjs_page {background:white!important;margin:0!important;box-shadow:none!important;}'
      });
      await page.evaluate(() => {
        window.PagedConfig = {auto:false};
        // Paged.js 0.4.3's undisplayed filter treats an inline style without a
        // display value as hidden. Materialize the actual computed value so
        // ordinary Office typography participates in its break constraints.
        document.querySelectorAll('[style]').forEach(element => {
          if (!element.style.display) element.style.display = getComputedStyle(element).display;
        });
      });
      await page.addScriptTag({path:input.pagerPath});
      await page.evaluate(async () => { await window.PagedPolyfill.preview(); await document.fonts.ready; });
      // Paged.js rewrites pre-layout stylesheets during preview(); apply final
      // margin-box normalization afterwards so running headers/footers span the
      // full printable text width without right-edge clipping or center drift.
      await page.addStyleTag({content:
        '.pagedjs_margin-top,.pagedjs_margin-bottom {display:flex!important;grid-template-columns:none!important;}' +
        '.pagedjs_margin-top-left,.pagedjs_margin-top-right,.pagedjs_margin-bottom-left,.pagedjs_margin-bottom-right {display:none!important;width:0!important;flex:0 0 0!important;}' +
        '.pagedjs_margin-top-center,.pagedjs_margin-bottom-center {display:flex!important;width:100%!important;max-width:100%!important;flex:1 1 100%!important;justify-content:stretch!important;}' +
        '.pagedjs_margin-top-center > .pagedjs_margin-content,.pagedjs_margin-bottom-center > .pagedjs_margin-content {display:block!important;width:100%!important;max-width:100%!important;}' +
        '.pagedjs_margin-content .doc-header,.pagedjs_margin-content .doc-footer {position:static!important;top:auto!important;bottom:auto!important;left:auto!important;right:auto!important;width:100%!important;margin:0!important;padding:0!important;box-sizing:border-box!important;}' +
        '.pagedjs_margin-content .doc-header p,.pagedjs_margin-content .doc-footer p {margin:0!important;width:100%!important;}'
      });
      await page.evaluate(async () => { await document.fonts.ready; });
    }
    const selector = input.format === 'docx' ? '.pagedjs_page' : input.format === 'pptx' ? 'body > .slide' : '.sheet-content';
    const units = page.locator(selector);
    const count = await units.count();
    if (count < 1 || count > input.maxUnits) throw new Error('Office render unit count exceeds profile limits: ' + count);
    completed('layout-ready', { units: count });
    const renders = [];
    const printPages = [];
    let outputBytes = 0;
    const maxRenderWidth = input.format === 'xlsx' ? 3200 : 1600;
    const maxRenderHeight = input.format === 'xlsx' ? 6400 : 2400;
    for (let i = 0; i < count; i++) {
      const unit = units.nth(i);
      const box = await unit.boundingBox();
      if (!box || box.width < 1 || box.height < 1 || box.width > maxRenderWidth || box.height > maxRenderHeight)
        throw new Error('Office render dimensions exceed profile limits for unit ' + (i + 1));
      const name = 'office-unit-' + (i + 1) + '.png';
      if (failures.length) throw new Error(failures.join('\n'));
      const bytes = await unit.screenshot({ type:'png', animations:'disabled', timeout:input.timeoutMs });
      outputBytes += bytes.length;
      if (outputBytes > input.maxBytes) throw new Error('Office render output exceeds profile limits');
      await fs.writeFile(path.join(input.directory, name), bytes, { flag:'wx', mode:0o600 });
      completed('unit-written', { unit: i + 1, bytes: bytes.length });
      const render = { name, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
      renders.push(render);
      if (input.format === 'xlsx') {
        const pageName = 'office-sheet-' + (i + 1);
        await unit.evaluate((element, name) => { element.style.page = name; }, pageName);
        // The capture rounds both edges of a fractional sheet, not just its length.
        printPages.push('@page ' + pageName + ' { size:' + (render.width + 32) + 'px ' +
          (render.height + 32) + 'px; margin:16px; }');
      }
    }
    if (input.format === 'xlsx') await page.addStyleTag({content:
      printPages.join('\n') + '\n@media print { html, body, .sheet-slider { height:auto !important; min-height:0 !important; overflow:visible !important; } body, .sheet-slider { display:block !important; } .sheet-content { margin:0 !important; break-after:page; } .sheet-content:last-child { break-after:auto; } }'});
    if (input.format !== 'pptx') {
      const pdf = await page.pdf({ ...(input.format === 'docx' ? { format:'A4' } : {}),
        tagged:true, outline:true, printBackground:true, preferCSSPageSize:true });
      outputBytes += pdf.length;
      if (outputBytes > input.maxBytes) throw new Error('Office preview output exceeds profile limits');
      await fs.writeFile(path.join(input.directory, 'office-preview.pdf'), pdf, { flag:'wx', mode:0o600 });
      // Decode in an isolated, network-blocked page with the same PDF.js
      // runtime as the reader. Compare rendered pages, not volatile PDF metadata.
      const verifier = await context.newPage();
      try {
        const [reader, worker] = await Promise.all(['reader', 'worker'].map(name =>
          fs.readFile(path.join(input.directory, 'pdf-' + name + '.mjs'), 'utf8')));
        await verifier.evaluate(async ({ reader, worker }) => {
          const load = async source => {
            const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
            try { return await import(url); } finally { URL.revokeObjectURL(url); }
          };
          globalThis.pdfjsWorker = await load(worker);
          const { getDocument } = await load(reader);
          globalThis.openPreview = async data => getDocument({
            data: Uint8Array.from(atob(data), c => c.charCodeAt(0)),
            stopAtErrors: true, isEvalSupported: false,
          }).promise;
        }, { reader, worker });
        const prior = input.reviewedPath && await fs.readFile(input.reviewedPath);
        await verifier.evaluate(async ({ fresh, prior, count }) => {
          const current = await openPreview(fresh);
          const reviewed = prior && await openPreview(prior);
          if (current.numPages !== count || (reviewed && reviewed.numPages !== count))
            throw new Error('Office preview page count differs from rendered units');
          async function render(doc, number) {
            const page = await doc.getPage(number);
            const viewport = page.getViewport({ scale: 96 / 72 });
            const canvas = document.createElement('canvas');
            canvas.width = Math.ceil(viewport.width);
            canvas.height = Math.ceil(viewport.height);
            if (!canvas.width || !canvas.height || canvas.width * canvas.height > 40000000)
              throw new Error('Office preview page dimensions exceed render budget');
            try {
              // These pages are printed artifacts. Use PDF.js print scheduling on both
              // sides so display-frame yields cannot split antialiased chart edges.
              await page.render({ canvas, viewport, intent: 'print' }).promise;
              if (reviewed) return canvas.toDataURL();
            } finally {
              page.cleanup();
              canvas.width = canvas.height = 0;
            }
          }
          for (let number = 1; number <= count; number++) {
            const page = await render(current, number);
            if (reviewed && page !== await render(reviewed, number))
              throw new Error('Office preview differs from reviewed page ' + number);
          }
          await current.destroy();
          if (reviewed) await reviewed.destroy();
        }, { fresh: pdf.toString('base64'), prior: prior && prior.toString('base64'), count });
      } finally {
        await verifier.close();
      }
      completed('pdf-verified', { bytes: pdf.length, count });
    }
    process.stdout.write(JSON.stringify({ ok:true, version:browser.version() +
      (input.format === 'docx' ? '; pagedjs@' + input.pagerVersion + '; layout@9' : input.format === 'xlsx' ? '; xlsx-layout@11' : '; pptx-layout@2'),
      playwright_version:require(path.join(path.dirname(process.argv[3]), 'package.json')).version,
      node_version:process.versions.node, renders }));
  } catch (error) {
    process.stdout.write(JSON.stringify({ok:false,error:error instanceof Error ? error.message : String(error)}));
    process.exitCode = 1;
  } finally { if (browser) { await browser.close(); completed('browser-closed'); } }
})();
`

const Result = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    version: z.string().min(1),
    playwright_version: z.string().min(1),
    node_version: z.string().min(1),
    renders: z
      .array(
        z.object({
          name: z.string().regex(/^office-unit-[1-9][0-9]*\.png$/),
          width: z.number().positive(),
          height: z.number().positive(),
        }),
      )
      .min(1)
      .max(40),
  }),
  z.object({ ok: z.literal(false), error: z.string() }),
])

const log = Log.create({ service: "office-html-render" })

export function formatOfficeHtmlRenderFailure(input: { executablePath: string; rawError: string }): string {
  const lower = input.rawError.toLowerCase()
  const isBrowserLaunchFailure =
    lower.includes("browsertype.launch") ||
    lower.includes("requires a non-default data directory") ||
    lower.includes("executable doesn't exist")
  if (!isBrowserLaunchFailure) {
    return `Office HTML render failed: ${input.rawError}`
  }
  const classified = BrowserRuntime.classifyBrowserLaunchFailure({
    executablePath: input.executablePath,
    rawDetail: input.rawError,
    isolatedProfileSupplied: true,
  })
  return `Office HTML render failed: ${classified.message} ${classified.recoveryCommand}`
}

export async function renderOfficeHtml(
  input: {
    html: string
    reviewedPreview?: Buffer
    chartLabels: ReturnType<typeof officeChartValueLabels>
    directory: string
    executionAuthority: SessionExecutionAuthority | BrowserNodeSidecarAuthority
    abort: AbortSignal
    timeoutMs: number
    maxBytes: number
    maxUnits: number
  } & (
    | { format: "docx"; documentTables: readonly { rows: readonly { header: boolean; keepTogether: boolean }[] }[]; firstPageDifferent?: boolean }
    | { format: "pptx" | "xlsx" }
  ),
) {
  const authority =
    input.executionAuthority.kind === "task"
      ? { kind: "task" as const, taskID: input.executionAuthority.taskID, cwd: input.directory }
      : { kind: "host" as const, cwd: input.directory }
  const signal = AbortSignal.any([input.abort, AbortSignal.timeout(input.timeoutMs)])
  const htmlPath = path.join(input.directory, "office-render-input.html")
  await fs.writeFile(htmlPath, input.html, { flag: "wx", mode: 0o600, signal })
  const chartLabelsPath = input.chartLabels.some(chart => chart.labels.length)
    ? path.join(input.directory, "office-chart-labels.json") : undefined
  if (chartLabelsPath) await fs.writeFile(chartLabelsPath, JSON.stringify(input.chartLabels), { flag: "wx", mode: 0o600, signal })
  const pagerPath = input.format === "docx" ? path.join(input.directory, "office-pager.js") : undefined
  if (pagerPath) await fs.writeFile(pagerPath, `/*\n${pagedLicense}\n*/\n${pagedScript}`, { flag: "wx", mode: 0o600, signal })
  const reviewedPath = input.reviewedPreview ? path.join(input.directory, "reviewed-preview.pdf") : undefined
  if (input.format !== "pptx") {
    const options = { signal, flag: "wx", mode: 0o600 }
    await fs.writeFile(path.join(input.directory, "pdf-reader.mjs"), pdfReader, options)
    await fs.writeFile(path.join(input.directory, "pdf-worker.mjs"), pdfWorker, options)
    if (reviewedPath && input.reviewedPreview) await fs.writeFile(reviewedPath, input.reviewedPreview, options)
  }
  const launchOptions = await sidecarLaunchOptions(authority.kind === "task" ? authority : "host", input.timeoutMs)
  const rendered = await runExplicitBrowserNodeSidecar<unknown>(authority, {
    script: renderScript,
    payload: {
      ...input,
      html: undefined,
      reviewedPreview: undefined,
      reviewedPath,
      chartLabels: undefined,
      chartLabelsPath,
      htmlPath,
      pagerPath,
      pagerVersion: pagerPath ? pagedPackage.version : undefined,
      executionAuthority: undefined,
      abort: undefined,
      launchOptions,
    },
    signal,
    inactivityTimeoutMs: Math.min(input.timeoutMs, 45_000),
    label: "Work Artifact Office HTML renderer",
  })
  const result = Result.parse(rendered.result)
  if (!result.ok) {
    const formatted = formatOfficeHtmlRenderFailure({
      executablePath: launchOptions.executablePath,
      rawError: result.error,
    })
    if (formatted !== `Office HTML render failed: ${result.error}`) {
      log.warn("office html browser launch failed", {
        executablePath: launchOptions.executablePath,
        rawError: result.error,
      })
    }
    throw new Error(formatted)
  }
  if (rendered.exitCode !== 0) throw new Error(`Office HTML renderer exited ${rendered.exitCode}`)
  return result
}
