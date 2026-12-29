using Hartsy.Extensions.Downloads;
using Hartsy.Extensions.Providers;
using Newtonsoft.Json.Linq;
using SwarmUI.Accounts;
using SwarmUI.Core;
using SwarmUI.Text2Image;
using SwarmUI.WebAPI;

namespace Hartsy.Extensions;

/// <summary>Registers and routes all Model Browser API endpoints.</summary>
[API.APIClass("Browse model providers and manage model downloads.")]
public static class ModelBrowserAPI
{
    public static JObject CachedDownloadRoots;
    public static long CachedDownloadRootsTimestamp;
    public const long DownloadRootsCacheTtlMs = 30_000;
    public static readonly object RootsLock = new();

    /// <summary>Registers all Model Browser API call handlers with the SwarmUI API system.</summary>
    public static void Register()
    {
        API.RegisterAPICall(ModelBrowserListProviders, false, ModelBrowser.PermModelBrowser);
        API.RegisterAPICall(ModelBrowserGetDownloadRoots, false, ModelBrowser.PermModelBrowser);
        API.RegisterAPICall(ModelBrowserGetFeaturedModels, false, ModelBrowser.PermModelBrowser);
        API.RegisterAPICall(ModelBrowserCivitaiSearch, false, ModelBrowser.PermModelBrowserBrowse);
        API.RegisterAPICall(ModelBrowserCivitaiTags, false, ModelBrowser.PermModelBrowserBrowse);
        API.RegisterAPICall(ModelBrowserCivitaiImages, false, ModelBrowser.PermModelBrowserBrowse);
        API.RegisterAPICall(ModelBrowserCivitaiVersionCheck, false, ModelBrowser.PermModelBrowserBrowse);
        API.RegisterAPICall(ModelBrowserCivitaiFilterOptions, false, ModelBrowser.PermModelBrowserBrowse);
        API.RegisterAPICall(ModelBrowserCivitaiVersionFiles, false, ModelBrowser.PermModelBrowserBrowse);
        API.RegisterAPICall(ModelBrowserHuggingFaceSearch, false, ModelBrowser.PermModelBrowserBrowse);
        API.RegisterAPICall(ModelBrowserHuggingFaceFiles, false, ModelBrowser.PermModelBrowserBrowse);
        API.RegisterAPICall(ModelBrowserHuggingFaceImage, false, ModelBrowser.PermModelBrowserBrowse);
        API.RegisterAPICall(ModelBrowserHartsySearch, false, ModelBrowser.PermModelBrowserBrowse);
        API.RegisterAPICall(ModelBrowserHartsyFilterOptions, false, ModelBrowser.PermModelBrowserBrowse);
        API.RegisterAPICall(ModelBrowserHartsyDownload, false, ModelBrowser.PermModelBrowserBrowse);
        API.RegisterAPICall(ModelBrowserHartsyVersions, false, ModelBrowser.PermModelBrowserBrowse);
        API.RegisterAPICall(ModelBrowserHartsyModelDetails, false, ModelBrowser.PermModelBrowserBrowse);
        API.RegisterAPICall(ModelBrowserListDownloads, false, ModelBrowser.PermModelBrowser);
        API.RegisterAPICall(ModelBrowserDestination, false, Permissions.DownloadModels);
        API.RegisterAPICall(ModelBrowserStartDownload, false, Permissions.DownloadModels);
        API.RegisterAPICall(ModelBrowserResumeDownload, false, Permissions.DownloadModels);
        API.RegisterAPICall(ModelBrowserCancelDownload, false, Permissions.DownloadModels);
        API.RegisterAPICall(ModelBrowserClearDownload, false, Permissions.DownloadModels);
    }

    /// <summary>Returns a list of all registered download providers with their capabilities.</summary>
    [API.APIDescription("Returns a list of all registered download providers with their capabilities.", "\"success\": true, \"providers\": [{ \"id\": \"civitai\", \"displayName\": \"CivitAI\", ... }]")]
    public static Task<JObject> ModelBrowserListProviders(Session session)
    {
        JArray providers = [];
        foreach (IModelBrowserProvider p in ModelBrowserProviderRegistry.Providers)
        {
            providers.Add(new JObject()
            {
                ["id"] = p.ProviderId,
                ["displayName"] = p.DisplayName,
                ["supportsFilters"] = p.SupportsFilters,
                ["supportsNsfw"] = p.SupportsNsfw
            });
        }
        return Task.FromResult(new JObject()
        {
            ["success"] = true,
            ["providers"] = providers
        });
    }

