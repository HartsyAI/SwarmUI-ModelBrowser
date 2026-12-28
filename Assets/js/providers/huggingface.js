(function () {
    'use strict';

    window.ModelBrowser = window.ModelBrowser || {};
    window.ModelBrowser.Providers = window.ModelBrowser.Providers || {};

    const imageCache = new Map();
    const imageInflight = new Map();
    const imageQueue = [];
    let imageActive = 0;
    const imageMax = 4;
    const IMAGE_CACHE_MAX = 100;

    const queuePump = () => {
        while (imageActive < imageMax && imageQueue.length > 0) {
            const task = imageQueue.shift();
            if (!task) {
                continue;
            }
            imageActive++;
            task().finally(() => {
                imageActive--;
                queuePump();
            });
        }
    };

    const evictOldestCacheEntries = () => {
        if (imageCache.size <= IMAGE_CACHE_MAX) {
            return;
        }
        const iter = imageCache.keys();
        let toDelete = imageCache.size - IMAGE_CACHE_MAX;
        while (toDelete-- > 0) {
            const oldest = iter.next().value;
            imageCache.delete(oldest);
        }
    };

    const getImage = async (modelId) => {
        const key = `${modelId || ''}`;
        if (!key) {
            return '';
        }
        if (imageCache.has(key)) {
            return imageCache.get(key) || '';
        }
        if (imageInflight.has(key)) {
            return await imageInflight.get(key);
        }
        const utils = window.ModelBrowser && window.ModelBrowser.Utils;
        if (!utils || !utils.genericRequestAsync) {
            return '';
        }
        const p = (async () => {
            try {
                const resp = await utils.genericRequestAsync('ModelBrowserHuggingFaceImage', { modelId: key });
                const img = resp && resp.success ? (resp.image || '') : '';
                imageCache.set(key, img);
                evictOldestCacheEntries();
                return img;
            }
            catch {
                imageCache.set(key, '');
                evictOldestCacheEntries();
                return '';
            }
            finally {
                imageInflight.delete(key);
            }
        })();
        imageInflight.set(key, p);
        return await p;
    };

    const applyToManualDownloader = async (item, bestDownloadUrl, openUrl) => {
        try {
            const utils = window.ModelBrowser && window.ModelBrowser.Utils;
            if (!utils || typeof utils.setManualDownloaderInfo !== 'function') {
                return;
            }
            const title = `${item && item.name ? item.name : (item && item.modelId ? item.modelId : '')}`;
            const modelId = item && item.modelId ? `${item.modelId}` : '';
            const descText = stripHtmlToText((item && item.description) ? item.description : '');
            const link = openUrl ? `${openUrl}` : '';
            const fileSize = item && item.fileSize ? item.fileSize : null;
            const fileSizeStr = fileSize && typeof fileSizeStringify === 'function' ? fileSizeStringify(fileSize) : '';
            const infoHtml = `
                <b>${translate('Hugging Face Metadata')}</b>
                ${title ? `<br><b>${translate('Model')}</b>: ${escapeHtml(title)}` : ''}
                ${modelId ? `<br><b>${translate('Model ID')}</b>: ${escapeHtml(modelId)}` : ''}
                ${link ? `<br><b>${translate('Link')}</b>: <a href="${link}" target="_blank" rel="noreferrer">${escapeHtml(link)}</a>` : ''}
                ${fileSizeStr ? `<br><b>${translate('File Size')}</b>: ${escapeHtml(fileSizeStr)}` : ''}
                ${descText ? `<br><b>${translate('Description')}</b>: ${escapeHtml(descText)}` : ''}
            `;
            const rawMeta = JSON.stringify({
                'modelspec.title': title || modelId || '',
                'modelspec.description': link ? `From ${link}\n${descText || ''}` : (descText || ''),
                'modelspec.thumbnail': ''
            }, null, 2);
            utils.loadUrlIntoManualDownloader(bestDownloadUrl || openUrl);
            utils.setManualDownloaderInfo(infoHtml, rawMeta, '');
            const loadsAfter = utils.urlLoads;
            if (modelId) {
                const img = await getImage(modelId);
                // Another URL may have been loaded while the image was fetched; its info must not be replaced with this one's.
                if (img && utils.urlLoads === loadsAfter) {
                    const rawMetaWithThumb = JSON.stringify({
                        'modelspec.title': title || modelId || '',
                        'modelspec.description': link ? `From ${link}\n${descText || ''}` : (descText || ''),
                        'modelspec.thumbnail': img
                    }, null, 2);
                    utils.setManualDownloaderInfo(infoHtml, rawMetaWithThumb, img);
                }
            }
        }
        catch {
        }
    };

    const pipelineTagOptions = [
        { value: 'All', label: 'All' },
        { value: 'text-to-image', label: 'Text → Image' },
        { value: 'image-to-image', label: 'Image → Image' },
        { value: 'text-to-video', label: 'Text → Video' },
        { value: 'image-to-video', label: 'Image → Video' },
        { value: 'text-to-audio', label: 'Text → Audio' },
        { value: 'text-to-speech', label: 'Text → Speech' },
        { value: 'automatic-speech-recognition', label: 'Speech → Text' },
        { value: 'image-to-text', label: 'Image → Text' },
        { value: 'text-generation', label: 'Text Generation' },
        { value: 'feature-extraction', label: 'Feature Extraction' }
    ];
    const libraryOptions = [
        { value: 'All', label: 'All Libraries' },
        { value: 'diffusers', label: 'Diffusers' },
        { value: 'transformers', label: 'Transformers' },
        { value: 'gguf', label: 'GGUF' },
        { value: 'peft', label: 'PEFT (LoRA)' },
        { value: 'safetensors', label: 'SafeTensors' },
        { value: 'sentence-transformers', label: 'Sentence-Transformers' },
        { value: 'onnx', label: 'ONNX' },
        { value: 'mlx', label: 'MLX' },
        { value: 'timm', label: 'timm' }
    ];
    const sortOptions = [
        { value: 'downloads', label: 'Most Downloaded' },
        { value: 'likes', label: 'Most Liked' },
        { value: 'lastModified', label: 'Recently Updated' },
        { value: 'createdAt', label: 'Newest' }
    ];

    window.ModelBrowser.Providers.huggingface = {
        id: 'huggingface',
        displayName: 'Hugging Face',
        supportsFilters: true,
        supportsNsfw: false,

        getPipelineTagOptions: function () { return pipelineTagOptions; },
        getLibraryOptions: function () { return libraryOptions; },
        getSortOptions: function () { return sortOptions; },

        /** File picker for the card: the repo's files are already in the search result, so no fetch is needed. */
        getPrimaryOptions: function (item) {
            const files = Array.isArray(item.downloadOptions) ? item.downloadOptions : [];
            return files.filter(f => f && f.downloadUrl).map(f => {
                const sizeStr = f.fileSize && typeof fileSizeStringify === 'function' ? fileSizeStringify(f.fileSize) : '';
                const quant = f.quantType ? `[${f.quantType}] ` : '';
                return {
                    value: `${f.downloadUrl}`,
                    label: `${quant}${f.fileName || 'File'}${sizeStr ? ` (${sizeStr})` : ''}`,
                    downloadUrl: `${f.downloadUrl}`,
                    fileName: f.fileName || '',
                    fileSize: f.fileSize || null
                };
            });
        },

        search: async function (params) {
            const utils = window.ModelBrowser && window.ModelBrowser.Utils;
            if (!utils || !utils.genericRequestAsync) {
                throw new Error('ModelBrowser utils not loaded');
            }
            return await utils.genericRequestAsync('ModelBrowserHuggingFaceSearch', {
                query: params.query || '',
                limit: params.limit || 24,
                cursor: params.cursor || '',
                pipelineTag: params.type && params.type !== 'All' ? params.type : '',
                library: params.baseModel && params.baseModel !== 'All' ? params.baseModel : '',
                sort: params.sort || '',
                author: params.author || ''
            });
        },

        handleDownload: function (item) {
            const downloadOptions = Array.isArray(item.downloadOptions) ? item.downloadOptions : [];
            const bestUrl = item.downloadUrl
                ? `${item.downloadUrl}`
                : (downloadOptions.length > 0 && downloadOptions[0] ? `${downloadOptions[0].downloadUrl}` : '');
            const openUrl = item.openUrl ? `${item.openUrl}` : '';
            applyToManualDownloader(item, bestUrl, openUrl);
        },

        handleCardClick: function (item) {
            this.handleDownload(item);
        },

        /** Queue an image load for a card's img element. */
        loadCardImage: function (imgEl, modelId, renderId) {
            if (!imgEl || !modelId) {
                return;
            }
            const rid = `${renderId}`;
            const task = async () => {
                const image = await getImage(modelId);
                if (!image) {
                    return;
                }
                if (imgEl.dataset && imgEl.dataset.renderId && imgEl.dataset.renderId !== rid) {
                    return;
                }
                imgEl.src = image;
            };
            imageQueue.push(task);
            queuePump();
        },

        /** Adds a "Load all files..." button to the card menu. */
        getPopoverExtras: function (item, menuDiv) {
            const utils = window.ModelBrowser && window.ModelBrowser.Utils;
            if (!item || !item.modelId) {
                return;
            }
            const loadAllBtn = document.createElement('div');
            loadAllBtn.className = 'sui_popover_model_button';
            loadAllBtn.innerText = translate('Load all files...');
            loadAllBtn.onclick = async () => {
                if (loadAllBtn.dataset.loading === 'true' || loadAllBtn.dataset.loaded === 'true') {
                    return;
                }
                loadAllBtn.dataset.loading = 'true';
                loadAllBtn.innerText = translate('Loading...');
                try {
                    const resp = await utils.genericRequestAsync('ModelBrowserHuggingFaceFiles', {
                        modelId: `${item.modelId}`,
                        limit: 2000
                    });
                    if (!resp || !resp.success || !Array.isArray(resp.files)) {
                        throw new Error('File list unavailable');
                    }
                    const downloadOptions = Array.isArray(item.downloadOptions) ? item.downloadOptions : [];
                    const existing = new Set();
                    for (const opt of downloadOptions) {
                        if (opt && opt.downloadUrl) {
                            existing.add(`${opt.downloadUrl}`);
                        }
                    }
                    let added = 0;
                    for (const opt of resp.files) {
                        if (!opt || !opt.downloadUrl) {
                            continue;
                        }
                        const dl = `${opt.downloadUrl}`;
                        if (existing.has(dl)) {
                            continue;
                        }
                        existing.add(dl);
                        const optBtn = document.createElement('div');
                        optBtn.className = 'sui_popover_model_button';
                        const quant = opt.quantType ? `[${opt.quantType}] ` : '';
                        optBtn.innerText = opt.fileName ? `${translate('Download:')} ${quant}${opt.fileName}` : translate('Download File');
                        optBtn.onclick = () => {
                            applyToManualDownloader({ ...item, fileSize: opt.fileSize }, dl, item.openUrl || '');
                        };
                        menuDiv.insertBefore(optBtn, loadAllBtn.nextSibling);
                        added++;
                    }
                    loadAllBtn.dataset.loaded = 'true';
                    loadAllBtn.innerText = added > 0 ? `${translate('Loaded')} ${added} ${translate('files')}` : translate('No additional files');
                    if (resp.truncated) {
                        loadAllBtn.innerText += ' ' + translate('More files are available on Hugging Face.');
                    }
                }
                catch {
                    loadAllBtn.innerText = translate('Failed to load files. Click to retry.');
                }
                finally {
                    delete loadAllBtn.dataset.loading;
                }
            };
            menuDiv.appendChild(loadAllBtn);
        }
    };
})();
