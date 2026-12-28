(function () {
    'use strict';

    /** Destination selection shared by the preview and resumable downloader. */
    class FolderBrowser {
        constructor(mdl, preview) {
            this.mdl = mdl;
            mdl.url.addEventListener('input', () => this.sync());
            this.preview = preview;
            this.states = new Map();
            this.chip = document.createElement('button');
            this.chip.type = 'button';
            this.chip.title = translate('Click to pick a destination folder');
            this.chip.className = 'folder-browser-selected';
            this.chip.setAttribute('aria-controls', 'model_downloader_folder_browser');
            this.chip.setAttribute('aria-expanded', 'false');
            this.panel = createDiv('model_downloader_folder_browser', 'folder-browser', `
                <div class="model-browser-folder-tools">
                    <div class="folder-browser-header">
                        <input type="search" class="auto-text">
                        <button type="button" class="basic-button translate" aria-expanded="false">New Folder</button>
                    </div>
                    <div class="folder-create" hidden>
                        <input type="text" class="auto-text">
                        <button type="button" class="basic-button translate">Add</button>
                    </div>
                </div>
                <div class="model-browser-folder-list">
                    <details class="model-browser-files">
                        <summary class="translate">Browse destination files</summary>
                        <div></div>
                    </details>
                    <div class="folder-tree"></div>
                </div>`);
            this.panel.hidden = true;
            this.files = this.panel.querySelector('details');
            this.files.ontoggle = () => this.listFiles();
            this.listId = 0;
            this.list = this.panel.querySelector('.model-browser-folder-list');
            this.tree = this.panel.querySelector('.folder-tree');
            this.search = this.panel.querySelector('input');
            this.createRow = this.panel.querySelector('.folder-create');
            this.entry = this.createRow.querySelector('input');
            this.search.placeholder = translate('Search folders');
            this.entry.placeholder = translate('Subfolder under selected folder');
            for (const field of [this.search, this.entry]) {
                field.setAttribute('aria-label', field.placeholder);
            }
            mdl.folders.hidden = true;
            if (mdl.newFolderWrap) {
                mdl.newFolderWrap.hidden = true;
            }
            this.entry.oninput = () => this.entry.setCustomValidity('');
            mdl.folders.after(this.chip);
            mdl.folders.closest('.model-downloader-field').after(this.panel);
            applyTranslations(this.panel);
            this.chip.onclick = () => this.toggle(this.panel.hidden);
            this.search.oninput = () => {
                this.render();
                this.list.scrollTop = 0;
            };
            this.newFolder = this.panel.querySelector('button');
            this.newFolder.onclick = () => {
                this.createRow.hidden = !this.createRow.hidden;
                this.newFolder.setAttribute('aria-expanded', String(!this.createRow.hidden));
                if (!this.createRow.hidden) {
                    this.entry.focus();
                }
            };
            this.createRow.querySelector('button').onclick = () => this.create();
            this.panel.onkeydown = e => {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    this.toggle(false);
                }
                else if (e.key === 'Enter' && e.target === this.entry) {
                    e.preventDefault();
                    this.create();
                }
            };
            mdl.name.addEventListener('change', () => this.sync());
            mdl.type.addEventListener('change', () => this.sync());
            // Core assigns type and name directly on metadata loads, then calls nameInput().
            const nameInput = mdl.nameInput.bind(mdl);
            mdl.nameInput = () => {
                nameInput();
                this.sync();
            };
            const reload = mdl.reloadFolders.bind(mdl);
            mdl.reloadFolders = () => {
                reload();
                this.index = null;
                this.sync();
            };
            this.sync();
        }

        /** Switch type without carrying a destination from another model family. */
        sync() {
            const type = this.mdl.type.value === 'Stable-Diffusion' && this.mdl.url.value.endsWith('.gguf')
                ? 'Diffusion-Models' : this.mdl.type.value;
            if (this.type !== type) {
                this.type = type;
                this.list.scrollTop = 0;
                this.path = '';
                this.index = null;
                this.search.value = this.entry.value = '';
                this.createRow.hidden = true;
                this.newFolder.setAttribute('aria-expanded', 'false');
                if (!this.states.has(this.type)) {
                    const key = 'model_browser_recent_v2:' + user_id + ':' + this.type;
                    let recent = [];
                    try {
                        recent = JSON.parse(localStorage.getItem(key) || '[]').filter(p => typeof p === 'string' && p).slice(0, 12);
                    }
                    catch {
                        // Storage may be disabled.
                    }
                    this.states.set(this.type, { key, recent, discovered: new Set(), pending: new Set(), expanded: new Set() });
                }
                this.state = this.states.get(this.type);
            }
            const location = JSON.stringify([this.type, this.path, this.mdl.url.value.endsWith('.gguf')]);
            if (location !== this.location || !this.index) {
                this.location = location;
                this.listFiles();
            }
            this.chip.textContent = this.path || translate('Root Folder');
            this.preview(this.path);
            if (!this.panel.hidden && !this.index) {
                this.render();
            }
        }

        /** Open the picker or restore focus to the destination button. */
        toggle(open) {
            this.panel.hidden = !open;
            this.chip.setAttribute('aria-expanded', String(open));
            if (open) {
                this.search.value = '';
                this.render();
                this.listFiles();
                this.list.scrollTop = 0;
                this.search.focus();
            }
            else {
                this.createRow.hidden = true;
                this.newFolder.setAttribute('aria-expanded', 'false');
                this.entry.value = '';
                this.entry.setCustomValidity('');
                this.chip.focus();
            }
        }

        /** Load direct children, including empty directories absent from the model inventory. */
        async listFiles() {
            const request = ++this.listId;
            if (this.panel.hidden || !this.files.open) {
                return;
            }
            const body = this.files.querySelector('div');
            body.textContent = translate('Loading...');
            const folder = this.path;
            try {
                const result = await window.ModelBrowser.Utils.genericRequestAsync('ModelBrowserDestination', {
                    type: this.type, folder, gguf: this.mdl.url.value.endsWith('.gguf'), list: true
                });
                if (request !== this.listId) {
                    return;
                }
                const items = document.createDocumentFragment();
                const navigate = (label, path, parent = false) => {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.className = 'basic-button';
                    button.classList.add(parent ? 'model-browser-parent' : 'model-browser-directory');
                    button.textContent = label;
                    button.onclick = () => {
                        this.search.value = '';
                        if (path) {
                            this.state.discovered.add(path);
                            this.state.pending.delete(path);
                        }
                        this.index = null;
                        this.select(path, false);
                        this.files.querySelector('summary').focus();
                    };
                    items.append(button);
                };
                if (folder) {
                    navigate(translate('Parent folder'), folder.split('/').slice(0, -1).join('/'), true);
                }
                for (const child of result.folders) {
                    navigate(child + '/', folder ? folder + '/' + child : child);
                }
                for (const file of result.files) {
                    const line = document.createElement('div');
                    line.textContent = file;
                    items.append(line);
                }
                if (!result.files.length) {
                    items.append(translate('No model files in this folder.'));
                }
                body.replaceChildren(items);
            }
            catch {
                if (request === this.listId) {
                    body.textContent = translate('Could not list this destination.');
                }
            }
        }

        /** Commit one selection and remember it even if storage is unavailable. */
        select(path, close = true) {
            this.path = path;
            const state = this.state;
            if (path) {
                if (state.recent.includes(path) && !state.discovered.has(path) && !this.known?.has(path)) {
                    state.pending.add(path);
                    this.index = null;
                }
                state.recent = [path, ...state.recent.filter(p => p !== path)].slice(0, 12);
                try {
                    localStorage.setItem(state.key, JSON.stringify(state.recent));
                }
                catch {
                    // The in-memory list still works.
                }
                let parent = path;
                while (parent.includes('/')) {
                    parent = parent.slice(0, parent.lastIndexOf('/'));
                    state.expanded.add(parent);
                }
            }
            this.sync();
            if (close) {
                this.toggle(false);
            }
        }

        /** Stage a relative path until the downloader creates it on disk. */
        create() {
            const parts = this.entry.value.replaceAll('\\', '/').split('/').map(part => part.trim());
            if (parts.some(part => !part || part === '.' || part === '..' || /[:*?"<>|]/.test(part))) {
                this.entry.setCustomValidity(translate('Enter a valid relative folder name.'));
                this.entry.reportValidity();
                return;
            }
            this.entry.setCustomValidity('');
            const path = [this.path, ...parts].filter(Boolean).join('/');
            this.state.pending.add(path);
            this.index = null;
            this.entry.value = '';
            this.select(path);
        }

        /** Build the tree once per inventory update, including empty staged folders. */
        buildIndex() {
            this.index = new Map();
            const add = path => {
                let branch = this.index;
                for (const part of path.split('/')) {
                    if (!branch.has(part)) {
                        branch.set(part, new Map());
                    }
                    branch = branch.get(part);
                }
            };
            const folders = new Set();
            for (const model of coreModelMap[this.type === 'Diffusion-Models' ? 'Stable-Diffusion' : this.type] || []) {
                const last = model.lastIndexOf('/');
                if (last > 0) {
                    let parent = model.slice(0, last);
                    while (parent && !folders.has(parent)) {
                        folders.add(parent);
                        parent = parent.slice(0, Math.max(0, parent.lastIndexOf('/')));
                    }
                }
            }
            for (const path of this.state.discovered) {
                folders.add(path);
            }
            this.known = new Set(folders);
            for (const path of this.state.pending) {
                if (folders.has(path)) {
                    this.state.pending.delete(path);
                }
                else {
                    folders.add(path);
                }
            }
            for (const path of [...folders].sort()) {
                add(path);
            }
        }

        /** Use native buttons for touch and keyboard navigation. */
        row(path, label, expandable = false) {
            const row = createDiv(null, 'folder-item');
            row.classList.toggle('selected', path === this.path);
            if (expandable) {
                const toggle = document.createElement('button');
                toggle.type = 'button';
                toggle.className = 'folder-toggle';
                toggle.setAttribute('aria-label', translate('Toggle folder') + ' ' + label);
                const expanded = this.state.expanded;
                toggle.setAttribute('aria-expanded', String(expanded.has(path)));
                toggle.onclick = () => {
                    if (expanded.has(path)) {
                        expanded.delete(path);
                    }
                    else {
                        expanded.add(path);
                    }
                    this.render(path);
                };
                row.append(toggle);
            }
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'folder-name';
            if (path === this.path) {
                button.setAttribute('aria-current', 'true');
            }
            button.textContent = label + (this.state.pending.has(path) ? ' (' + translate('New') + ')' : '');
            button.onclick = () => this.select(path);
            row.append(button);
            return row;
        }

        /** Filter by full path without losing the user's expanded branches. */
        render(focusPath) {
            if (!this.index) {
                this.buildIndex();
            }
            const filter = this.search.value.trim().toLowerCase();
            const fragment = document.createDocumentFragment();
            this.files.hidden = !!filter;
            let focus;
            const walk = (branch, parent, target) => {
                for (const [name, children] of branch) {
                    const path = parent ? parent + '/' + name : name;
                    if (!filter || path.toLowerCase().includes(filter)) {
                        const row = this.row(path, filter ? path : name, !filter && children.size > 0);
                        target.append(row);
                        if (path === focusPath) {
                            focus = row.querySelector('button');
                        }
                    }
                    if (filter) {
                        walk(children, path, target);
                    }
                    else if (children.size && this.state.expanded.has(path)) {
                        const group = createDiv(null, 'folder-children');
                        target.append(group);
                        walk(children, path, group);
                    }
                }
            };
            if (!filter && this.state.recent.length) {
                // Keep the native open state even when filtering temporarily detaches the section.
                const recent = this.state.recentPanel ??= document.createElement('details');
                const title = document.createElement('summary');
                title.textContent = translate('Recent');
                recent.replaceChildren(title);
                for (const path of this.state.recent) {
                    recent.append(this.row(path, path));
                }
                fragment.append(recent);
            }
            fragment.append(this.row('', translate('Root Folder')));
            walk(this.index, '', fragment);
            if (filter && fragment.childElementCount === 1) {
                const empty = createDiv(null, 'model-browser-folder-empty');
                empty.textContent = translate('No matching folders');
                fragment.append(empty);
            }
            this.tree.replaceChildren(fragment);
            focus?.focus();
        }
    }

    window.ModelBrowser.Components.FolderBrowser = FolderBrowser;
})();