    /// <summary>Returns a cached mapping of model type keys to their filesystem download folder paths.</summary>
    [API.APIDescription("Returns a cached mapping of model type keys to their filesystem download folder paths.", "\"success\": true, \"roots\": { \"Stable-Diffusion\": \"path/to/models\", ... }")]
    public static Task<JObject> ModelBrowserGetDownloadRoots(Session session)
    {
        if (CachedDownloadRoots is not null && Environment.TickCount64 - CachedDownloadRootsTimestamp < DownloadRootsCacheTtlMs)
        {
            return Task.FromResult(CachedDownloadRoots);
        }
        lock (RootsLock)
        {
            if (CachedDownloadRoots is not null && Environment.TickCount64 - CachedDownloadRootsTimestamp < DownloadRootsCacheTtlMs)
            {
                return Task.FromResult(CachedDownloadRoots);
            }
            JObject roots = new();
            foreach ((string key, T2IModelHandler handler) in Program.T2IModelSets)
            {
                roots[key] = handler.DownloadFolderPath ?? "";
            }
            JObject result = new()
            {
                ["success"] = true,
                ["roots"] = roots
            };
            CachedDownloadRoots = result;
            CachedDownloadRootsTimestamp = Environment.TickCount64;
            return Task.FromResult(result);
        }
    }

    /// <summary>Searches CivitAI for models matching the given query and filters.</summary>
    [API.APIDescription("Searches CivitAI for models matching the given query and filters.", "\"success\": true, \"items\": [...]")]
    public static async Task<JObject> ModelBrowserCivitaiSearch(Session session,
        [API.APIParameter("Search query text. Prefix with @username to filter by creator.")] string query = "",
        [API.APIParameter("Page number for pagination.")] int page = 1,
        [API.APIParameter("Maximum results per page.")] int limit = 24,
        [API.APIParameter("Cursor for cursor-based pagination.")] string cursor = "",
        [API.APIParameter("Model type filter (e.g. Checkpoint, LORA).")] string type = "",
        [API.APIParameter("Base model filter (e.g. SDXL, Flux.1 D).")] string baseModel = "",
        [API.APIParameter("Sort order (Highest Rated, Most Downloaded, Newest, Oldest, Most Liked, Most Discussed, Most Collected).")] string sort = "Most Downloaded",
        [API.APIParameter("Whether to include NSFW results. Routes to civitai.red when true.")] bool includeNsfw = false,
        [API.APIParameter("Time period filter (AllTime, Year, Month, Week, Day).")] string period = "",
        [API.APIParameter("Filter by creator username (alternative to @user prefix in query).")] string username = "",
        [API.APIParameter("Filter by a single tag name.")] string tag = "",
        [API.APIParameter("Only include models that can be generated on Civitai.")] bool supportsGeneration = false,
        [API.APIParameter("Only include models trained on the Civitai platform.")] bool fromPlatform = false)
    {
        return await CivitAIProvider.Instance.SearchAsync(session, query, page, limit, cursor, type, baseModel, sort, includeNsfw, period, username, tag, supportsGeneration, fromPlatform);
    }

    /// <summary>Searches CivitAI tag names for autocomplete suggestions.</summary>
    [API.APIDescription("Searches CivitAI tag names for autocomplete suggestions.", "\"success\": true, \"tags\": [{ \"name\": \"...\", \"modelCount\": 123 }]")]
    public static async Task<JObject> ModelBrowserCivitaiTags(Session session,
        [API.APIParameter("Tag query prefix.")] string query = "",
        [API.APIParameter("Maximum suggestions to return.")] int limit = 20)
    {
        return await CivitAIProvider.Instance.GetTagsAsync(session, query, limit);
    }

