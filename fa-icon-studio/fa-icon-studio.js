(async () => {
  'use strict';

  // ============================================================
  // FONT AWESOME ICON STUDIO
  // Font Awesome Free 6.7.2
  // ============================================================

  const VERSION = '6.7.2';

  // The stylesheet is served from jsDelivr because raw.githubusercontent.com
  // answers with "text/plain" and nosniff, which browsers refuse to apply as CSS.
  const CSS_URL =
    `https://cdn.jsdelivr.net/npm/@fortawesome/fontawesome-free@${VERSION}/css/all.min.css`;

  // Icon metadata is only published in the GitHub repository, not in the npm package.
  const METADATA_URL =
    `https://raw.githubusercontent.com/FortAwesome/Font-Awesome/${VERSION}/metadata/icons.json`;

  const APP_ID = 'fa-icon-studio';
  const STYLE_ID = 'fa-icon-studio-style';

  const FONT_SPECS = [
    '900 24px "Font Awesome 6 Free"',
    '400 24px "Font Awesome 6 Free"',
    '400 24px "Font Awesome 6 Brands"'
  ];

  const STYLES = {
    solid: {
      label: 'Solid',
      family: '"Font Awesome 6 Free"',
      weight: 900,
      className: 'fa-solid'
    },
    regular: {
      label: 'Regular',
      family: '"Font Awesome 6 Free"',
      weight: 400,
      className: 'fa-regular'
    },
    brands: {
      label: 'Brands',
      family: '"Font Awesome 6 Brands"',
      weight: 400,
      className: 'fa-brands'
    }
  };

  // ============================================================
  // WAIT FOR THE DOCUMENT
  // document.body is null until the parser reaches it, so an early
  // injection would throw and leave nothing on the page.
  // ============================================================

  if (document.readyState === 'loading') {
    await new Promise(resolve =>
      document.addEventListener('DOMContentLoaded', resolve, { once: true })
    );
  }

  // ============================================================
  // CLEANUP
  // ============================================================

  document.getElementById(APP_ID)?.remove();
  document.getElementById(STYLE_ID)?.remove();

  // ============================================================
  // STATE
  // ============================================================

  const status = {
    stylesheet: false,
    metadata: false,
    fonts: false,
    parsed: 0,
    styles: {
      solid: 0,
      regular: 0,
      brands: 0
    },
    errors: []
  };

  let icons = new Map();
  let loaded = false;
  let selected = null;
  let activeStyle = 'all';

  // ============================================================
  // APPLICATION STYLES
  // ============================================================

  const style = document.createElement('style');

  style.id = STYLE_ID;

  style.textContent = `
    * {
      box-sizing: border-box;
    }

    html, body {
      margin: 0 !important;
      padding: 0 !important;
      width: 100%;
      height: 100%;
      overflow: hidden !important;
      background: #111827 !important;
    }

    body {
      font-family: Inter, system-ui, sans-serif !important;
    }

    #${APP_ID} {
      position: fixed;
      inset: 0;
      z-index: 2147483646;
      display: flex;
      flex-direction: column;
      background: #111827;
      color: #e5e7eb;
      font-size: 13px;
    }

    #${APP_ID} button,
    #${APP_ID} input,
    #${APP_ID} select {
      font: inherit;
    }

    .topbar {
      height: 64px;
      min-height: 64px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0 24px;
      background: #182333;
      border-bottom: 1px solid #29374a;
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .brand-icon {
      width: 36px;
      height: 36px;
      display: grid;
      place-items: center;
      border-radius: 9px;
      background: #2563eb;
      color: white;
      font-weight: 800;
      font-size: 19px;
    }

    .brand-title {
      font-size: 15px;
      font-weight: 700;
    }

    .brand-subtitle {
      color: #8493a8;
      font-size: 11px;
      margin-top: 3px;
    }

    .header-stats {
      display: flex;
      gap: 18px;
      color: #9caec3;
      font-size: 12px;
    }

    .workspace {
      display: grid;
      grid-template-columns: 220px minmax(0, 1fr) 270px;
      flex: 1;
      min-height: 0;
    }

    .sidebar,
    .editor {
      background: #182333;
      padding: 20px;
      overflow-y: auto;
    }

    .sidebar {
      border-right: 1px solid #29374a;
      display: flex;
      flex-direction: column;
    }

    .editor {
      border-left: 1px solid #29374a;
    }

    .section-label {
      color: #8394aa;
      font-size: 10px;
      font-weight: 800;
      letter-spacing: 1.2px;
      margin-bottom: 15px;
    }

    .search {
      width: 100%;
      padding: 11px 12px;
      border-radius: 7px;
      border: 1px solid #34445a;
      outline: none;
      color: #f9fafb;
      background: #111b29;
      margin-bottom: 24px;
    }

    .search:focus {
      border-color: #3b82f6;
    }

    .filter-label {
      color: #8394aa;
      font-size: 10px;
      font-weight: 800;
      letter-spacing: 1px;
      margin-bottom: 10px;
    }

    .style-filters {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }

    .filter {
      display: flex;
      justify-content: space-between;
      align-items: center;
      text-align: left;
      border: 0;
      padding: 10px 12px;
      border-radius: 6px;
      color: #9aabc0;
      background: transparent;
      cursor: pointer;
    }

    .filter:hover,
    .filter.active {
      color: white;
      background: #26364c;
    }

    .filter.active {
      box-shadow: inset 3px 0 #3b82f6;
    }

    .filter-count {
      color: #71849c;
      font-size: 10px;
    }

    .sidebar-bottom {
      margin-top: auto;
      padding-top: 30px;
    }

    #diagnostics {
      color: #9aabc0;
      font-size: 11px;
      line-height: 1.8;
      overflow-wrap: anywhere;
    }

    .diagnostic-error {
      color: #fca5a5;
    }

    .gallery-area {
      min-width: 0;
      overflow-y: auto;
      padding: 25px;
    }

    .gallery-heading {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 15px;
      margin-bottom: 22px;
    }

    .gallery-heading h1 {
      font-size: 21px;
      margin: 0 0 7px;
    }

    .gallery-heading p {
      color: #8493a8;
      margin: 0;
      font-size: 12px;
    }

    .gallery-actions {
      display: flex;
      gap: 7px;
    }

    .icon-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(105px, 1fr));
      gap: 10px;
    }

    .icon-card {
      min-width: 0;
      min-height: 105px;
      display: flex;
      flex-direction: column;
      justify-content: center;
      align-items: center;
      gap: 12px;
      padding: 12px 7px;
      border: 1px solid #29374a;
      border-radius: 8px;
      background: #182333;
      color: #dce5f1;
      cursor: pointer;
      transition: .12s ease;
    }

    .icon-card:hover {
      border-color: #4b83d4;
      background: #202f43;
      transform: translateY(-1px);
    }

    .icon-card.selected {
      border-color: #3b82f6;
      background: #1e3554;
      box-shadow: 0 0 0 1px #3b82f6;
    }

    .icon-card i {
      font-size: 25px;
      line-height: 1;
      color: #e5e7eb;
    }

    .icon-card span {
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 10px;
      color: #a9b8ca;
    }

    .secondary,
    .primary {
      border-radius: 6px;
      padding: 9px 12px;
      cursor: pointer;
      border: 1px solid #3b4d65;
    }

    .secondary {
      background: #243449;
      color: #dbeafe;
    }

    .primary {
      background: #2563eb;
      border-color: #2563eb;
      color: white;
      width: 100%;
      margin-bottom: 8px;
    }

    button:disabled {
      opacity: .4;
      cursor: not-allowed;
    }

    .editor-heading {
      display: flex;
      justify-content: space-between;
      gap: 8px;
    }

    .editor-indicator {
      color: #60a5fa;
      font-size: 9px;
      font-weight: 800;
      letter-spacing: .6px;
    }

    .preview {
      width: 100%;
      height: 180px;
      display: grid;
      place-items: center;
      border: 1px solid #34445a;
      border-radius: 9px;
      background: #263244;
      margin-bottom: 15px;
      overflow: hidden;
    }

    #preview-icon {
      font-size: 64px;
      color: #e5e7eb;
      transition: .1s ease;
    }

    .selected-name {
      font-weight: 700;
      text-align: center;
      font-size: 14px;
      overflow-wrap: anywhere;
    }

    .selected-class {
      text-align: center;
      color: #8394aa;
      font-size: 10px;
      margin-top: 7px;
      overflow-wrap: anywhere;
    }

    .editor-divider {
      height: 1px;
      background: #34445a;
      margin: 20px 0;
    }

    .editor label {
      display: block;
      color: #aab9ca;
      font-size: 11px;
      margin: 15px 0 8px;
    }

    .editor select {
      width: 100%;
      padding: 9px;
      color: white;
      background: #111b29;
      border: 1px solid #34445a;
      border-radius: 6px;
    }

    .editor input[type="range"] {
      width: 100%;
      accent-color: #3b82f6;
    }

    .editor input[type="color"] {
      width: 100%;
      height: 34px;
      padding: 3px;
      border: 1px solid #34445a;
      border-radius: 6px;
      background: #111b29;
    }

    .range-value {
      text-align: right;
      color: #8294aa;
      font-size: 10px;
      margin-top: 4px;
    }

    #empty-state {
      text-align: center;
      padding: 80px 20px;
      color: #94a3b8;
    }

    #empty-state[hidden] {
      display: none;
    }

    .empty-icon {
      font-size: 38px;
      margin-bottom: 12px;
    }

    #empty-state h2 {
      color: #e5e7eb;
      font-size: 16px;
    }

    /* Narrow windows: stack the panels instead of hiding the search and editor. */
    @media (max-width: 950px) {
      .workspace {
        grid-template-columns: minmax(0, 1fr);
        overflow-y: auto;
      }

      .sidebar,
      .editor,
      .gallery-area {
        overflow: visible;
      }

      .sidebar {
        border-right: 0;
        border-bottom: 1px solid #29374a;
      }

      .editor {
        border-left: 0;
        border-top: 1px solid #29374a;
      }

      .sidebar-bottom {
        margin-top: 0;
        padding-top: 16px;
      }
    }

    @media (max-width: 600px) {
      .topbar {
        height: auto;
        min-height: 64px;
        padding: 12px 16px;
      }

      .header-stats {
        display: none;
      }

      .gallery-area {
        padding: 15px;
      }

      .gallery-heading {
        flex-direction: column;
      }
    }
  `;

  document.head.appendChild(style);

  // ============================================================
  // BUILD THE UI (before any network request, so it always appears)
  // ============================================================

  document.body.innerHTML = '';

  const root = document.createElement('div');
  root.id = APP_ID;

  root.innerHTML = `
    <header class="topbar">
      <div class="brand">
        <div class="brand-icon">A</div>
        <div>
          <div class="brand-title">Icon Studio</div>
          <div class="brand-subtitle">
            Font Awesome ${VERSION}
          </div>
        </div>
      </div>

      <div class="header-stats">
        <span id="icon-count">Loading icons...</span>
        <span id="font-status">Checking fonts...</span>
      </div>
    </header>

    <main class="workspace">

      <aside class="sidebar">

        <div class="section-label">LIBRARY</div>

        <input
          id="search"
          class="search"
          type="search"
          placeholder="Search icons..."
        />

        <div class="filter-label">STYLE</div>

        <div class="style-filters">
          <button class="filter active" data-style="all">
            All styles
          </button>

          <button class="filter" data-style="solid">
            <span>Solid</span>
            <span id="solid-count" class="filter-count">0</span>
          </button>

          <button class="filter" data-style="regular">
            <span>Regular</span>
            <span id="regular-count" class="filter-count">0</span>
          </button>

          <button class="filter" data-style="brands">
            <span>Brands</span>
            <span id="brands-count" class="filter-count">0</span>
          </button>
        </div>

        <div class="sidebar-bottom">
          <div class="section-label">DIAGNOSTICS</div>
          <div id="diagnostics"></div>
        </div>

      </aside>

      <section class="gallery-area">

        <div class="gallery-heading">
          <div>
            <h1>Icon Library</h1>
            <p id="gallery-description">
              Loading Font Awesome icons...
            </p>
          </div>

          <div class="gallery-actions">
            <button id="copy-name" class="secondary" disabled>
              Copy name
            </button>

            <button id="copy-class" class="secondary" disabled>
              Copy class
            </button>
          </div>
        </div>

        <div id="icon-grid" class="icon-grid"></div>

        <div id="empty-state" hidden>
          <div class="empty-icon">?</div>
          <h2 id="empty-title">No icons found</h2>
          <p id="empty-text">Try another search or style filter.</p>
        </div>

      </section>

      <aside class="editor">

        <div class="editor-heading">
          <div class="section-label">ICON EDITOR</div>
          <span class="editor-indicator">LIVE PREVIEW</span>
        </div>

        <div class="preview">
          <i id="preview-icon" class="fa-solid"></i>
        </div>

        <div id="selected-name" class="selected-name">
          Select an icon
        </div>

        <div id="selected-class" class="selected-class">
          No icon selected
        </div>

        <div class="editor-divider"></div>

        <label>Icon style</label>

        <select id="editor-style">
          <option value="solid">Solid</option>
          <option value="regular">Regular</option>
          <option value="brands">Brands</option>
        </select>

        <label>Size</label>

        <input
          id="size"
          type="range"
          min="16"
          max="180"
          value="64"
        />

        <div class="range-value" id="size-value">64px</div>

        <label>Color</label>
        <input id="color" type="color" value="#e5e7eb" />

        <label>Background</label>
        <input
          id="background"
          type="color"
          value="#263244"
        />

        <label>Rotation</label>

        <input
          id="rotation"
          type="range"
          min="0"
          max="360"
          value="0"
        />

        <div class="range-value" id="rotation-value">0°</div>

        <div class="editor-divider"></div>

        <button id="export-html" class="primary" disabled>
          Copy HTML
        </button>

        <button id="export-unicode" class="secondary" disabled>
          Copy Unicode
        </button>

      </aside>

    </main>
  `;

  document.body.appendChild(root);

  const grid = root.querySelector('#icon-grid');
  const search = root.querySelector('#search');
  const preview = root.querySelector('#preview-icon');
  const selectedName = root.querySelector('#selected-name');
  const selectedClass = root.querySelector('#selected-class');
  const count = root.querySelector('#icon-count');
  const diagnostics = root.querySelector('#diagnostics');
  const fontStatus = root.querySelector('#font-status');
  const size = root.querySelector('#size');
  const color = root.querySelector('#color');
  const background = root.querySelector('#background');
  const rotation = root.querySelector('#rotation');

  // ============================================================
  // LOAD FONT AWESOME STYLESHEET
  // ============================================================

  function loadStylesheet() {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector('link[data-fa-icon-studio-css]');

      if (existing?.dataset.loaded === 'true') {
        resolve();
        return;
      }

      existing?.remove();

      const link = document.createElement('link');

      link.rel = 'stylesheet';
      link.href = CSS_URL;
      link.dataset.faIconStudioCss = 'true';

      const timeout = setTimeout(() => {
        link.remove();
        reject(new Error('Stylesheet loading timed out.'));
      }, 20000);

      link.onload = () => {
        clearTimeout(timeout);
        link.dataset.loaded = 'true';
        resolve();
      };

      link.onerror = () => {
        clearTimeout(timeout);
        link.remove();
        reject(new Error('Could not load Font Awesome CSS.'));
      };

      document.head.appendChild(link);
    });
  }

  // ============================================================
  // LOAD OFFICIAL FONT AWESOME METADATA
  // ============================================================

  async function loadMetadata() {
    // "no-cache" revalidates with the server instead of reusing a stale copy.
    const response = await fetch(METADATA_URL, { cache: 'no-cache' });

    if (!response.ok) {
      throw new Error(`Metadata request failed: HTTP ${response.status}`);
    }

    const metadata = await response.json();

    if (
      !metadata ||
      typeof metadata !== 'object' ||
      Object.keys(metadata).length === 0
    ) {
      throw new Error('Font Awesome metadata is empty.');
    }

    return metadata;
  }

  // ============================================================
  // LOAD FONTS
  // ============================================================

  async function loadFonts() {
    await Promise.all(FONT_SPECS.map(spec => document.fonts.load(spec)));

    // fonts.load() can resolve even when a face failed, so verify with check().
    return FONT_SPECS.every(spec => document.fonts.check(spec));
  }

  // ============================================================
  // BUILD ICON CATALOGUE
  // ============================================================

  function buildIconCatalogue(metadata) {
    const catalogue = new Map();

    for (const style of Object.keys(status.styles)) {
      status.styles[style] = 0;
    }

    for (const [name, definition] of Object.entries(metadata)) {
      if (
        !definition ||
        !Array.isArray(definition.styles) ||
        !definition.unicode
      ) {
        continue;
      }

      const code = parseInt(definition.unicode, 16);

      if (!Number.isFinite(code) || code === 0) {
        continue;
      }

      for (const styleName of definition.styles) {
        if (!STYLES[styleName]) continue;

        const config = STYLES[styleName];

        catalogue.set(`${styleName}:${name}`, {
          name,
          code,
          style: styleName,
          label: config.label,
          family: config.family,
          weight: config.weight,
          className: config.className
        });

        status.styles[styleName]++;
      }
    }

    status.parsed = catalogue.size;

    return catalogue;
  }

  // ============================================================
  // DIAGNOSTICS
  // ============================================================

  function updateDiagnostics() {
    const rows = [
      `Stylesheet: ${status.stylesheet ? 'Loaded' : 'Failed'}`,
      `Metadata: ${status.metadata ? 'Loaded' : 'Failed'}`,
      `Total definitions: ${status.parsed}`,
      `Solid: ${status.styles.solid}`,
      `Regular: ${status.styles.regular}`,
      `Brands: ${status.styles.brands}`,
      `Fonts: ${status.fonts ? 'Ready' : 'Not ready'}`
    ];

    diagnostics.innerHTML = '';

    for (const row of rows) {
      const div = document.createElement('div');
      div.textContent = row;
      diagnostics.appendChild(div);
    }

    for (const error of status.errors) {
      const div = document.createElement('div');
      div.className = 'diagnostic-error';
      div.textContent = error;
      diagnostics.appendChild(div);
    }

    fontStatus.textContent = status.fonts
      ? 'Fonts loaded'
      : 'Font loading incomplete';
  }

  // ============================================================
  // ICON HELPERS
  // ============================================================

  function describeError(error) {
    return error instanceof Error ? error.message : String(error);
  }

  function getGlyph(icon) {
    return String.fromCodePoint(icon.code);
  }

  function getIconClass(icon) {
    return `${icon.className} fa-${icon.name}`;
  }

  // ============================================================
  // RENDER GALLERY
  // ============================================================

  function render() {
    const query = search.value.trim().toLowerCase();

    const filtered = [...icons.values()]
      .filter(icon => {
        const matchesSearch =
          !query ||
          icon.name.includes(query) ||
          `fa-${icon.name}`.includes(query);

        const matchesStyle =
          activeStyle === 'all' ||
          icon.style === activeStyle;

        return matchesSearch && matchesStyle;
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    grid.innerHTML = '';

    const fragment = document.createDocumentFragment();

    for (const icon of filtered) {
      const card = document.createElement('button');

      card.className = 'icon-card';

      if (
        selected &&
        selected.name === icon.name &&
        selected.style === icon.style
      ) {
        card.classList.add('selected');
      }

      const glyph = document.createElement('i');
      glyph.className = getIconClass(icon);
      glyph.textContent = getGlyph(icon);

      const name = document.createElement('span');
      name.textContent = icon.name;

      card.append(glyph, name);

      card.addEventListener('click', () => {
        selectIcon(icon);
      });

      fragment.appendChild(card);
    }

    grid.appendChild(fragment);

    count.textContent =
      `${filtered.length.toLocaleString()} of ${icons.size.toLocaleString()} icons`;

    root.querySelector('#gallery-description').textContent = loaded
      ? `${filtered.length.toLocaleString()} icons available`
      : 'Loading Font Awesome icons...';

    const empty = root.querySelector('#empty-state');
    const failed = loaded && icons.size === 0;

    root.querySelector('#empty-title').textContent = failed
      ? 'Icon data could not be loaded'
      : 'No icons found';

    root.querySelector('#empty-text').textContent = failed
      ? 'See Diagnostics in the sidebar for details.'
      : 'Try another search or style filter.';

    empty.hidden = loaded && filtered.length !== 0;
    grid.hidden = filtered.length === 0;
  }

  // ============================================================
  // SELECT ICON
  // ============================================================

  function selectIcon(icon) {
    selected = icon;

    preview.className = getIconClass(icon);
    preview.textContent = getGlyph(icon);

    selectedName.textContent = icon.name;
    selectedClass.textContent = getIconClass(icon);

    root.querySelector('#editor-style').value = icon.style;

    root.querySelector('#copy-name').disabled = false;
    root.querySelector('#copy-class').disabled = false;
    root.querySelector('#export-html').disabled = false;
    root.querySelector('#export-unicode').disabled = false;

    render();
    updatePreview();
  }

  // ============================================================
  // STYLE FILTERS
  // ============================================================

  root.querySelectorAll('.filter').forEach(button => {
    button.addEventListener('click', () => {
      activeStyle = button.dataset.style;

      root.querySelectorAll('.filter').forEach(item => {
        item.classList.toggle('active', item === button);
      });

      render();
    });
  });

  search.addEventListener('input', render);

  // ============================================================
  // EDITOR CONTROLS
  // ============================================================

  function updatePreview() {
    preview.style.fontSize = `${size.value}px`;
    preview.style.color = color.value;
    preview.style.transform = `rotate(${rotation.value}deg)`;

    root.querySelector('.preview').style.background = background.value;

    root.querySelector('#size-value').textContent = `${size.value}px`;
    root.querySelector('#rotation-value').textContent = `${rotation.value}°`;
  }

  [size, color, background, rotation].forEach(input => {
    input.addEventListener('input', updatePreview);
  });

  root.querySelector('#editor-style').addEventListener('change', event => {
    if (!selected) return;

    const nextStyle = event.target.value;
    const nextIcon = icons.get(`${nextStyle}:${selected.name}`);

    if (nextIcon) {
      selectIcon(nextIcon);
    } else {
      event.target.value = selected.style;

      alert(
        `The ${selected.name} icon is not available in ${nextStyle} style.`
      );
    }
  });

  // ============================================================
  // CLIPBOARD
  // ============================================================

  async function copyText(value) {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const textarea = document.createElement('textarea');

      textarea.value = value;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';

      document.body.appendChild(textarea);
      textarea.select();

      document.execCommand('copy');
      textarea.remove();
    }
  }

  root.querySelector('#copy-name').addEventListener('click', () => {
    if (selected) copyText(selected.name);
  });

  root.querySelector('#copy-class').addEventListener('click', () => {
    if (selected) copyText(getIconClass(selected));
  });

  root.querySelector('#export-html').addEventListener('click', () => {
    if (!selected) return;

    copyText(`<i class="${getIconClass(selected)}"></i>`);
  });

  root.querySelector('#export-unicode').addEventListener('click', () => {
    if (!selected) return;

    copyText(`\\u{${selected.code.toString(16)}}`);
  });

  // ============================================================
  // LOAD DATA (runs after the UI is on screen)
  // ============================================================

  updatePreview();
  updateDiagnostics();
  render();

  // The two requests run independently: a slow or failed stylesheet must not
  // keep the icon library from appearing.
  const stylesheetTask = loadStylesheet().then(
    () => {
      status.stylesheet = true;
    },
    error => {
      status.errors.push(`Stylesheet: ${describeError(error)}`);
    }
  );

  const metadataTask = loadMetadata().then(
    metadata => {
      status.metadata = true;

      try {
        icons = buildIconCatalogue(metadata);
      } catch (error) {
        status.errors.push(`Catalogue: ${describeError(error)}`);
      }
    },
    error => {
      status.errors.push(`Metadata: ${describeError(error)}`);
    }
  );

  await metadataTask;

  loaded = true;

  root.querySelector('#solid-count').textContent = status.styles.solid.toLocaleString();
  root.querySelector('#regular-count').textContent = status.styles.regular.toLocaleString();
  root.querySelector('#brands-count').textContent = status.styles.brands.toLocaleString();

  updateDiagnostics();
  render();

  await stylesheetTask;

  try {
    // Fonts only exist once the stylesheet has defined @font-face rules.
    status.fonts = status.stylesheet && (await loadFonts());
  } catch (error) {
    status.errors.push(`Fonts: ${describeError(error)}`);
  }

  updateDiagnostics();

  window.__faIconStudio = {
    icons,
    status,
    selectIcon,
    render,
    version: VERSION
  };

  console.info(
    `[FA Studio] Loaded ${icons.size} icon definitions.`,
    status
  );

  if (icons.size === 0) {
    console.error(
      '[FA Studio] No icon metadata was loaded. Check the Diagnostics panel.'
    );
  }

})();
