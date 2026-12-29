(function () {
    'use strict';

    window.ModelBrowser = window.ModelBrowser || {};
    window.ModelBrowser.Components = window.ModelBrowser.Components || {};

    const getProvider = window.ModelBrowser.Utils.getProvider;

    /** A catalog outage leaves other sources and manual downloads available. */
    function hartsyUnavailable() {
        return translate('Hartsy is temporarily unavailable. Try Search again later or choose another source.');
    }

    function listProvidersInOrder() {
        const providers = window.ModelBrowser.Providers || {};
        const order = ['hartsy', 'civitai', 'huggingface'];
        const result = [];
        for (const id of order) {
            if (providers[id]) {
                result.push(providers[id]);
            }
        }
        for (const id of Object.keys(providers)) {
            if (!order.includes(id)) {
                result.push(providers[id]);
            }
        }
        return result;
    }

    // Fallback only - civitai.js getTypeOptions/getBaseModelOptions fetch the live list from CivitAI's /api/v1/enums.
    const defaultBaseModelOptions = [
        { value: 'All', label: 'All' },
        { value: 'SD 1.5', label: 'SD 1.5' },
        { value: 'SDXL 1.0', label: 'SDXL 1.0' },
        { value: 'Pony', label: 'Pony' },
        { value: 'Illustrious', label: 'Illustrious' },
        { value: 'NoobAI', label: 'NoobAI' },
        { value: 'Flux.1 D', label: 'Flux.1 D' },
        { value: 'Flux.2 D', label: 'Flux.2 D' },
        { value: 'Qwen', label: 'Qwen' },
        { value: 'Wan Video', label: 'Wan Video' }
    ];
    const civitaiTypeOptions = [
        { value: 'All', label: 'All' },
        { value: 'Checkpoint', label: 'Checkpoint' },
        { value: 'LORA', label: 'LoRA' },
        { value: 'LoCon', label: 'LoCon' },
        { value: 'DoRA', label: 'DoRA' },
        { value: 'TextualInversion', label: 'Textual Inversion' },
        { value: 'Controlnet', label: 'ControlNet' },
        { value: 'VAE', label: 'VAE' },
        { value: 'Upscaler', label: 'Upscaler' }
    ];
    const defaultSortOptions = [
        { value: 'Most Downloaded', label: 'Most Downloaded' },
        { value: 'Newest', label: 'Newest' },
        { value: 'Highest Rated', label: 'Highest Rated' }
    ];
    const hartsySortOptions = [
        { value: 'downloads', label: 'Most Downloads' },
        { value: 'created_at', label: 'Newest' },
        { value: 'updated_at', label: 'Recently Updated' },
        { value: 'title', label: 'Title' }
    ];

    function createBrowserCard() {
        const card = document.createElement('div');
        card.className = 'card border-secondary mb-3 model-browser-browser-card';
        card.innerHTML = `
            <div class="card-header">
                <span class="translate">Browse Models</span>
            </div>
            <div class="card-body">
                <div class="model-browser-browser-controls">
                    <div class="model-browser-browser-row">
                        <span class="translate">Source</span>:
                        <select class="auto-dropdown model-browser-provider" autocomplete="off"></select>
                        <input type="text" class="auto-text model-browser-query" placeholder="Search..." autocomplete="off" />
                        <button type="button" class="basic-button model-browser-smallbtn model-browser-search"><span class="translate">Search</span></button>
                    </div>
                    <div class="model-browser-browser-row">
                        <span class="translate">Filters</span>:
                        <select class="auto-dropdown model-browser-type" autocomplete="off">
                            <option value="All" class="translate">All</option>
                            <option value="Checkpoint">Checkpoint</option>
                            <option value="LORA" selected>LoRA</option>
                            <option value="LoCon">LoCon</option>
                            <option value="LyCORIS">LyCORIS</option>
                            <option value="TextualInversion">Textual Inversion</option>
                            <option value="ControlNet">ControlNet</option>
                            <option value="VAE">VAE</option>
                        </select>
                        <select class="auto-dropdown model-browser-basemodel" autocomplete="off">
                            <option value="All" class="translate" selected>All</option>
                            <option value="SD 1.5">SD 1.5</option>
                            <option value="SDXL 1.0">SDXL 1.0</option>
                            <option value="Pony">Pony</option>
                            <option value="Illustrious">Illustrious</option>
                            <option value="Flux.1 D">Flux.1 D</option>
                        </select>
                        <select class="auto-dropdown model-browser-sort" autocomplete="off">
                            <option value="Most Downloaded" selected>Most Downloaded</option>
                            <option value="Newest">Newest</option>
                            <option value="Highest Rated">Highest Rated</option>
                        </select>
                        <select class="auto-dropdown model-browser-period" autocomplete="off" style="display:none">
                            <option value="AllTime" selected>All Time</option>
                        </select>
                        <label class="model-browser-toggle"><input type="checkbox" class="model-browser-nsfw" /> <span class="translate">NSFW</span></label>
                    </div>
                    <div class="model-browser-browser-row model-browser-civitai-row" style="display:none">
                        <span class="translate">Tag</span>:
                        <input type="text" class="auto-text model-browser-tag" list="model-browser-tag-suggestions" placeholder="Type a tag..." autocomplete="off" />
                        <datalist id="model-browser-tag-suggestions"></datalist>
                        <label class="model-browser-toggle"><input type="checkbox" class="model-browser-gen-only" /> <span class="translate">Generation-Ready</span></label>
                        <label class="model-browser-toggle"><input type="checkbox" class="model-browser-from-platform" /> <span class="translate">Trained on Civitai</span></label>
                    </div>
                </div>
                <div class="model-browser-browser-status"></div>
                <div class="model-browser-browser-results browser-content-container"></div>
                <div class="model-browser-browser-pager">
                    <button type="button" class="basic-button model-browser-smallbtn model-browser-prev"><span class="translate">Prev</span></button>
                    <span class="model-browser-pageinfo"></span>
                    <button type="button" class="basic-button model-browser-smallbtn model-browser-next"><span class="translate">Next</span></button>
                </div>
            </div>
        `;
        return card;
    }

    // Set `translatable` only for our own UI labels (eg sort orders); provider values are identifiers and stay literal.
    function populateSelect(selectEl, options, selectedValue, translatable = false) {
        const currentValue = selectedValue || selectEl.value;
        selectEl.innerHTML = '';
        for (const opt of options) {
            const optEl = document.createElement('option');
            optEl.value = opt.value;
            optEl.textContent = translatable ? translate(opt.label) : opt.label;
            if (opt.value === currentValue) {
                optEl.selected = true;
            }
            selectEl.appendChild(optEl);
        }
    }

    window.ModelBrowser.Components.Browser = {
        tryEmbed: function tryEmbed() {
            const utils = window.ModelBrowser.Utils;
            const ModelCard = window.ModelBrowser.Components.ModelCard;
            const ModelPopover = window.ModelBrowser.Components.ModelPopover;
            if (!utils || !ModelCard || !ModelPopover) {
                return false;
            }
            const wrapper = document.querySelector('.model-downloader-section-wrapper');
            const main = document.querySelector('.model-downloader-main-section');
            if (!wrapper || !main) {
                return false;
            }
            if (wrapper.dataset.modelBrowserBrowserDone) {
                return true;
            }
            const providers = listProvidersInOrder();
            if (!providers.length) {
                return false;
            }
            const card = createBrowserCard();
            const providerSelect = card.querySelector('.model-browser-provider');
            const query = card.querySelector('.model-browser-query');
            const searchBtn = card.querySelector('.model-browser-search');
            const typeFilter = card.querySelector('.model-browser-type');
            const baseModelFilter = card.querySelector('.model-browser-basemodel');
            const sortFilter = card.querySelector('.model-browser-sort');
            const periodFilter = card.querySelector('.model-browser-period');
            const nsfwToggle = card.querySelector('.model-browser-nsfw');
            const civitaiRow = card.querySelector('.model-browser-civitai-row');
            const tagInput = card.querySelector('.model-browser-tag');
            const tagSuggestions = card.querySelector('#model-browser-tag-suggestions');
            const genOnlyToggle = card.querySelector('.model-browser-gen-only');
            const fromPlatformToggle = card.querySelector('.model-browser-from-platform');
            const statusEl = card.querySelector('.model-browser-browser-status');
            const resultsEl = card.querySelector('.model-browser-browser-results');
            const prevBtn = card.querySelector('.model-browser-prev');
            const nextBtn = card.querySelector('.model-browser-next');
            const pageInfo = card.querySelector('.model-browser-pageinfo');
            for (const p of providers) {
                const opt = document.createElement('option');
                opt.value = p.id;
                opt.textContent = p.displayName || p.id;
                if (p.id === 'hartsy') {
                    opt.selected = true;
                }
                providerSelect.appendChild(opt);
            }
            const savedFilters = new Map();
            let searchId = 0;
            let providerChange = 0;
            const state = {
                inflight: false,
                providerId: providerSelect.value || providers[0].id,
                cursorMode: false, cursor: '', cursorStack: [], hasNextCursor: false, nextCursor: '',
                page: 1, totalPages: 1, hasMore: false,
                lastQuery: '', lastType: 'LORA', lastBaseModel: 'All',
                lastSort: 'Most Downloaded', lastPeriod: 'AllTime', lastIncludeNsfw: false,
                lastTag: '', lastSupportsGeneration: false, lastFromPlatform: false
            };

            const updateProviderUI = async (change, saved) => {
                const prov = getProvider(state.providerId);
                let available = true;
                const isFilterable = !!(prov && prov.supportsFilters);
                const isNsfw = !!(prov && prov.supportsNsfw && permissions.hasPermission('model_browser_nsfw'));
                if (prov && prov.id === 'huggingface') {
                    query.placeholder = translate('Search Hugging Face...');
                }
                else if (prov && prov.id === 'hartsy') {
                    query.placeholder = translate('Search Hartsy...');
                }
                else {
                    query.placeholder = translate('Search...');
                }
                // Hartsy has no type concept (checkpoint vs LoRA is an architecture distinction), so its type filter stays disabled.
                typeFilter.disabled = !(prov && (prov.id === 'civitai' || prov.id === 'huggingface'));
                baseModelFilter.disabled = !isFilterable;
                if (prov && prov.id === 'hartsy' && prov.getArchitectureOptions) {
                    populateSelect(typeFilter, [{ value: 'All', label: 'All' }], 'All', true);
                    try {
                        const arch = await prov.getArchitectureOptions();
                        if (change !== providerChange) {
                            return;
                        }
                        available = !!arch;
                        populateSelect(baseModelFilter, arch?.options || [{ value: 'All', label: 'All' }], saved?.base || arch?.defaultValue);
                    }
                    catch {
                        if (change !== providerChange) {
                            return;
                        }
                        available = false;
                        populateSelect(baseModelFilter, [{ value: 'All', label: 'All' }], 'All', true);
                    }
                }
                else if (prov && prov.id === 'civitai') {
                    populateSelect(typeFilter, civitaiTypeOptions, state.lastType || 'LORA');
                    populateSelect(baseModelFilter, defaultBaseModelOptions, state.lastBaseModel || 'All');
                    if (prov.getTypeOptions && prov.getBaseModelOptions) {
                        try {
                            const [typeOpts, baseOpts] = await Promise.all([prov.getTypeOptions(), prov.getBaseModelOptions()]);
                            if (change !== providerChange) {
                                return;
                            }
                            populateSelect(typeFilter, typeOpts, state.lastType || 'LORA');
                            populateSelect(baseModelFilter, baseOpts, state.lastBaseModel || 'All');
                        }
                        catch (e) {
                            console.warn('[ModelBrowser] Failed to load live CivitAI filter options, using fallback list:', e);
                        }
                    }
                }
                else if (prov && prov.id === 'huggingface') {
                    populateSelect(typeFilter, prov.getPipelineTagOptions ? prov.getPipelineTagOptions() : [], 'All');
                    populateSelect(baseModelFilter, prov.getLibraryOptions ? prov.getLibraryOptions() : [], 'All');
                }
                if (change !== providerChange) {
                    return;
                }
                const restore = (select, value) => {
                    if (value && [...select.options].some(option => option.value === value)) {
                        select.value = value;
                    }
                };
                if (saved) {
                    restore(typeFilter, saved.type);
                    restore(baseModelFilter, saved.base);
                }
                sortFilter.disabled = !isFilterable;
                if (prov && prov.id === 'hartsy') {
                    populateSelect(sortFilter, hartsySortOptions, 'downloads', true);
                }
                else if (prov && prov.id === 'civitai') {
                    const civitaiSorts = prov.getSortOptions ? prov.getSortOptions() : defaultSortOptions;
                    populateSelect(sortFilter, civitaiSorts, state.lastSort || 'Most Downloaded', true);
                }
                else if (prov && prov.id === 'huggingface') {
                    populateSelect(sortFilter, prov.getSortOptions ? prov.getSortOptions() : [], 'downloads', true);
                }
                if (saved) {
                    restore(sortFilter, saved.sort);
                }
                const supportsPeriod = !!(prov && prov.supportsPeriod);
                periodFilter.style.display = supportsPeriod ? '' : 'none';
                periodFilter.disabled = !supportsPeriod;
                if (supportsPeriod && prov.getPeriodOptions) {
                    populateSelect(periodFilter, prov.getPeriodOptions(), state.lastPeriod || 'AllTime', true);
                }
                civitaiRow.style.display = (prov && prov.id === 'civitai') ? '' : 'none';
                nsfwToggle.disabled = !isNsfw;
                if (!isNsfw) {
                    nsfwToggle.checked = false;
                }
                return available;
            };

            const updatePager = () => {
                const prov = getProvider(state.providerId);
                if (state.cursorMode) {
                    pageInfo.textContent = `${translate('Page')} ${state.cursorStack.length + 1}`;
                    prevBtn.disabled = state.cursorStack.length <= 0 || state.inflight;
                    nextBtn.disabled = !state.hasNextCursor || state.inflight;
                }
                else if (prov && prov.id === 'hartsy') {
                    pageInfo.textContent = `${translate('Page')} ${state.page}`;
                    prevBtn.disabled = state.page <= 1 || state.inflight;
                    nextBtn.disabled = !state.hasMore || state.inflight;
                }
                else {
                    pageInfo.textContent = `${translate('Page')} ${state.page} / ${state.totalPages}`;
                    prevBtn.disabled = state.page <= 1 || state.inflight;
                    nextBtn.disabled = state.page >= state.totalPages || state.inflight;
                }
            };

            const render = (items) => {
                while (resultsEl.firstChild) {
                    resultsEl.removeChild(resultsEl.firstChild);
                }
                for (const item of (items || [])) {
                    const { card: cardEl, renderId, selection } = ModelCard.create(item, state.providerId);
                    const popoverEl = ModelPopover.create(item, state.providerId, renderId, cardEl, selection);
                    resultsEl.appendChild(popoverEl);
                    resultsEl.appendChild(cardEl);
                }
                applyTranslations(resultsEl);
            };

            const runSearch = async (setPage = null) => {
                const request = ++searchId;
                const prov = getProvider(state.providerId);
                if (!prov) {
                    return;
                }
                const newQuery = query.value || '';
                const newType = typeFilter.value || 'All';
                const newBaseModel = baseModelFilter.value || 'All';
                const newSort = sortFilter.value || 'Most Downloaded';
                const newPeriod = periodFilter.value || 'AllTime';
                const newNsfw = !!nsfwToggle.checked;
                const isCivitai = prov.id === 'civitai';
                const newTag = isCivitai ? (tagInput.value || '').trim() : '';
                const newGenOnly = isCivitai && !!genOnlyToggle.checked;
                const newFromPlatform = isCivitai && !!fromPlatformToggle.checked;
                savedFilters.set(prov.id, { query: newQuery, type: newType, base: newBaseModel, sort: newSort,
                    period: newPeriod, tag: newTag, nsfw: newNsfw, generation: newGenOnly, platform: newFromPlatform });
                state.hasMore = false;
                const filterable = !!prov.supportsFilters;
                const periodable = !!prov.supportsPeriod;
                const filtersChanged =
                    state.lastQuery !== newQuery
                    || (filterable && state.lastType !== newType)
                    || (filterable && state.lastBaseModel !== newBaseModel)
                    || (filterable && state.lastSort !== newSort)
                    || (periodable && state.lastPeriod !== newPeriod)
                    || (prov.supportsNsfw && state.lastIncludeNsfw !== newNsfw)
                    || (isCivitai && state.lastTag !== newTag)
                    || (isCivitai && state.lastSupportsGeneration !== newGenOnly)
                    || (isCivitai && state.lastFromPlatform !== newFromPlatform);
                state.lastQuery = newQuery;
                if (filterable) {
                    state.lastType = newType;
                    state.lastBaseModel = newBaseModel;
                    state.lastSort = newSort;
                }
                if (periodable) {
                    state.lastPeriod = newPeriod;
                }
                state.lastIncludeNsfw = prov.supportsNsfw ? newNsfw : false;
                if (isCivitai) {
                    state.lastTag = newTag;
                    state.lastSupportsGeneration = newGenOnly;
                    state.lastFromPlatform = newFromPlatform;
                }
                else {
                    state.lastTag = '';
                    state.lastSupportsGeneration = false;
                    state.lastFromPlatform = false;
                }
                if (filtersChanged) {
                    state.page = 1;
                    state.totalPages = 1;
                    state.cursorMode = false;
                    state.cursor = '';
                    state.cursorStack = [];
                    state.hasNextCursor = false;
                    state.nextCursor = '';
                }
                if (!state.cursorMode) {
                    if (setPage != null) {
                        state.page = setPage;
                    }
                }
                else {
                    state.page = 1;
                    state.totalPages = 1;
                }
                statusEl.textContent = translate('Loading...');
                state.inflight = true;
                updatePager();
                try {
                    const resp = await prov.search({
                        query: state.lastQuery,
                        page: state.page,
                        limit: 24,
                        cursor: state.cursorMode ? state.cursor : '',
                        type: state.lastType,
                        baseModel: state.lastBaseModel,
                        sort: state.lastSort,
                        period: state.lastPeriod,
                        includeNsfw: state.lastIncludeNsfw,
                        tag: state.lastTag,
                        supportsGeneration: state.lastSupportsGeneration,
                        fromPlatform: state.lastFromPlatform
                    });
                    if (request !== searchId) {
                        return;
                    }
                    if (!resp || resp.error || !resp.success) {
                        statusEl.textContent = resp?.unavailable && prov.id === 'hartsy' ? hartsyUnavailable() : (resp?.error || translate('Failed to load.'));
                        render([]);
                        state.totalPages = 1;
                        state.hasNextCursor = false;
                        state.nextCursor = '';
                    }
                    else {
                        state.cursorMode = resp.mode === 'cursor';
                        if (state.cursorMode) {
                            state.nextCursor = (resp.nextCursor || '').trim();
                            state.hasNextCursor = state.nextCursor.length > 0;
                        }
                        else {
                            state.page = resp.page || state.page;
                            state.totalPages = resp.totalPages || 1;
                            state.hasMore = resp.hasMore || false;
                            state.hasNextCursor = false;
                            state.nextCursor = '';
                        }
                        const total = resp.totalItems || 0;
                        let statusText = `${translate('Found')} ${total} ${translate('results')}`;
                        if (total === 0 && state.providerId === 'civitai' && !state.lastIncludeNsfw && prov.supportsNsfw && !nsfwToggle.disabled) {
                            statusText += `, ${translate('no SFW matches; enable NSFW to search civitai.red.')}`;
                        }
                        statusEl.textContent = statusText;
                        render(resp.items || []);
                    }
                }
                catch {
                    if (request !== searchId) {
                        return;
                    }
                    statusEl.textContent = translate('Failed to load.');
                    render([]);
                    state.hasNextCursor = false;
                    state.nextCursor = '';
                }
                state.inflight = false;
                updatePager();
            };

            const switchProvider = async () => {
                const change = ++providerChange;
                ++searchId;
                clearTimeout(tagSuggestTimer);
                tagSuggestions.replaceChildren();
                const id = providerSelect.value;
                const saved = savedFilters.get(id);
                Object.assign(state, { providerId: id, cursorMode: false, cursor: '', cursorStack: [], hasNextCursor: false, nextCursor: '',
                    page: 1, totalPages: 1, hasMore: false, inflight: true, lastType: saved?.type || 'LORA',
                    lastBaseModel: saved?.base || 'All', lastSort: saved?.sort || 'Most Downloaded', lastPeriod: saved?.period || 'AllTime' });
                query.value = saved?.query || '';
                tagInput.value = saved?.tag || '';
                nsfwToggle.checked = !!saved?.nsfw;
                genOnlyToggle.checked = !!saved?.generation;
                fromPlatformToggle.checked = !!saved?.platform;
                resultsEl.replaceChildren();
                statusEl.textContent = translate('Loading...');
                updatePager();
                const controls = card.querySelector('.model-browser-browser-controls');
                for (const input of controls.querySelectorAll('select, button, input')) {
                    if (input !== providerSelect) {
                        input.inert = true;
                    }
                }
                const available = await updateProviderUI(change, saved);
                if (change === providerChange) {
                    for (const input of controls.querySelectorAll('select, button, input')) {
                        input.inert = false;
                    }
                    if (!available) {
                        state.inflight = false;
                        statusEl.textContent = hartsyUnavailable();
                        updatePager();
                        return;
                    }
                    runSearch(1);
                }
            };
            providerSelect.onchange = switchProvider;
            searchBtn.onclick = () => runSearch(1);
            query.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    runSearch(1);
                }
            });
            typeFilter.onchange = () => runSearch(1);
            baseModelFilter.onchange = () => runSearch(1);
            sortFilter.onchange = () => runSearch(1);
            periodFilter.onchange = () => runSearch(1);
            nsfwToggle.onchange = () => runSearch(1);
            genOnlyToggle.onchange = () => runSearch(1);
            fromPlatformToggle.onchange = () => runSearch(1);
            tagInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    runSearch(1);
                }
            });
            tagInput.addEventListener('change', () => runSearch(1));
            let tagSuggestTimer = null;
            tagInput.addEventListener('input', () => {
                const prov = getProvider(state.providerId);
                if (!prov || prov.id !== 'civitai' || typeof prov.suggestTags !== 'function') {
                    return;
                }
                if (tagSuggestTimer) {
                    clearTimeout(tagSuggestTimer);
                }
                const change = providerChange;
                tagSuggestTimer = setTimeout(async () => {
                    const term = (tagInput.value || '').trim();
                    if (term.length < 2) {
                        while (tagSuggestions.firstChild) {
                            tagSuggestions.removeChild(tagSuggestions.firstChild);
                        }
                        return;
                    }
                    const tags = await prov.suggestTags(term);
                    if (change !== providerChange || tagInput.value.trim() !== term) {
                        return;
                    }
                    while (tagSuggestions.firstChild) {
                        tagSuggestions.removeChild(tagSuggestions.firstChild);
                    }
                    for (const t of tags) {
                        if (!t || !t.name) {
                            continue;
                        }
                        const opt = document.createElement('option');
                        opt.value = t.name;
                        if (t.modelCount) {
                            opt.label = `${t.name} (${t.modelCount})`;
                        }
                        tagSuggestions.appendChild(opt);
                    }
                }, 250);
            });

            prevBtn.onclick = () => {
                if (state.cursorMode) {
                    if (state.cursorStack.length === 0) {
                        return;
                    }
                    state.cursor = state.cursorStack.pop() || '';
                    state.nextCursor = '';
                    state.hasNextCursor = false;
                    runSearch(null);
                }
                else {
                    runSearch(Math.max(1, state.page - 1));
                }
            };
            nextBtn.onclick = () => {
                if (state.cursorMode) {
                    if (!state.hasNextCursor || !state.nextCursor) {
                        return;
                    }
                    state.cursorStack.push(state.cursor || '');
                    state.cursor = state.nextCursor;
                    state.nextCursor = '';
                    state.hasNextCursor = false;
                    runSearch(null);
                }
                else if (getProvider(state.providerId)?.id === 'hartsy') {
                    if (!state.hasMore) {
                        return;
                    }
                    runSearch(state.page + 1);
                }
                else {
                    runSearch(Math.min(state.totalPages, state.page + 1));
                }
            };

            wrapper.dataset.modelBrowserBrowserDone = 'true';
            const rightCol = wrapper.querySelector('.model-browser-col-right');
            (rightCol || main).appendChild(card);
            applyTranslations(card);
            // Session initialization runs even when Model Downloader is hidden. Browse only when the user opens it.
            const observer = new IntersectionObserver(entries => {
                if (entries.some(entry => entry.isIntersecting)) {
                    observer.disconnect();
                    if (!providerChange && !searchId) {
                        switchProvider();
                    }
                }
            });
            observer.observe(wrapper);
            return true;
        }
    };
})();