    /// <summary>Fetches example images with prompt metadata for a CivitAI model version.</summary>
    [API.APIDescription("Fetches example images with prompt metadata for a CivitAI model version.", "\"success\": true, \"images\": [{ \"url\": \"...\", \"prompt\": \"...\", ... }]")]
    public static async Task<JObject> ModelBrowserCivitaiImages(Session session,
        [API.APIParameter("CivitAI model version ID.")] long modelVersionId = 0,
        [API.APIParameter("Maximum images to return.")] int limit = 6,
        [API.APIParameter("Whether to include NSFW image results.")] bool includeNsfw = false)
    {
        return await CivitAIProvider.Instance.GetExampleImagesAsync(session, modelVersionId, limit, includeNsfw);
    }

    /// <summary>Pre-flight check for a CivitAI model version: returns auth and early-access state.</summary>
    [API.APIDescription("Pre-flight check for a CivitAI model version.", "\"success\": true, \"requireAuth\": false, \"inEarlyAccess\": false, ...")]
    public static async Task<JObject> ModelBrowserCivitaiVersionCheck(Session session,
        [API.APIParameter("CivitAI model version ID.")] long modelVersionId = 0)
    {
        return await CivitAIProvider.Instance.CheckVersionAsync(session, modelVersionId);
    }

    /// <summary>Returns CivitAI's live model-type and base-model enum values, used to keep the type/base-model filter dropdowns current.</summary>
    [API.APIDescription("Returns CivitAI's live model-type and base-model enum values.", "\"success\": true, \"types\": [...], \"baseModels\": [...]")]
    public static async Task<JObject> ModelBrowserCivitaiFilterOptions(Session session)
    {
        return await CivitAIProvider.Instance.GetFilterOptionsAsync(session);
    }

    /// <summary>Fetches every downloadable file (all format/precision variants) for a specific CivitAI model version.</summary>
    [API.APIDescription("Fetches every downloadable file for a specific CivitAI model version.", "\"success\": true, \"files\": [{ \"fileName\": \"...\", \"downloadUrl\": \"...\", \"format\": \"SafeTensor\", \"precision\": \"fp8\" }]")]
    public static async Task<JObject> ModelBrowserCivitaiVersionFiles(Session session,
        [API.APIParameter("CivitAI model version ID.")] long modelVersionId = 0)
    {
        return await CivitAIProvider.Instance.GetVersionFilesAsync(session, modelVersionId);
    }

    /// <summary>Searches Hugging Face for models matching the given query and filters.</summary>
    [API.APIDescription("Searches Hugging Face for models matching the given query and filters.", "\"success\": true, \"items\": [...]")]
    public static async Task<JObject> ModelBrowserHuggingFaceSearch(Session session,
        [API.APIParameter("Search query text.")] string query = "",
        [API.APIParameter("Maximum results per page.")] int limit = 24,
        [API.APIParameter("Cursor for pagination.")] string cursor = "",
        [API.APIParameter("Pipeline tag filter (e.g. text-to-image).")] string pipelineTag = "",
        [API.APIParameter("Library filter (e.g. diffusers, transformers, gguf).")] string library = "",
        [API.APIParameter("Sort order (downloads, likes, lastModified, createdAt).")] string sort = "",
        [API.APIParameter("Filter by author/org.")] string author = "")
    {
        return await HuggingFaceProvider.Instance.SearchAsync(session, query, limit, cursor, pipelineTag, library, sort, author);
    }

    /// <summary>Lists downloadable files for a specific Hugging Face model repository.</summary>
    [API.APIDescription("Lists downloadable files for a specific Hugging Face model repository.", "\"success\": true, \"files\": [{ \"fileName\": \"...\", \"downloadUrl\": \"...\", \"fileSize\": 123 }]")]
    public static async Task<JObject> ModelBrowserHuggingFaceFiles(Session session,
        [API.APIParameter("The Hugging Face model ID (e.g. user/repo).")] string modelId,
        [API.APIParameter("Maximum number of files to return.")] int limit = 500)
    {
        return await HuggingFaceProvider.Instance.ListFilesAsync(session, modelId, limit);
    }

