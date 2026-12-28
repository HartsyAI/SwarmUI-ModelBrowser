(function () {
    'use strict';

    const DOM_READY_TIMEOUT_MS = 15000;
    const DOM_RETRY_INTERVAL_INITIAL_MS = 100;
    const DOM_RETRY_INTERVAL_MAX_MS = 1000;
    const DOWNLOAD_ROOTS_ATTEMPTS = 5;
    let downloadRoots = null;

    async function loadDownloadRoots() {
        const utils = window.ModelBrowser && window.ModelBrowser.Utils;
        if (downloadRoots || !utils || typeof utils.genericRequestAsync !== 'function') {
            return;
        }
        for (let attempt = 1; attempt <= DOWNLOAD_ROOTS_ATTEMPTS && !downloadRoots; attempt++) {
            try {
                const resp = await utils.genericRequestAsync('ModelBrowserGetDownloadRoots', {});
                if (resp && resp.success && resp.roots) {
                    downloadRoots = resp.roots;
                    return;
                }
                console.warn(`[ModelBrowser] Download roots not loaded (attempt ${attempt}):`, resp && resp.error);
            }
            catch (e) {
                console.warn(`[ModelBrowser] Download roots request failed (attempt ${attempt}):`, e);
            }
            if (attempt < DOWNLOAD_ROOTS_ATTEMPTS) {
                await new Promise(r => setTimeout(r, 500 * attempt));
            }
        }
    }

    let cachedRootTrim = null;

    function normalizePath(path) {
        return `${path || ''}`.replaceAll('\\', '/').replaceAll(/\/+/g, '/').replace(/\/$/, '');
    }

    function getRootTrim() {
        if (cachedRootTrim !== null) {
            return cachedRootTrim;
        }
        const paths = Object.values(downloadRoots || {}).map(normalizePath).filter(p => p);
        if (!paths.length) {
            return '';
        }
        if (paths.length === 1) {
            const parts = paths[0].split('/');
            cachedRootTrim = parts.slice(0, Math.max(0, parts.length - 2)).join('/');
            return cachedRootTrim;
        }
        const split = paths.map(p => p.split('/'));
        let shared = 0;
        while (split.every(parts => parts[shared] !== undefined && parts[shared] === split[0][shared])) {
            shared++;
        }
        cachedRootTrim = shared < 1 ? '' : split[0].slice(0, shared - 1).join('/');
        return cachedRootTrim;
    }

    function toDisplayRoot(absoluteRoot) {
        const root = normalizePath(absoluteRoot);
        const trim = getRootTrim();
        return trim && root.startsWith(`${trim}/`) ? root.slice(trim.length + 1) : root;
    }

    /** Mount one destination picker after the session and core controls are ready. */
    function tryEnhanceFolderUI() {
        if (window.ModelBrowser.folders) {
            return true;
        }
        if (!window.modelDownloader?.folders?.closest('.model-downloader-field')) {
            return false;
        }
        const destination = createDiv(null, 'model-browser-destination',
            '<div class="model-browser-destination-label translate">Destination</div><div class="model-browser-destination-path"></div>');
        modelDownloader.name.after(destination);
        applyTranslations(destination);
        window.ModelBrowser.folders = new window.ModelBrowser.Components.FolderBrowser(modelDownloader, folder => {
            const type = modelDownloader.type.value;
            const root = downloadRoots?.[type];
            destination.lastElementChild.textContent = [root ? toDisplayRoot(root) : type, folder, modelDownloader.name.value].filter(Boolean).join('/');
        });
        return true;
    }

    // Returns the model ID from a Hartsy `/models/<id>`, `/Home?type=models&id=<id>` or `/download/<id>` link, or null.
    function extractHartsyModelId(rawUrl) {
        let parsed;
        try {
            parsed = new URL((rawUrl || '').trim());
        }
        catch {
            return null;
        }
        if (!/(^|\.)hartsy\.ai$/i.test(parsed.hostname)) {
            return null;
        }
        const pathParts = parsed.pathname.split('/').filter(Boolean);
        if (pathParts[0] === 'models' && pathParts[1]) {
            return decodeURIComponent(pathParts[1]);
        }
        if (pathParts[0] === 'Home' && parsed.searchParams.get('type') === 'models') {
            const id = parsed.searchParams.get('id');
            if (id) {
                return id;
            }
        }
        // Torrent links share this path, and resolving one as a model would swap it for the file link.
        if (pathParts[0] === 'download' && pathParts[1] && parsed.searchParams.get('type') !== 'torrent') {
            return decodeURIComponent(pathParts[1]);
        }
        return null;
    }

    function clearCoreVersionFileSelectors() {
        if (!window.modelDownloader) {
            return;
        }
        for (const [select, wrap] of [[modelDownloader.versionSelect, modelDownloader.versionWrap], [modelDownloader.fileSelect, modelDownloader.fileWrap]]) {
            if (select) {
                select.innerHTML = '';
                select.onchange = null;
            }
            if (wrap) {
                wrap.style.display = 'none';
            }
        }
    }

    // Hartsy model links are not file downloads and carry nothing core's urlInput() can parse, so resolve them through the
    // Hartsy API, the way core resolves CivitAI links.
    function wrapUrlInputForHartsy() {
        if (!window.modelDownloader || typeof modelDownloader.urlInput !== 'function' || modelDownloader.urlInput._modelBrowserHartsy) {
            return;
        }
        const origUrlInput = modelDownloader.urlInput.bind(modelDownloader);
        let requestToken = 0;
        const wrapped = () => {
            const myToken = ++requestToken;
            if (window.ModelBrowser && window.ModelBrowser.Utils) {
                window.ModelBrowser.Utils.urlLoads++;
            }
            const modelId = extractHartsyModelId(modelDownloader.url.value);
            if (!modelId) {
                origUrlInput();
                return;
            }
            // Core normally invalidates pending CivitAI metadata and preview callbacks in urlInput().
            modelDownloader.urlRequestId++;
            modelDownloader.metadataZone.innerHTML = '';
            modelDownloader.metadataZone.dataset.raw = '';
            delete modelDownloader.metadataZone.dataset.image;
            modelDownloader.imageSide.innerHTML = '';
            clearCoreVersionFileSelectors();
            modelDownloader.urlStatusArea.innerText = translate('URL appears to be a Hartsy model link. Resolving download info...');
            modelDownloader.button.disabled = true;
            const utils = window.ModelBrowser && window.ModelBrowser.Utils;
            if (!utils || typeof utils.genericRequestAsync !== 'function') {
                origUrlInput();
                return;
            }
            Promise.all([
                utils.genericRequestAsync('ModelBrowserHartsyDownload', { modelId }),
                // Details carry the preview and record no download event; a failure there must not block the download link.
                utils.genericRequestAsync('ModelBrowserHartsyModelDetails', { modelId }).catch(() => null)
            ]).then(([resp, details]) => {
                if (myToken !== requestToken) {
                    return;
                }
                const hasDetails = details && details.success;
                const title = (hasDetails && details.title) || (resp && resp.success && resp.title) || modelId;
                const cleanName = `${title}`.replaceAll(/[\\/:*?"<>|]/g, '-').replaceAll(' ', '_');
                modelDownloader.name.value = cleanName;
                modelDownloader.name.style.borderColor = '';
                // The API names the SwarmUI folder for the model's kind (LoRA, VAE, ControlNet, ...); a checkpoint is the default.
                if (modelDownloader.type && resp && resp.swarmType) {
                    modelDownloader.type.value = resp.swarmType;
                }
                let infoHtml = '';
                if (hasDetails) {
                    const descText = stripHtmlToText(details.description || '');
                    infoHtml = `
                        <b>${translate('Hartsy Metadata')}</b>
                        <br><b>${translate('Model')}</b>: ${escapeHtml(title)}
                        ${details.architecture ? `<br><b>${translate('Architecture')}</b>: ${escapeHtml(details.architecture)}` : ''}
                        ${details.author ? `<br><b>${translate('Author')}</b>: ${escapeHtml(details.author)}` : ''}
                        ${Array.isArray(details.tags) && details.tags.length ? `<br><b>${translate('Tags')}</b>: ${escapeHtml(details.tags.join(', '))}` : ''}
                        ${descText ? `<br><b>${translate('Description')}</b>: ${escapeHtml(descText)}` : ''}
                    `;
                }
                // The sidecar is Hartsy's own metadata for the file, embedded thumbnail included. A download saves it beside
                // the weights, so it is what SwarmUI shows. The preview picture is only for the panel and is never saved.
                if (typeof utils.setManualDownloaderInfo === 'function') {
                    const sidecar = resp && resp.success ? resp.metadata || '' : '';
                    utils.setManualDownloaderInfo(infoHtml, sidecar, hasDetails ? details.image || '' : '');
                }
                if (!resp || !resp.success || !resp.downloadUrl) {
                    modelDownloader.urlStatusArea.innerText = `${translate('Resolved')} "${title}" ${translate('from Hartsy, but Hartsy has no direct download link available for this model yet.')}${resp && resp.error ? ` (${resp.error})` : ''}`;
                    modelDownloader.button.disabled = true;
                    return;
                }
                modelDownloader.url.value = utils.appendExtensionHint ? utils.appendExtensionHint(resp.downloadUrl, resp.fileName) : resp.downloadUrl;
                modelDownloader.urlStatusArea.innerText = translate('URL appears to be a Hartsy model link, and has been resolved to a direct download link.');
                modelDownloader.nameInput();
            }).catch(() => {
                if (myToken !== requestToken) {
                    return;
                }
                modelDownloader.urlStatusArea.innerText = translate('Failed to contact Hartsy to resolve this model link.');
                modelDownloader.button.disabled = true;
            });
        };
        wrapped._modelBrowserHartsy = true;
        modelDownloader.urlInput = wrapped;
    }

    // SwarmUI's Model Type list stops at ControlNet, but Hartsy text encoders and CLIP vision models are saved to the Clip and
    // ClipVision folders, which the backend already has. Without these options the type is set to nothing and the download is refused.
    function ensureComponentModelTypes() {
        if (!modelDownloader.type) {
            return;
        }
        for (const [value, label] of [['Clip', 'Text Encoder (Clip)'], ['ClipVision', 'CLIP Vision']]) {
            if (![...modelDownloader.type.options].some(option => option.value === value)) {
                modelDownloader.type.add(new Option(label, value));
            }
        }
    }

    function tryEnhanceUrlUI() {
        if (!window.modelDownloader || !modelDownloader.url) {
            return false;
        }
        ensureComponentModelTypes();
        wrapUrlInputForHartsy();
        const url = modelDownloader.url;
        if (url.dataset.modelBrowserDone || url.nextElementSibling?.classList?.contains('model-browser-url-actions')) {
            return true;
        }
        url.dataset.modelBrowserDone = 'true';
        const btnWrap = document.createElement('span');
        btnWrap.className = 'model-browser-url-actions';
        btnWrap.innerHTML = `
            <button type="button" class="basic-button model-browser-smallbtn translate">Paste</button>
            <button type="button" class="basic-button model-browser-smallbtn translate">Clear</button>
        `;
        const [pasteBtn, clearBtn] = btnWrap.querySelectorAll('button');
        pasteBtn.title = 'Reads your clipboard. Some browsers (e.g. Firefox) show their own "Paste" confirmation popup to allow this - click that popup, or just press Ctrl+V in the field instead.';
        pasteBtn.onclick = async () => {
            const statusArea = window.modelDownloader ? modelDownloader.urlStatusArea : null;
            if (!navigator.clipboard || !navigator.clipboard.readText) {
                if (statusArea) {
                    statusArea.innerText = translate('Clipboard access is not available in this browser. Paste into the URL field directly (Ctrl+V) instead.');
                }
                return;
            }
            try {
                const text = await navigator.clipboard.readText();
                if (text) {
                    url.value = text.trim();
                    modelDownloader.urlInput();
                }
                else if (statusArea) {
                    statusArea.innerText = translate('Clipboard is empty.');
                }
            }
            catch (e) {
                console.warn('[ModelBrowser] Clipboard read failed:', e);
                if (statusArea) {
                    statusArea.innerText = translate('Clipboard access was blocked. If your browser showed a permission prompt, click Paste again, or paste into the URL field directly (Ctrl+V).');
                }
            }
        };
        clearBtn.onclick = () => {
            url.value = '';
            modelDownloader.urlInput();
        };
        url.insertAdjacentElement('afterend', btnWrap);
        applyTranslations(btnWrap);
        return true;
    }

    function tryEmbedDownloadsPanel() {
        const wrapper = document.querySelector('.model-downloader-section-wrapper');
        const main = document.querySelector('.model-downloader-main-section');
        const sidebar = document.getElementById('model_downloader_right_sidebar');
        if (!wrapper || !main || !sidebar) {
            return false;
        }
        if (wrapper.dataset.modelBrowserDownloadsDone) {
            return true;
        }
        wrapper.dataset.modelBrowserDownloadsDone = 'true';
        if (!wrapper.dataset.modelBrowserLayoutDone) {
            const topCard = document.querySelector('#Utilities-ModelDownloader-Tab > .card.border-secondary');
            if (topCard) {
                topCard.classList.add('model-browser-topcard');
                topCard.style.display = 'none';
            }
            const layout = document.createElement('div');
            layout.className = 'model-browser-layout';
            const left = document.createElement('div');
            left.className = 'model-browser-col model-browser-col-left';
            const right = document.createElement('div');
            right.className = 'model-browser-col model-browser-col-right';
            wrapper.insertBefore(layout, wrapper.firstChild);
            left.appendChild(main);
            right.appendChild(sidebar);
            main.classList.add('model-browser-manual');
            const mainInner = main.querySelector(':scope > div');
            if (mainInner) {
                mainInner.classList.add('model-browser-manual-inner');
            }
            const leftInfo = document.createElement('div');
            leftInfo.className = 'model-browser-section-info model-browser-info-left';
            leftInfo.innerHTML = `
<div class="model-browser-info-title translate">Manual Download</div>
<ul class="model-browser-info-list">
  <li><b class="translate">Purpose:</b> <span class="translate">Download a model from a direct URL into Swarm's model folders.</span></li>
  <li><b class="translate">Allowed files:</b> <code>.safetensors</code>, <code>.gguf</code>, <code>.ckpt</code>, <code>.pt</code>, <code>.sft</code>.</li>
  <li><b class="translate">Metadata:</b> <span class="translate">CivitAI, Hugging Face and Hartsy links load their details automatically.</span></li>
  <li><b class="translate">Anything else:</b> <span class="translate">Must be a direct download URL, not the HTML page around it.</span></li>
</ul>`;
            const rightInfo = document.createElement('div');
            rightInfo.className = 'model-browser-section-info model-browser-info-right';
            rightInfo.innerHTML = `
<div class="model-browser-info-title translate">Model Browser</div>
<ul class="model-browser-info-list">
  <li><b class="translate">Sources:</b> <span class="translate">Search Hartsy, CivitAI or Hugging Face, each with its own filters.</span></li>
  <li><b class="translate">Recommended:</b> <span class="translate">The panel below tracks the models the SwarmUI docs recommend.</span></li>
  <li><b class="translate">Download:</b> <span class="translate">Pick a result to load its URL into the manual downloader on the left.</span></li>
  <li><b class="translate">Gated models:</b> <span class="translate">If a download is refused, the error says which provider refused it and why; add that provider's API key in User Settings.</span></li>
</ul>`;
            layout.append(leftInfo, left, rightInfo, right);
            applyTranslations(leftInfo);
            applyTranslations(rightInfo);
            wrapper.dataset.modelBrowserLayoutDone = 'true';
        }
        const leftCol = wrapper.querySelector('.model-browser-col-left');
        if (!leftCol) {
            return false;
        }
        const card = document.createElement('div');
        card.className = 'card border-secondary mb-3 model-browser-downloads-card';
        card.innerHTML = `
            <div class="card-header">
                <span class="translate">Downloads</span>
                <span class="model-browser-downloads-controls">
                    <label class="model-browser-toggle"><input type="checkbox" class="model-browser-show-completed-toggle" /> <span class="translate">Show completed</span></label>
                </span>
            </div>
            <div class="card-body model-browser-downloads-body"></div>
        `;
        const body = card.querySelector('.model-browser-downloads-body');
        const showCompleted = card.querySelector('.model-browser-show-completed-toggle');
        sidebar.classList.add('model-browser-downloads-zone');
        body.appendChild(sidebar);

        showCompleted.onchange = () => {
            sidebar.classList.toggle('model-browser-show-completed', showCompleted.checked);
        };

        leftCol.appendChild(card);
        applyTranslations(card);
        return true;
    }

    function tryEmbedFeaturedModelsPanel() {
        const comp = window.ModelBrowser && window.ModelBrowser.Components && window.ModelBrowser.Components.FeaturedModels;
        if (!comp || typeof comp.tryEmbed !== 'function') {
            return false;
        }
        return comp.tryEmbed();
    }

    function tryEmbedCivitaiBrowserPanel() {
        const comp = window.ModelBrowser && window.ModelBrowser.Components && window.ModelBrowser.Components.Browser;
        if (!comp || typeof comp.tryEmbed !== 'function') {
            return false;
        }
        return comp.tryEmbed();
    }

    // Core's run() builds an ActiveModelDownload, which deletes the partial file on cancel, so take run() over for the
    // resumable server-side downloader.
    function tryTakeOverDownloadRun() {
        if (!window.modelDownloader || typeof modelDownloader.run !== 'function') {
            return false;
        }
        if (modelDownloader.run._modelBrowserTakeover) {
            return true;
        }
        const downloads = window.ModelBrowser && window.ModelBrowser.Downloads;
        if (!downloads || typeof downloads.startFromManualDownloader !== 'function') {
            return false;
        }
        const run = function () {
            downloads.startFromManualDownloader(modelDownloader);
        };
        run._modelBrowserTakeover = true;
        modelDownloader.run = run;
        return true;
    }

    async function modelBrowserInit() {
        await loadDownloadRoots();
        const start = Date.now();
        let retryInterval = DOM_RETRY_INTERVAL_INITIAL_MS;
        while (Date.now() - start < DOM_READY_TIMEOUT_MS) {
            const downloads = window.ModelBrowser && window.ModelBrowser.Downloads;
            const downloadsReady = downloads ? await downloads.init() : false;
            if (tryEmbedDownloadsPanel() && tryEnhanceUrlUI() && tryEnhanceFolderUI() && tryTakeOverDownloadRun() && tryEmbedCivitaiBrowserPanel() && tryEmbedFeaturedModelsPanel() && downloadsReady) {
                break;
            }
            await new Promise(r => setTimeout(r, retryInterval));
            retryInterval = Math.min(retryInterval * 1.5, DOM_RETRY_INTERVAL_MAX_MS);
        }
    }

    sessionReadyCallbacks.push(modelBrowserInit);
})();
