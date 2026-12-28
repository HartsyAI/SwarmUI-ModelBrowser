(function () {
    'use strict';

    window.ModelBrowser = window.ModelBrowser || {};
    window.ModelBrowser.Providers = window.ModelBrowser.Providers || {};

    const modelTypeToSwarmSubtype = (civitType) => {
        if (civitType === 'Checkpoint') {
            return 'Stable-Diffusion';
        }
        if (['LORA', 'LoCon', 'LyCORIS'].includes(civitType)) {
            return 'LoRA';
        }
        if (civitType === 'TextualInversion') {
            return 'Embedding';
        }
        if (civitType === 'ControlNet') {
            return 'ControlNet';
        }
        if (civitType === 'VAE') {
            return 'VAE';
        }
        return window.modelDownloader && modelDownloader.type ? modelDownloader.type.value : 'Stable-Diffusion';
    };

    const sortOptions = [
        { value: 'Most Downloaded', label: 'Most Downloaded' },
        { value: 'Highest Rated', label: 'Highest Rated' },
        { value: 'Most Liked', label: 'Most Liked' },
        { value: 'Most Discussed', label: 'Most Discussed' },
        { value: 'Most Collected', label: 'Most Collected' },
        { value: 'Newest', label: 'Newest' },
        { value: 'Oldest', label: 'Oldest' }
    ];
    const periodOptions = [
        { value: 'AllTime', label: 'All Time' },
        { value: 'Year', label: 'Past Year' },
        { value: 'Month', label: 'Past Month' },
        { value: 'Week', label: 'Past Week' },
        { value: 'Day', label: 'Past Day' }
    ];

    /** Counts Download clicks, so only the latest one loads once its pre-flight check returns. */
    let latestDownloadRequest = 0;

    window.ModelBrowser.Providers.civitai = {
        id: 'civitai',
        displayName: 'CivitAI',
        supportsFilters: true,
        supportsNsfw: true,
        supportsPeriod: true,

        getSortOptions: function () { return sortOptions; },
        getPeriodOptions: function () { return periodOptions; },

        /** Fetches CivitAI's live type/baseModel enums so the filter dropdowns track new architectures automatically. */
        getFilterOptions: async function () {
            const utils = window.ModelBrowser && window.ModelBrowser.Utils;
            if (!utils || !utils.genericRequestAsync) {
                return { types: [], baseModels: [] };
            }
            const resp = await utils.genericRequestAsync('ModelBrowserCivitaiFilterOptions', {});
            if (resp && resp.success) {
                return { types: resp.types || [], baseModels: resp.baseModels || [] };
            }
            throw new Error((resp && resp.error) || 'Failed to load CivitAI filter options');
        },

        getTypeOptions: async function () {
            const { types } = await this.getFilterOptions();
            return [{ value: 'All', label: 'All' }, ...types.map(t => ({ value: t, label: t === 'LORA' ? 'LoRA' : t }))];
        },

        getBaseModelOptions: async function () {
            const { baseModels } = await this.getFilterOptions();
            return [{ value: 'All', label: 'All' }, ...baseModels.map(b => ({ value: b, label: b }))];
        },

        /** Version picker for the card: one option per modelVersion, built from data already in the search result (no fetch). */
        getPrimaryOptions: function (item) {
            const versions = Array.isArray(item.downloadOptions) ? item.downloadOptions : [];
            const modelId = item.modelId;
            return versions.filter(v => v && v.downloadUrl).map(v => ({
                value: `${v.modelVersionId}`,
                label: v.versionName ? `${v.versionName}${v.baseModel ? ` [${v.baseModel}]` : ''}` : (v.fileName || 'Version'),
                downloadUrl: `${v.downloadUrl}`,
                openUrl: modelId ? `https://civitai.com/models/${modelId}?modelVersionId=${v.modelVersionId}` : (item.openUrl || ''),
                fileName: v.fileName || '',
                fileSize: v.fileSize || null,
                modelVersionId: `${v.modelVersionId}`
            }));
        },

        /** Format picker for the card: fetched lazily since it needs a request per version. */
        getSecondaryOptionsLazy: async function (item, primaryOption) {
            const versionId = primaryOption ? parseInt(primaryOption.value, 10)
                : (typeof item.modelVersionId === 'number' ? item.modelVersionId : parseInt(item.modelVersionId, 10));
            if (!versionId || isNaN(versionId)) {
                return null;
            }
            const files = await this.getVersionFiles(versionId);
            if (!Array.isArray(files) || !files.length) {
                return null;
            }
            return files.filter(f => f && f.downloadUrl).map(f => {
                const parts = [f.format, f.precision, f.sizeLabel].filter(Boolean);
                const sizeStr = f.fileSize && typeof fileSizeStringify === 'function' ? fileSizeStringify(f.fileSize) : '';
                return {
                    value: f.downloadUrl,
                    label: `${parts.length ? parts.join(' ') : (f.fileName || 'File')}${sizeStr ? ` (${sizeStr})` : ''}`,
                    downloadUrl: f.downloadUrl,
                    fileName: f.fileName || '',
                    fileSize: f.fileSize || null,
                    primary: !!f.primary
                };
            });
        },

        /** Fetches every file (all format/precision variants) for a model version. */
        getVersionFiles: async function (modelVersionId) {
            const utils = window.ModelBrowser && window.ModelBrowser.Utils;
            if (!utils || !utils.genericRequestAsync) {
                return [];
            }
            const id = typeof modelVersionId === 'number' ? modelVersionId : parseInt(modelVersionId, 10);
            if (!id || isNaN(id)) {
                return [];
            }
            const resp = await utils.genericRequestAsync('ModelBrowserCivitaiVersionFiles', { modelVersionId: id });
            if (!resp?.success || !Array.isArray(resp.files)) {
                throw new Error(resp?.error || 'Failed to load CivitAI version files');
            }
            return resp.files;
        },

        search: async function (params) {
            const utils = window.ModelBrowser && window.ModelBrowser.Utils;
            if (!utils || !utils.genericRequestAsync) {
                throw new Error('ModelBrowser utils not loaded');
            }
            return await utils.genericRequestAsync('ModelBrowserCivitaiSearch', {
                query: params.query || '',
                page: params.page || 1,
                limit: params.limit || 24,
                cursor: params.cursor || '',
                type: params.type || 'All',
                baseModel: params.baseModel || 'All',
                sort: params.sort || 'Most Downloaded',
                includeNsfw: !!params.includeNsfw,
                period: params.period || '',
                username: params.username || '',
                tag: params.tag || '',
                supportsGeneration: !!params.supportsGeneration,
                fromPlatform: !!params.fromPlatform
            });
        },

        suggestTags: async function (queryStr) {
            const utils = window.ModelBrowser && window.ModelBrowser.Utils;
            if (!utils || !utils.genericRequestAsync) {
                return [];
            }
            try {
                const resp = await utils.genericRequestAsync('ModelBrowserCivitaiTags', {
                    query: queryStr || '',
                    limit: 12
                });
                return (resp && resp.success && Array.isArray(resp.tags)) ? resp.tags : [];
            }
            catch {
                return [];
            }
        },

        /** Runs the pre-flight version check before downloading. Resolves to the ModelBrowserCivitaiVersionCheck response, or null on failure. */
        preflightCheck: async function (item) {
            const utils = window.ModelBrowser && window.ModelBrowser.Utils;
            if (!utils || !utils.genericRequestAsync) {
                return null;
            }
            const versionId = typeof item.modelVersionId === 'number' ? item.modelVersionId : parseInt(item.modelVersionId, 10);
            if (!versionId || isNaN(versionId)) {
                return null;
            }
            try {
                return await utils.genericRequestAsync('ModelBrowserCivitaiVersionCheck', {
                    modelVersionId: versionId
                });
            }
            catch {
                return null;
            }
        },

        handleDownload: async function (item) {
            const utils = window.ModelBrowser && window.ModelBrowser.Utils;
            const bestUrl = item.downloadUrl || item.openUrl || '';
            const request = ++latestDownloadRequest;
            const loadsBefore = utils ? utils.urlLoads : 0;
            const check = await this.preflightCheck(item);
            // A newer click, or a URL loaded into the downloader while the check ran, wins over this older click.
            if (request !== latestDownloadRequest || (utils && utils.urlLoads !== loadsBefore)) {
                return;
            }
            if (check && check.success) {
                const warnings = [];
                if (check.inEarlyAccess && check.earlyAccessEndsAt) {
                    const dateStr = new Date(check.earlyAccessEndsAt).toLocaleString();
                    warnings.push(`${translate('This model is in Early Access until')} ${dateStr}. ${translate('Downloading may require a CivitAI subscription.')}`);
                }
                if (check.requireAuth && !check.hasApiKey) {
                    warnings.push(translate('This download requires login. Add your CivitAI API key in User Settings to authenticate.'));
                }
                if (warnings.length > 0) {
                    const message = warnings.join('\n\n') + '\n\n' + translate('Continue anyway?');
                    if (typeof window.confirm === 'function' && !window.confirm(message)) {
                        return;
                    }
                }
            }
            if (utils) {
                utils.loadUrlIntoManualDownloader(bestUrl);
            }
        },

        handleCardClick: function (item) {
            return this.handleDownload(item);
        },

        /** Returns rich badges to render on the card for a CivitAI model. */
        getCardBadges: function (item) {
            const badges = [];
            if (item.earlyAccessEndsAt) {
                const ends = new Date(item.earlyAccessEndsAt);
                if (!isNaN(ends.getTime()) && ends.getTime() > Date.now()) {
                    const dateStr = ends.toLocaleDateString();
                    badges.push({ label: `${translate('Early Access until')} ${dateStr}`, kind: 'warn' });
                }
            }
            if (item.mode === 'Archived') {
                badges.push({ label: translate('Archived'), kind: 'muted' });
            }
            if (item.mode === 'TakenDown') {
                badges.push({ label: translate('Taken Down'), kind: 'danger' });
            }
            const nsfwLevel = typeof item.nsfwLevel === 'number' ? item.nsfwLevel : 0;
            if (nsfwLevel >= 16) {
                badges.push({ label: 'XXX', kind: 'danger' });
            }
            else if (nsfwLevel >= 8) {
                badges.push({ label: 'X', kind: 'warn' });
            }
            else if (nsfwLevel >= 4) {
                badges.push({ label: 'R', kind: 'warn' });
            }
            if (typeof item.thumbsUpCount === 'number' && item.thumbsUpCount > 0) {
                badges.push({ label: `\u{1F44D} ${item.thumbsUpCount}`, kind: 'info' });
            }
            return badges;
        },

        getPopoverExtras: function (item, menuDiv, selection) {
            const utils = window.ModelBrowser && window.ModelBrowser.Utils;
            const versions = Array.isArray(item.downloadOptions) ? item.downloadOptions : [];
            // The menu is built once, so read the version picked on the card at click time.
            const pickedVersion = () => {
                const id = `${(selection && selection.modelVersionId) || item.modelVersionId}`;
                return versions.find(v => v && `${v.modelVersionId}` === id) || null;
            };
            const pickedWords = () => {
                const version = pickedVersion();
                const words = version ? version.trainedWords : item.trainedWords;
                return Array.isArray(words) ? words : [];
            };
            const pickedAir = () => {
                const version = pickedVersion();
                return version ? `${version.air || ''}` : `${item.air || ''}`;
            };
            const hasWords = (Array.isArray(item.trainedWords) && item.trainedWords.length > 0) || versions.some(v => v && Array.isArray(v.trainedWords) && v.trainedWords.length > 0);
            if (hasWords) {
                const triggerBtn = document.createElement('div');
                triggerBtn.className = 'sui_popover_model_button';
                triggerBtn.innerText = translate('Copy Trigger Words');
                triggerBtn.onclick = () => {
                    const words = pickedWords();
                    if (words.length === 0) {
                        triggerBtn.innerText = translate('No trigger words for this version');
                        setTimeout(() => {
                            triggerBtn.innerText = translate('Copy Trigger Words');
                        }, 2000);
                        return;
                    }
                    if (typeof copyText === 'function') {
                        copyText(words.join(', '));
                    }
                };
                menuDiv.appendChild(triggerBtn);
            }
            if (item.air || versions.some(v => v && v.air)) {
                const airBtn = document.createElement('div');
                airBtn.className = 'sui_popover_model_button';
                airBtn.innerText = translate('Copy AIR URN');
                airBtn.onclick = () => {
                    const air = pickedAir();
                    if (air && typeof copyText === 'function') {
                        copyText(air);
                    }
                };
                menuDiv.appendChild(airBtn);
            }
            if (item.modelVersionId) {
                const examplesBtn = document.createElement('div');
                examplesBtn.className = 'sui_popover_model_button';
                let generation = 0;
                const prompts = [];
                selection.onVersionChanged = () => {
                    generation++;
                    for (const prompt of prompts) {
                        prompt.remove();
                    }
                    prompts.length = 0;
                    delete examplesBtn.dataset.loading;
                    examplesBtn.innerText = translate('Load Example Prompts...');
                };
                selection.onVersionChanged();
                examplesBtn.onclick = async () => {
                    if (examplesBtn.dataset.loading === 'true') {
                        return;
                    }
                    const request = generation;
                    examplesBtn.dataset.loading = 'true';
                    examplesBtn.innerText = translate('Loading...');
                    try {
                        const versionId = selection && selection.modelVersionId
                            ? (typeof selection.modelVersionId === 'number' ? selection.modelVersionId : parseInt(selection.modelVersionId, 10))
                            : (typeof item.modelVersionId === 'number' ? item.modelVersionId : parseInt(item.modelVersionId, 10));
                        const resp = await utils.genericRequestAsync('ModelBrowserCivitaiImages', {
                            modelVersionId: versionId,
                            limit: 6,
                            includeNsfw: typeof item.nsfwLevel === 'number' && item.nsfwLevel >= 4
                        });
                        if (request !== generation) {
                            return;
                        }
                        if (!resp?.success) {
                            throw new Error(resp?.error || 'Failed to load examples');
                        }
                        if (!Array.isArray(resp.images) || resp.images.length === 0) {
                            examplesBtn.innerText = translate('No example prompts found');
                            return;
                        }
                        for (const ex of resp.images) {
                            const prompt = (ex && ex.prompt) ? `${ex.prompt}` : '';
                            if (!prompt) {
                                continue;
                            }
                            const promptBtn = document.createElement('div');
                            promptBtn.className = 'sui_popover_model_button';
                            const short = prompt.length > 60 ? prompt.slice(0, 60) + '\u2026' : prompt;
                            promptBtn.innerText = `${translate('Copy Prompt:')} ${short}`;
                            promptBtn.title = prompt;
                            promptBtn.onclick = () => {
                                if (typeof copyText === 'function') {
                                    copyText(prompt);
                                }
                            };
                            menuDiv.insertBefore(promptBtn, examplesBtn.nextSibling);
                            prompts.push(promptBtn);
                        }
                        examplesBtn.innerText = prompts.length > 0 ? `${translate('Loaded')} ${prompts.length} ${translate('example prompts')}` : translate('No example prompts found');
                    }
                    catch {
                        if (request === generation) {
                            delete examplesBtn.dataset.loading;
                            examplesBtn.innerText = translate('Failed to load examples');
                        }
                    }
                };
                menuDiv.appendChild(examplesBtn);
            }
        }
    };
})();