    /// <summary>Fetches a preview image for a Hugging Face model.</summary>
    [API.APIDescription("Fetches a preview image for a Hugging Face model.", "\"success\": true, \"image\": \"data:image/png;base64,...\"")]
    public static async Task<JObject> ModelBrowserHuggingFaceImage(Session session,
        [API.APIParameter("The Hugging Face model ID (e.g. user/repo).")] string modelId)
    {
        return await HuggingFaceProvider.Instance.GetPreviewImageAsync(session, modelId);
    }

    /// <summary>Searches Hartsy for models matching the given query, architecture, and tags.</summary>
    [API.APIDescription("Searches Hartsy for models. Temporary outages, timeouts and rate limits return success=false and unavailable=true.",
        "\"success\": true, \"mode\": \"page\", \"page\": 1, \"totalPages\": 1, \"totalItems\": 0, \"hasMore\": false, \"nextCursor\": null, \"items\": []")]
    public static async Task<JObject> ModelBrowserHartsySearch(Session session,
        [API.APIParameter("Search query text.")] string query = "",
        [API.APIParameter("Page number, clamped to 1–500.")] int page = 1,
        [API.APIParameter("Results per page, clamped to 1–100.")] int limit = 24,
        [API.APIParameter("Comma-separated architecture IDs. Empty or All includes every architecture.")] string architecture = "",
        [API.APIParameter("Descending sort by downloads, created_at, updated_at or title. Other values use downloads.")] string sort = "popular",
        [API.APIParameter("Comma-separated tag filter.")] string tags = "")
    {
        return await HartsyProvider.Instance.SearchAsync(session, query, page, limit, "", "", architecture, sort, false, tags);
    }

    /// <summary>Returns available filter options (architectures, tags) from the Hartsy API.</summary>
    [API.APIDescription("Returns Hartsy catalog filters. Temporary outages, timeouts and rate limits return success=false and unavailable=true.",
        "\"success\": true, \"architectures\": [...], \"tags\": [...], \"uploadSources\": [...], \"generateTiers\": [...]")]
    public static async Task<JObject> ModelBrowserHartsyFilterOptions(Session session)
    {
        return await HartsyProvider.Instance.GetFilterOptionsAsync(session);
    }

    /// <summary>Returns the curated list of featured/recommended models.</summary>
    [API.APIDescription("Returns the curated list of featured/recommended models.", "\"success\": true, \"models\": [...]")]
    public static Task<JObject> ModelBrowserGetFeaturedModels(Session session)
    {
        return Task.FromResult(FeaturedModels.GetFeatured());
    }

    /// <summary>Fetches download info for a Hartsy model, recording analytics. Includes the SwarmUI folder type and the metadata sidecar to save beside the file.</summary>
    [API.APIDescription("Fetches download info for a Hartsy model.", "\"success\": true, \"downloadUrl\": \"...\", \"hashSha256\": \"...\", \"swarmType\": \"LoRA\", \"metadata\": \"{...}\", \"torrent\": { ... }")]
    public static async Task<JObject> ModelBrowserHartsyDownload(Session session,
        [API.APIParameter("The Hartsy model ID.")] string modelId)
    {
        return await HartsyProvider.Instance.GetModelDownloadAsync(session, modelId);
    }

    /// <summary>Fetches a Hartsy model family's versions, each with the precision variants that version ships in.</summary>
    [API.APIDescription("Fetches a Hartsy model family's versions, each with its precision variants.", "\"success\": true, \"familyId\": \"...\", \"groups\": [{ \"key\": \"...\", \"label\": \"Original\", \"precisions\": [\"q4_k_s\"], \"primary\": { ... }, \"variants\": [{ ... }] }]")]
    public static async Task<JObject> ModelBrowserHartsyVersions(Session session,
        [API.APIParameter("The Hartsy model ID.")] string modelId)
    {
        return await HartsyProvider.Instance.GetModelVersionsAsync(session, modelId);
    }

    /// <summary>Fetches full details (title, description, architecture, thumbnail) for a single Hartsy model.</summary>
    [API.APIDescription("Fetches full details for a single Hartsy model.", "\"success\": true, \"title\": \"...\", \"image\": \"...\", \"description\": \"...\", \"architecture\": \"...\"")]
    public static async Task<JObject> ModelBrowserHartsyModelDetails(Session session,
        [API.APIParameter("The Hartsy model ID.")] string modelId)
    {
        return await HartsyProvider.Instance.GetModelDetailsAsync(session, modelId);
    }

