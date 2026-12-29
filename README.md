# SwarmUI Model Browser

![Model Browser overview](Assets/screenshots/overview.webp)

A full-featured model browser for [SwarmUI](https://github.com/mcmonkeyprojects/SwarmUI)'s **Utilities > Model Downloader** tab. Search, preview, and download models from **CivitAI**, **Hugging Face**, and **Hartsy** without leaving SwarmUI or hand-typing a URL.

> [!NOTE]
> SwarmUI's Model Downloader provides the manual URL form and CivitAI selectors. Model Browser adds provider search, destination browsing and a resumable server-side transfer manager. The extension handles downloads started from this tab.

## Table of Contents

1. [Features](#features)
2. [Installation](#installation)
3. [Usage](#usage)
4. [Providers](#providers)
5. [Configuration](#configuration)
6. [Network Connections](#network-connections)
7. [Permissions](#permissions)
8. [API Reference](#api-reference)
9. [Troubleshooting](#troubleshooting)
10. [Contributing](#contributing)
11. [License](#license)

## Features

### Model Browser

![Recommended Models panel](Assets/screenshots/recommended_models.webp)

- **Three providers, one interface**: switch between Hartsy, CivitAI, and Hugging Face with a dropdown; each keeps its own search/filter state
- **Filters**: model type / architecture, base model, sort, tags, and (CivitAI only) NSFW, per provider. See [Providers](#providers) for exactly what each one supports
- **Page or cursor pagination**, whichever the active provider's API uses
- **Model cards**: thumbnail, title, creator, download count, and type/base-model badges, plus a version/format picker on cards that have more than one downloadable file; click a card's thumbnail (or its **Download** button) to load that exact file's URL straight into the manual downloader on the left

  <img src="Assets/screenshots/model_card.webp" alt="A single model card" width="380">

- **Recommended Models**: a curated panel pulled from the SwarmUI docs' [Image](https://github.com/mcmonkeyprojects/SwarmUI/blob/master/docs/Model%20Support.md), [Video](https://github.com/mcmonkeyprojects/SwarmUI/blob/master/docs/Video%20Model%20Support.md), and [Audio](https://github.com/mcmonkeyprojects/SwarmUI/blob/master/docs/Audio%20Model%20Support.md) docs. Three columns, each model showing its architecture/scale/author and a variant dropdown (FP8, BF16, GGUF, NVFP4, LoRAs, etc.). Current top picks carry a **Recommended** badge. The panel and each column's overflow are independently collapsible, and remember their state.

### Manual Downloader Enhancements

![Manual downloader with CivitAI metadata loaded](Assets/screenshots/manual_download_loaded.webp)

> [!NOTE]
> The **Version** and **File** dropdowns that appear when you paste a CivitAI link are core SwarmUI's, as of its 2026-08-17 Model Downloader update, not this extension's. The extension leaves them alone, and clears them when you replace the loaded model with a Hartsy link.

- **Folder browser**: a collapsible tree of your existing model folders, shown in place of core's flat Folder dropdown and sitting in the same field row; expand and collapse branches, search by path, or use **New Folder** to stage a subfolder under the selection. Nested names use `/`. The directory is created when the download starts. Recent selections are stored per user and model type in this browser.

  ![Folder browser widget](Assets/screenshots/folder_browser.webp)

- **Browse destination files** lists immediate subfolders and model files under the download root. Choose a directory to use it, or **Parent folder** to move up. Searching folders temporarily hides the file list. Users with model visibility restrictions navigate through the filtered tree instead. Files are read-only.
- **Destination preview**: a live path showing exactly where the file will land, updating as you change type/folder/name. It includes the extension and warns about existing files. It is shown relative to your model root (`LoRA/MyModel.safetensors`) rather than as an absolute path, so a shared instance does not print the server's filesystem layout to every user
- **Clipboard paste button** for the URL field
- **Auth error messages** include the available provider response and a link to User Settings for rejected API keys.
- **Resumable downloads**: download state is persisted server-side, so a SwarmUI restart mid-download leaves it paused (not lost); pause, resume, retry, and clear all work per-download from the Downloads list under the manual downloader

### Performance

- Search results cached 60 seconds per provider/query to avoid redundant API calls
- Hugging Face preview images cached 5 minutes on the server, and the last 100 kept in the browser
- Per-provider concurrent request caps (3 for CivitAI/Hartsy, 5 for Hugging Face) so a burst of card renders can't hammer an upstream API
- The legacy download-roots endpoint caches paths for 30 seconds. Destination previews use the current server settings.

## Installation

### Preferred Method (via SwarmUI)

1. Open your SwarmUI instance
2. Go to `Server` > `Extensions`
3. Find **ModelBrowser** and click **Install**
4. Restart SwarmUI when prompted

### Manual Installation

1. Close SwarmUI
2. Clone this repo into `SwarmUI/src/Extensions/SwarmUI-ModelBrowser/`:
   ```bash
   cd SwarmUI/src/Extensions/
   git clone https://github.com/HartsyAI/SwarmUI-ModelBrowser.git
   ```
3. Restart SwarmUI (or use one of the `launch-*-dev` scripts, which rebuild on every launch); the extension compiles automatically
4. Confirm it's enabled under `Server` > `Extensions`

No extra setup is required. Every API key described below is optional.

## Usage

### Browsing and downloading a model

1. Open **Utilities** > **Model Downloader**
2. Pick a provider from the **Source** dropdown on the right (Hartsy is the default)
3. Type a search query, or just scroll the default results
4. Narrow with the filter dropdowns where the provider supports them
5. Click a card's thumbnail, or its **Download** button, to load that file's URL into the **URL** field on the left
6. Pick (or create) a destination folder, confirm the **Save as** name, and click **Download**

Pasting a URL directly (CivitAI, Hugging Face, or any other direct-download link) works the same as it always has in SwarmUI.

### Recommended Models

Open the **Recommended Models** panel, pick a variant from a model's dropdown, and click **Download** to load it into the manual downloader, or **Open** to view its source page first. This list mirrors the current docs' recommendations, so it changes as SwarmUI's own recommendations do.

### Managing downloads

Downloads appear in the **Downloads** list under the manual downloader as soon as you start one. Each shows live progress: bytes transferred, percentage, and speed where the server reports a total size.

![A download in progress](Assets/screenshots/download_in_progress.webp)

An in-progress download can be **Cancel**ed, which keeps the partial file so it can be resumed. A paused or errored one can be **Resume**d or **Retry**d from where it left off, or **Clear**ed to delete the partial file. If the host supplies neither a strong ETag nor a last-modified date, or cannot honor the requested range, the transfer restarts from the beginning. New completions refresh SwarmUI's model list.

![A finished download](Assets/screenshots/download_complete.webp)

Finished downloads turn green and can be **Dismiss**ed. They are hidden by default; tick **Show completed** to keep them in the list. A finished download whose metadata or model-list refresh failed stays visible with a note until you dismiss it.

## Providers

| Provider | Search | Filters | NSFW | Pagination | API Key |
|----------|--------|---------|------|------------|---------|
| **Hartsy** | Yes | Architecture, tags, sort | No | Page-based | Optional |
| **CivitAI** | Yes | Type, base model, sort, period, tag, username | Yes (permission-gated) | Cursor or page | Optional |
| **Hugging Face** | Yes | Pipeline tag, library, sort, author | No | Cursor-based | Optional |

### Hartsy

![Hartsy browse results](Assets/screenshots/hartsy_browse.webp)

[Hartsy](https://hartsy.ai) is a curated model repository being built by the team behind this extension.

> [!IMPORTANT]
> **Hartsy.ai is not yet publicly released.** While it's in this pre-release state, the catalog only contains **base model repackages** (SDXL, FLUX.2, Krea 2, HunyuanImage, and similar; see the screenshot above) rather than community finetunes or LoRAs. Browsing and downloading through this provider works today, but expect the catalog to grow substantially once the site is live.

**Filters:** architecture, tags, sort (newest/updated/title/downloads).

**Notes:**
- Hartsy is the default source. The first catalog request waits until **Model Downloader** is visible. If Hartsy is temporarily unavailable, use **Search** to try again later or select another source. Re-select Hartsy to reload its filters.
- **More formats** on a card lists every precision that version ships in (bf16, fp8, int8, GGUF quants like Q4_K_S), with its file size, so you pick the encoding you want before downloading. A precision your account can't fetch is listed but greyed out, labelled with the tier it needs, so you can still see it exists
- The card menu's **Load versions...** lists the model's other versions (v1.0, v2.0), which is a separate axis from precision: a version is different weights, a precision is the same weights encoded differently
- A pasted Hartsy model link (either `hartsy.ai/models/<id>` or `hartsy.ai/Home?type=models&id=<id>`) resolves through the Hartsy API automatically, the same way a CivitAI link does, so you don't need to use the browser for it to work
- If a specific model doesn't have a direct download link available yet, the manual downloader says so explicitly and disables the Download button, rather than failing silently
- An optional Hartsy API key raises rate limits and unlocks anything gated; browsing works anonymously either way, and an invalid or missing key falls back to a public/anonymous request automatically instead of returning zero results

### CivitAI

![CivitAI browse results](Assets/screenshots/civitai_browse.webp)

[CivitAI](https://civitai.com) is the largest community model repository.

**Filters:** type (Checkpoint, LoRA, VAE, ControlNet, etc.), base model, sort, time period, tag, username (also parseable straight out of `@username` in the search box).

**Notes:**
- Browsing and search follow CivitAI’s next cursor when available, with numbered pages for page-based results
- NSFW results need the `model_browser_nsfw` permission and the NSFW checkbox (see [NSFW filtering](#nsfw-filtering)), and are fetched from `civitai.red` instead of `civitai.com`
- An API key unlocks gated/early-access models and raises rate limits
- A card's default file is the version's primary file when it is `.safetensors`, `.sft` or `.gguf`, else the version's first file of those types; bundled VAE and text encoder files are skipped, as core does

### Hugging Face

![Hugging Face browse results](Assets/screenshots/huggingface_browse.webp)

[Hugging Face](https://huggingface.co) hosts a huge range of ML models.

**Filters:** pipeline tag (text-to-image, image-to-video, text-to-speech, etc.), library (diffusers, transformers, gguf, safetensors, etc.), sort, author.

**Notes:**
- Preview images are fetched lazily with a multi-strategy lookup (a preview image in the repo's file listing, then common filenames, then the README), so a thumbnail may take a moment to appear or may not be available for every repo
- The picker and **Load all files** menu show `.safetensors`, `.sft` and `.gguf` files. The picker includes sizes when available.
- An API token unlocks gated/private repos

## Configuration

### API Keys (all optional)

Every provider works anonymously. Adding a key raises rate limits and/or unlocks gated content:

1. Open **User** > **User Settings**
2. Add whichever keys you want under API Keys:
   - **CivitAI API Key**
   - **Hugging Face API Key**
   - **Hartsy API Key**

   Free Hartsy models search and download without a key. A subscriber-gated Hartsy model needs a key that holds the `models:download` permission, which you grant when you create the key on hartsy.ai.

> [!WARNING]
> Never share your API keys. They're stored in your SwarmUI user data and are only ever sent to the corresponding provider's API.

### NSFW filtering

NSFW results are off by default and only apply to CivitAI (Hartsy and Hugging Face don't expose an NSFW toggle at all). To see them:

1. Grant the `model_browser_nsfw` permission to your user/group under `Server` > `Users & Permissions`
2. Check the NSFW box in the CivitAI browser's filter row

## Network Connections

This extension talks to external hosts only when you actively search, browse, or download through it, never in the background, and never without you having initiated the action:

| Host | When | Why |
|---|---|---|
| `civitai.com` / `civitai.red` | Searching/browsing CivitAI, loading a pasted CivitAI URL's metadata, downloading a CivitAI file | CivitAI's public API + CDN (`civitai.red` is used instead of `civitai.com` specifically for NSFW-enabled requests) |
| `huggingface.co` | Searching/browsing Hugging Face, loading file listings/preview images, downloading a file | The Hugging Face Hub API |
| `hartsy.ai` | Searching/browsing Hartsy, resolving a pasted Hartsy link, downloading a Hartsy file | The Hartsy API |

This follows [SwarmUI's extension standards](https://github.com/mcmonkeyprojects/SwarmUI/blob/master/docs/Making%20Extensions.md#extension-standards). The only way to turn this network access off is to disable the extension.

## Permissions

Three permissions, all defaulting to **POWERUSERS**:

| Permission | Description |
|-----------|-------------|
| `model_browser` | Listing providers, download roots, recommended models and download history |
| `model_browser_browse` | Searching/browsing models across providers |
| `model_browser_nsfw` | Including NSFW results (CivitAI only) |

Configure these under `Server` > `Users & Permissions`.

Opening **Utilities → Model Downloader** requires SwarmUI's `utilities_tab` and `download_models` permissions. The latter also controls starting, resuming, canceling and clearing transfers. The extension adds provider controls for users with `model_browser_browse`. Without `model_browser`, SwarmUI's built-in downloader handles transfers because the extension cannot load download history.

## API Reference

All endpoints are SwarmUI `API.RegisterAPICall` handlers (POST, JSON in/out), registered in `WebAPI/ModelBrowserAPI.cs`.

### Discovery

| Endpoint | Permission | Params | Returns |
|---|---|---|---|
| `ModelBrowserListProviders` | `model_browser` | none | `{providers:[{id, displayName, supportsFilters, supportsNsfw}]}` |
| `ModelBrowserGetDownloadRoots` | `model_browser` | none | `{roots:{modelType: folderPath}}` |
| `ModelBrowserGetFeaturedModels` | `model_browser` | none | `{models:[{name, category, note, architecture, author, scale, isRecommended, downloads:[{label, url}]}]}` |

### CivitAI

| Endpoint | Params | Returns |
|---|---|---|
| `ModelBrowserCivitaiSearch` | `query`, `page`, `limit`, `cursor`, `type`, `baseModel`, `sort`, `includeNsfw`, `period`, `username`, `tag`, `supportsGeneration`, `fromPlatform` | `{mode:"cursor"\|"page", page, totalPages, totalItems, nextCursor, items}` |
| `ModelBrowserCivitaiFilterOptions` | none | `{types, baseModels}` (live from CivitAI's `/api/v1/enums`) |
| `ModelBrowserCivitaiTags` | `query`, `limit` | `{tags:[{name, modelCount}]}` |
| `ModelBrowserCivitaiImages` | `modelVersionId`, `limit`, `includeNsfw` | `{images:[{url, width, height, nsfwLevel, prompt, ...}]}` |
| `ModelBrowserCivitaiVersionFiles` | `modelVersionId` | `{files:[{fileName, downloadUrl, fileSize, format, precision, primary}]}` |
| `ModelBrowserCivitaiVersionCheck` | `modelVersionId` | `{requireAuth, canGenerate, earlyAccessEndsAt, hasApiKey, ...}` |

All CivitAI endpoints require `model_browser_browse`.

### Hugging Face

| Endpoint | Params | Returns |
|---|---|---|
| `ModelBrowserHuggingFaceSearch` | `query`, `limit`, `cursor`, `pipelineTag`, `library`, `sort`, `author` | `{mode:"cursor", nextCursor, totalItems, items}` |
| `ModelBrowserHuggingFaceFiles` | `modelId` (required), `limit` | `{files:[{fileName, downloadUrl, fileSize, quantType}], truncated}` |
| `ModelBrowserHuggingFaceImage` | `modelId` (required) | `{image:"data:image/...;base64,..."}` |

All require `model_browser_browse`.

### Hartsy

| Endpoint | Params | Returns |
|---|---|---|
| `ModelBrowserHartsySearch` | `query`, `page`, `limit`, `architecture`, `sort`, `tags` | `{mode:"page", page, totalPages, totalItems, hasMore, items}` |
| `ModelBrowserHartsyFilterOptions` | none | `{architectures, tags, uploadSources, generateTiers}` |
| `ModelBrowserHartsyModelDetails` | `modelId` (required) | `{title, description, architecture, author, image, downloads, tags, ...}` (cached, no analytics recorded) |
| `ModelBrowserHartsyDownload` | `modelId` (required) | `{downloadUrl, fileName, fileSize, hashSha256, swarmType, metadata, torrent?}`. `swarmType` is the SwarmUI folder (`LoRA`, `VAE`, `ControlNet`, `Embedding`, `Clip`, `ClipVision`, or `Stable-Diffusion`) and `metadata` is Hartsy's `.swarm.json` sidecar, saved beside the file. Records a download analytics event on Hartsy's side, not cached |
| `ModelBrowserHartsyVersions` | `modelId` (required) | `{familyId, title, groups:[{key, label, precisions, primary, variants}]}`. One group per version; `primary` is the file the site generates with and `variants` are those same weights in other precisions |

During a temporary outage, timeout or rate limit, or when the catalog returns an unreadable response, `ModelBrowserHartsySearch` and `ModelBrowserHartsyFilterOptions` return `{"success":false,"unavailable":true}`. These responses are never cached.

All require `model_browser_browse`.

### Download lifecycle

| Endpoint | Permission | Params | Returns |
|---|---|---|---|
| `ModelBrowserListDownloads` | `model_browser` | `includeImages` (default true) | `{downloads:[DownloadRecord]}` |
| `ModelBrowserDestination` | `download_models` and model access | `type`, optional `folder`, `name`, `gguf`, `list` | `{path, exists}` or `{folders, files}` |
| `ModelBrowserStartDownload` | `Permissions.DownloadModels` | `url`, `type`, `name` (all required), `folder`, `metadata`, `image` | `{download: DownloadRecord}` |
| `ModelBrowserResumeDownload` | `Permissions.DownloadModels` | `id` (required) | `{download: DownloadRecord}` |
| `ModelBrowserCancelDownload` | `Permissions.DownloadModels` | `id` (required) | `{download: DownloadRecord}` |
| `ModelBrowserClearDownload` | `Permissions.DownloadModels` | `id` (required) | `{success: true}` |

A `DownloadRecord` looks like:
```json
{
  "id": "...", "url": "...", "type": "...", "name": "...", "extension": "...", "image": "...",
  "totalBytes": 0, "downloadedBytes": 0, "perSecond": 0,
  "state": "downloading | paused | errored | completed",
  "error": "...", "note": "...", "createdAtMs": 0, "updatedAtMs": 0
}
```

Downloads are stored per user, so a SwarmUI restart mid-download leaves them **paused**.

## Troubleshooting

### A download is refused (401 or 403)

The failure message names the provider that refused it, quotes the reason that provider gave, and says whether an API key was sent. Add or check the relevant provider's API key in **User Settings** (see [Configuration](#configuration)), then Retry from the Downloads list.

### No search results

- Check your connection
- Try a different query or loosen the filters
- Check SwarmUI's logs for the underlying API error
- For CivitAI, confirm your API key if you're after gated content

### Browser panel missing

1. Confirm the extension is enabled under `Server` > `Extensions`
2. Restart SwarmUI after enabling it
3. Reload the page. Note that a browser hard-refresh on its own is not enough after an extension JS/CSS change: SwarmUI reads those files once per launch and serves them from memory, so the server has to restart first
4. Check the browser console for JS errors

### Missing preview images

Hugging Face images are fetched lazily and aren't guaranteed for every repo; CivitAI images depend on what the model's author uploaded. Check the browser console for fetch errors if a specific thumbnail seems stuck.

## Contributing

Contributions welcome. Before changing the UI, read [DESIGN.md](DESIGN.md): it matches SwarmUI's colors and classes. Areas that would help most:
- Additional provider integrations
- Installed-model history and version tracking
- Improved model metadata display
- Better error messages and user guidance

## License

MIT License. See [LICENSE](LICENSE).

## Credits

- [SwarmUI](https://github.com/mcmonkeyprojects/SwarmUI) by mcmonkey
- [CivitAI](https://civitai.com) for their public model API
- [Hugging Face](https://huggingface.co) for the Hub API
- [Hartsy AI](https://hartsy.ai) for the Hartsy model platform
- The [Hartsy Discord Community](https://discord.gg/nWfCupjhbm) for testing and feedback