    /// <summary>Lists every download (in progress, paused, errored, or recently completed) owned by the calling user.</summary>
    [API.APIDescription("Lists every download owned by the calling user, in any state.",
        "\"success\": true, \"downloads\": [{ \"id\": \"...\", \"state\": \"downloading\", \"downloadedBytes\": 123, \"totalBytes\": 456, \"perSecond\": 78, ... }]")]
    public static Task<JObject> ModelBrowserListDownloads(Session session,
        [API.APIParameter("Include preview images. Set false for progress polls.")] bool includeImages = true)
    {
        return Task.FromResult(DownloadManager.ListForUser(session, includeImages));
    }

    /// <summary>Previews a download or lists the current destination without creating directories.</summary>
    [API.APIDescription("Preview a destination or list its folders and model files.", "\"success\": true, \"path\": \"LoRA/Example.safetensors\", \"exists\": false")]
    public static Task<JObject> ModelBrowserDestination(Session session,
        [API.APIParameter("Model type.")] string type,
        [API.APIParameter("Whether to use GGUF routing.")] bool gguf = false,
        [API.APIParameter("Selected relative folder.")] string folder = "",
        [API.APIParameter("Save as name.")] string name = "",
        [API.APIParameter("List this folder instead of resolving a filename.")] bool list = false)
    {
        return Task.FromResult(DownloadManager.InspectDestination(session, type, gguf, folder, name, list));
    }

    /// <summary>Starts a new resumable model download. Progress, pause, and resume state are tracked server-side and survive page reloads.</summary>
    [API.APIDescription("Starts a new resumable model download.", "\"success\": true, \"download\": { \"id\": \"...\", \"state\": \"downloading\", ... }")]
    public static Task<JObject> ModelBrowserStartDownload(Session session,
        [API.APIParameter("The URL to download a model from.")] string url,
        [API.APIParameter("The model's sub-type, eg `Stable-Diffusion`, `LoRA`, etc.")] string type,
        [API.APIParameter("The filename to use for the model.")] string name,
        [API.APIParameter("Optional raw text of JSON metadata to inject into the model.")] string metadata = null,
        [API.APIParameter("Optional preview image (URL or data URI) to inject as the model thumbnail.")] string image = null,
        [API.APIParameter("Optional selected path relative to the model root.")] string folder = "")
    {
        return Task.FromResult(DownloadManager.Start(session, url, type, name, metadata, image, folder));
    }

    /// <summary>Resumes a paused or errored download from its last saved byte offset.</summary>
    [API.APIDescription("Resumes a paused or errored download from its last saved byte offset.", "\"success\": true, \"download\": { \"id\": \"...\", \"state\": \"downloading\", ... }")]
    public static Task<JObject> ModelBrowserResumeDownload(Session session,
        [API.APIParameter("The download ID to resume.")] string id)
    {
        return Task.FromResult(DownloadManager.Resume(session, id));
    }

    /// <summary>Cancels an in-progress download. The partial file is kept on disk so it can be resumed later.</summary>
    [API.APIDescription("Cancels an in-progress download, keeping the partial file for a later resume.", "\"success\": true, \"download\": { \"id\": \"...\", \"state\": \"paused\", ... }")]
    public static async Task<JObject> ModelBrowserCancelDownload(Session session,
        [API.APIParameter("The download ID to cancel.")] string id)
    {
        return await DownloadManager.CancelAsync(session, id);
    }

    /// <summary>Deletes a paused/errored download's partial file and forgets it, or just dismisses a completed one (the finished model file is untouched).</summary>
    [API.APIDescription("Deletes a paused/errored download's partial file and forgets it, or dismisses a completed one without touching the finished model file.", "\"success\": true")]
    public static Task<JObject> ModelBrowserClearDownload(Session session,
        [API.APIParameter("The download ID to clear.")] string id)
    {
        return Task.FromResult(DownloadManager.Clear(session, id));
    }
}
