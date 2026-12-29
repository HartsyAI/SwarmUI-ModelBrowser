using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using SwarmUI.Accounts;
using SwarmUI.Core;
using SwarmUI.Utils;
using SwarmUI.WebAPI;
using System.Net;
using System.Net.Http;
using System.Web;

namespace Hartsy.Extensions.Providers;

/// <summary>Provider implementation for searching and fetching models from the Hartsy API.</summary>
public class HartsyProvider : IModelBrowserProvider
{
    public static readonly HartsyProvider Instance = new();
    public string ProviderId => "hartsy";
    public string DisplayName => "Hartsy";
    public bool SupportsFilters => true;
    public bool SupportsNsfw => false;
    public const string BaseUrl = "https://hartsy.ai/api/external";
    /// <summary>The site itself. Its download routes (the model bytes and the metadata sidecar) sit beside the API, not under it.</summary>
    public const string SiteOrigin = "https://hartsy.ai";
    public static readonly ProviderCache SearchCache = new(TimeSpan.FromSeconds(60));
    public static readonly ProviderCache FilterCache = new(TimeSpan.FromMinutes(5));
    public static readonly ProviderCache DetailsCache = new(TimeSpan.FromMinutes(5));
    public static readonly SemaphoreSlim RateLimiter = new(3, 3);
    public static readonly HashSet<string> AllowedSorts = ["created_at", "updated_at", "title", "downloads"];

    /// <summary>The SwarmUI model folder a Hartsy model kind is saved to. A checkpoint of any kind has no folder of its own and
    /// is a Stable-Diffusion file.</summary>
    public static string SwarmTypeFor(string modelKind) => modelKind switch
    {
        "lora" or "dora" => "LoRA",
        "controlnet" or "control-lora" => "ControlNet",
        "embedding" => "Embedding",
        "vae" => "VAE",
        "text-encoder" => "Clip",
        "clip-vision" => "ClipVision",
        _ => "Stable-Diffusion"
    };

    /// <summary>Maps one half of a model's access record (<c>generate</c> or <c>download</c>) to camelCase. The API sends
    /// <c>{ mode, tier }</c> with <c>tier</c> null unless <c>mode</c> is <c>tier</c>; a missing record maps to empty strings.</summary>
    public static JObject MapAccess(JToken token)
    {
        JObject access = token as JObject;
        return new JObject()
        {
            ["mode"] = access?.Value<string>("mode") ?? "",
            ["tier"] = access?.Value<string>("tier") ?? ""
        };
    }

    /// <summary>Retrieves the Hartsy API key from the user's stored credentials.</summary>
    public static string GetApiKey(Session session)
    {
        return session.User.GetGenericData("hartsy_api", "key");
    }

    /// <summary>Adds the Hartsy API key header to an outgoing HTTP request if available.</summary>
    public static void AddApiKeyHeader(HttpRequestMessage request, string apiKey)
    {
        if (!string.IsNullOrEmpty(apiKey))
        {
            request.Headers.Add("X-API-Key", ModelsAPI.TokenTextLimiter.TrimToMatches(apiKey));
        }
    }

    /// <summary>Sends a GET to the Hartsy API with the API key, and repeats it anonymously if the key is refused (401, or 403
    /// without models:read), so public browsing still works with a bad or under-scoped key.</summary>
    private static async Task<(HttpStatusCode status, string body)> GetWithKeyFallbackAsync(string url, string apiKey, CancellationToken cancel = default)
    {
        async Task<(HttpStatusCode, string)> Send(string key)
        {
            using HttpRequestMessage request = new(HttpMethod.Get, url);
            AddApiKeyHeader(request, key);
            using HttpResponseMessage response = await ProviderHttpClient.Client.SendAsync(request, cancel);
            return (response.StatusCode, await response.Content.ReadAsStringAsync());
        }
        (HttpStatusCode status, string body) = await Send(apiKey);
        if (!string.IsNullOrEmpty(apiKey) && (status == HttpStatusCode.Unauthorized || status == HttpStatusCode.Forbidden))
        {
            Logs.Debug($"[ModelBrowser] Hartsy: API key rejected ({(int)status}), retrying as public.");
            (status, body) = await Send("");
        }
        return (status, body);
    }

    /// <summary>Report a temporary catalog outage to the browser without triggering Swarm's WebAPI error handler.</summary>
    private static JObject CatalogUnavailable(string operation, string reason)
    {
        Logs.Debug($"[ModelBrowser] Hartsy {operation} unavailable: {reason}");
        return new JObject() { ["success"] = false, ["unavailable"] = true };
    }

    /// <summary>Bound the wait for interactive catalog requests. Leave download and metadata requests on their normal timeout.</summary>
    private static async Task<(JObject data, JObject failure)> GetCatalogAsync(string url, string apiKey, string operation)
    {
        using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(20));
        try
        {
            (HttpStatusCode status, string body) = await GetWithKeyFallbackAsync(url, apiKey, timeout.Token);
            if ((int)status >= 500 || status is HttpStatusCode.RequestTimeout or HttpStatusCode.TooManyRequests)
            {
                return (null, CatalogUnavailable(operation, $"HTTP {(int)status}"));
            }
            if ((int)status is < 200 or >= 300)
            {
                return (null, new JObject() { ["success"] = false, ["error"] = $"Hartsy {operation} failed (HTTP {(int)status})." });
            }
            JObject response = JObject.Parse(body);
            if (response["success"]?.Type != JTokenType.Boolean)
            {
                return (null, CatalogUnavailable(operation, "Missing catalog status"));
            }
            if (!response.Value<bool>("success"))
            {
                string message = response["error"] is JObject error ? error.Value<string>("message") : response["error"]?.ToString();
                if (string.IsNullOrWhiteSpace(message))
                {
                    message = "Unknown error";
                }
                return (null, new JObject() { ["success"] = false, ["error"] = $"Hartsy API error: {message}" });
            }
            if (response["data"] is not JObject data)
            {
                return (null, CatalogUnavailable(operation, "Missing catalog data"));
            }
            return (data, null);
        }
        catch (JsonException)
        {
            return (null, CatalogUnavailable(operation, "Invalid JSON response"));
        }
        catch (Exception ex) when (ex is HttpRequestException or OperationCanceledException)
        {
            return (null, CatalogUnavailable(operation, ex.Message));
        }
    }

    /// <inheritdoc/>
    public Task<JObject> SearchAsync(Session session, string query = "", int page = 1, int limit = 24, string cursor = "", string type = "", string baseModel = "", string sort = "", bool includeNsfw = false)
    {
        return SearchAsync(session, query, page, limit, cursor, type, baseModel, sort, includeNsfw, tags: "");
    }

    /// <summary>Searches Hartsy models with pagination, architecture filter, sort order, and optional tag filtering.</summary>
    public async Task<JObject> SearchAsync(Session session, string query, int page, int limit, string cursor, string type, string baseModel, string sort, bool includeNsfw, string tags)
    {
        page = Math.Clamp(page, 1, 500);
        limit = Math.Clamp(limit, 1, 100);
        string sortClean = AllowedSorts.Contains((sort ?? "").Trim().ToLowerInvariant()) ? sort.Trim().ToLowerInvariant() : "downloads";
        string architecture = baseModel;
        string tagsClean = (tags ?? "").Trim();
        string apiKey = GetApiKey(session);
        string cacheKey = $"hartsy:{ProviderCacheOwner.For(session, apiKey)}:{query}:{page}:{limit}:{architecture}:{sortClean}:{tagsClean}";
        if (SearchCache.TryGet(cacheKey, out JObject cached))
        {
            return cached;
        }
        UrlBuilder builder = new($"{BaseUrl}/models");
        builder.Add("page", page);
        builder.Add("pageSize", limit);
        builder.Add("sort", sortClean);
        builder.Add("sortOrder", "desc");
        if (!string.IsNullOrWhiteSpace(query))
        {
            builder.Add("search", query);
        }
        if (!string.IsNullOrWhiteSpace(architecture) && architecture != "All")
        {
            builder.Add("architecture", architecture);
        }
        if (!string.IsNullOrWhiteSpace(tagsClean))
        {
            builder.Add("tags", tagsClean);
        }
        string url = builder.ToString();
        await RateLimiter.WaitAsync();
        try
        {
            (JObject data, JObject failure) = await GetCatalogAsync(url, apiKey, "search");
            if (failure is not null)
            {
                return failure;
            }
            if (data["items"] is not JArray items)
            {
                return CatalogUnavailable("search", "Missing model list");
            }
            bool hasMore = data.Value<bool?>("has_next") ?? false;
            int currentPage = data.Value<int?>("page") ?? page;
            int totalPages = data.Value<int?>("total_pages") ?? (hasMore ? currentPage + 1 : currentPage);
            int totalItems = data.Value<int?>("total_count") ?? 0;
            JArray results = [];
            foreach (JObject item in items.OfType<JObject>())
            {
                string modelId = item.Value<string>("id") ?? "";
                string name = item.Value<string>("title") ?? "";
                string description = item.Value<string>("description") ?? "";
                string itemBaseModel = item.Value<string>("architecture") ?? "";
                string creator = item.Value<string>("author") ?? "";
                string image = item.Value<string>("thumbnail_url") ?? "";
                string modelUrl = item.Value<string>("model_url") ?? "";
                long? fileSize = item.Value<long?>("file_size");
                string uploadSource = item.Value<string>("uploaded_from") ?? "";
                string fileName = item.Value<string>("file_name") ?? "";
                long downloads = item.Value<long?>("downloads_count") ?? 0;
                bool isNsfw = item.Value<bool?>("is_nsfw") ?? false;
                JArray itemTags = item["tags"] as JArray ?? [];
                string openUrl = $"https://hartsy.ai/Home?type=models&id={modelId}";
                string versionLabel = item.Value<string>("version_label") ?? "";
                JObject resultItem = new()
                {
                    ["modelId"] = modelId,
                    // A row is already one version in one precision, so it is its own version id.
                    ["modelVersionId"] = modelId,
                    ["name"] = name,
                    ["type"] = item.Value<string>("model_kind_label") ?? "",
                    ["description"] = description,
                    ["creator"] = creator,
                    ["downloads"] = downloads,
                    ["versionName"] = versionLabel,
                    ["baseModel"] = itemBaseModel,
                    ["image"] = image,
                    ["downloadUrl"] = modelUrl,
                    ["downloadId"] = modelId,
                    ["fileName"] = fileName,
                    ["fileSize"] = fileSize is null ? null : (JToken)fileSize,
                    ["openUrl"] = openUrl,
                    ["uploadSource"] = uploadSource,
                    ["isNsfw"] = isNsfw,
                    ["generate"] = MapAccess(item["generate"]),
                    ["download"] = MapAccess(item["download"]),
                    ["precision"] = item.Value<string>("precision") ?? "",
                    ["precisionLabel"] = item.Value<string>("precision_label") ?? "",
                    ["specialFormat"] = item.Value<string>("special_format") ?? "",
                    ["modelKind"] = item.Value<string>("model_kind") ?? "",
                    ["versionLabel"] = versionLabel,
                    ["isPrimaryVariant"] = item.Value<bool?>("is_primary_variant") ?? true,
                    ["familyId"] = item.Value<string>("family_id") ?? modelId,
                    ["isApiModel"] = item.Value<bool?>("is_api_model") ?? false,
                    ["tags"] = itemTags
                };
                if (item["torrent"] is JObject torrentObj)
                {
                    resultItem["torrent"] = new JObject()
                    {
                        ["magnetLink"] = torrentObj.Value<string>("magnet_link") ?? "",
                        ["torrentUrl"] = torrentObj.Value<string>("torrent_url") ?? "",
                        ["infoHash"] = torrentObj.Value<string>("info_hash") ?? ""
                    };
                }
                results.Add(resultItem);
            }
            JObject result = new()
            {
                ["success"] = true,
                ["mode"] = "page",
                ["page"] = currentPage,
                ["totalPages"] = totalPages,
                ["totalItems"] = totalItems,
                ["hasMore"] = hasMore,
                ["nextCursor"] = null,
                ["items"] = results
            };
            SearchCache.Set(cacheKey, result);
            return result;
        }
        catch (Exception ex)
        {
            Logs.Warning($"[ModelBrowser] Hartsy search failed: {ex.ReadableString()}");
            return new JObject() { ["success"] = false, ["error"] = "Failed to contact Hartsy." };
        }
        finally
        {
            RateLimiter.Release();
        }
    }

    /// <summary>Fetches available filter options (architectures, tags, upload sources) from the Hartsy API.</summary>
    public async Task<JObject> GetFilterOptionsAsync(Session session)
    {
        string apiKey = GetApiKey(session);
        string cacheKey = $"hartsy:filters:{ProviderCacheOwner.For(session, apiKey)}";
        if (FilterCache.TryGet(cacheKey, out JObject cached))
        {
            return cached;
        }
        string url = $"{BaseUrl}/models/filter-options";
        await RateLimiter.WaitAsync();
        try
        {
            (JObject data, JObject failure) = await GetCatalogAsync(url, apiKey, "filter options");
            if (failure is not null)
            {
                return failure;
            }
            if (data["architectures"] is not JArray archArray)
            {
                return CatalogUnavailable("filter options", "Missing architecture list");
            }
            JArray architectures = [];
            foreach (JObject arch in archArray.OfType<JObject>())
            {
                string archId = arch.Value<string>("id") ?? "";
                if (!string.IsNullOrEmpty(archId))
                {
                    architectures.Add(new JObject()
                    {
                        ["id"] = archId,
                        ["displayName"] = arch.Value<string>("display_name") ?? archId,
                        ["modelCount"] = arch.Value<int?>("model_count") ?? 0
                    });
                }
            }
            JObject result = new()
            {
                ["success"] = true,
                ["architectures"] = architectures,
                ["tags"] = data["tags"] as JArray ?? [],
                ["uploadSources"] = data["upload_sources"] as JArray ?? [],
                ["generateTiers"] = data["generate_tiers"] as JArray ?? []
            };
            FilterCache.Set(cacheKey, result);
            return result;
        }
        catch (Exception ex)
        {
            Logs.Warning($"[ModelBrowser] Hartsy filter options failed: {ex.ReadableString()}");
            return new JObject() { ["success"] = false, ["error"] = "Failed to contact Hartsy." };
        }
        finally
        {
            RateLimiter.Release();
        }
    }

    /// <summary>Fetches full details for a single Hartsy model. Unlike <see cref="GetModelDownloadAsync"/> it records no
    /// download event, so it is safe to cache and to call for a preview.</summary>
    public async Task<JObject> GetModelDetailsAsync(Session session, string modelId)
    {
        if (string.IsNullOrWhiteSpace(modelId))
        {
            return new JObject() { ["success"] = false, ["error"] = "Model ID is required." };
        }
        string apiKey = GetApiKey(session);
        // The answer depends on the caller's account: a file it cannot download comes back without a link.
        string cacheKey = $"hartsy:details:{ProviderCacheOwner.For(session, apiKey)}:{modelId}";
        if (DetailsCache.TryGet(cacheKey, out JObject cached))
        {
            return cached;
        }
        string url = $"{BaseUrl}/models/{Uri.EscapeDataString(modelId)}";
        await RateLimiter.WaitAsync();
        try
        {
            (HttpStatusCode status, string resp) = await GetWithKeyFallbackAsync(url, apiKey);
            if ((int)status is < 200 or >= 300)
            {
                string trimmed = resp.Length > 500 ? resp[..500] : resp;
                Logs.Warning($"[ModelBrowser] Hartsy model details failed: {(int)status} - {trimmed}");
                return new JObject() { ["success"] = false, ["error"] = $"Hartsy error {(int)status}: {trimmed}" };
            }
            JObject responseJson = resp.ParseToJson();
            if (responseJson.Value<bool?>("success") != true)
            {
                string errorMsg = responseJson["error"]?.Value<string>("message") ?? "Unknown error";
                return new JObject() { ["success"] = false, ["error"] = $"Hartsy API error: {errorMsg}" };
            }
            JObject data = responseJson["data"] as JObject ?? [];
            JObject result = new()
            {
                ["success"] = true,
                ["modelId"] = data.Value<string>("id") ?? modelId,
                ["title"] = data.Value<string>("title") ?? "",
                ["description"] = data.Value<string>("description") ?? "",
                ["architecture"] = data.Value<string>("architecture") ?? "",
                ["author"] = data.Value<string>("author") ?? "",
                ["image"] = data.Value<string>("thumbnail_url") ?? "",
                ["fileName"] = data.Value<string>("file_name") ?? "",
                ["fileSize"] = data.Value<long?>("file_size"),
                ["downloadUrl"] = data.Value<string>("model_url") ?? "",
                ["isNsfw"] = data.Value<bool?>("is_nsfw") ?? false,
                ["generate"] = MapAccess(data["generate"]),
                ["download"] = MapAccess(data["download"]),
                ["downloads"] = data.Value<long?>("downloads_count") ?? 0,
                ["precision"] = data.Value<string>("precision") ?? "",
                ["precisionLabel"] = data.Value<string>("precision_label") ?? "",
                ["specialFormat"] = data.Value<string>("special_format") ?? "",
                ["modelKind"] = data.Value<string>("model_kind") ?? "",
                ["versionLabel"] = data.Value<string>("version_label") ?? "",
                ["isPrimaryVariant"] = data.Value<bool?>("is_primary_variant") ?? true,
                ["familyId"] = data.Value<string>("family_id") ?? modelId,
                ["isApiModel"] = data.Value<bool?>("is_api_model") ?? false,
                ["tags"] = data["tags"] as JArray ?? []
            };
            DetailsCache.Set(cacheKey, result);
            return result;
        }
        catch (Exception ex)
        {
            Logs.Warning($"[ModelBrowser] Hartsy model details failed: {ex.ReadableString()}");
            return new JObject() { ["success"] = false, ["error"] = "Failed to contact Hartsy." };
        }
        finally
        {
            RateLimiter.Release();
        }
    }

    /// <summary>Fetches a model's download info: URL, hash, torrent, metadata sidecar and SwarmUI folder type. Hartsy records
    /// each call as a download.</summary>
    public async Task<JObject> GetModelDownloadAsync(Session session, string modelId)
    {
        if (string.IsNullOrWhiteSpace(modelId))
        {
            return new JObject() { ["success"] = false, ["error"] = "Model ID is required." };
        }
        // Details come first and outside the rate limiter, since they take a slot of their own. They supply the model kind
        // that picks the SwarmUI folder.
        JObject details = await GetModelDetailsAsync(session, modelId);
        if (details.Value<bool?>("success") != true)
        {
            return details;
        }
        string apiKey = GetApiKey(session);
        string url = $"{BaseUrl}/models/{Uri.EscapeDataString(modelId)}/download";
        string sidecarUrl = $"{SiteOrigin}/download/{Uri.EscapeDataString(modelId)}/metadata";
        await RateLimiter.WaitAsync();
        try
        {
            (HttpStatusCode status, string resp) = await GetWithKeyFallbackAsync(url, apiKey);
            if ((int)status is < 200 or >= 300)
            {
                string trimmed = resp.Length > 500 ? resp[..500] : resp;
                Logs.Warning($"[ModelBrowser] Hartsy download info failed: {(int)status} - {trimmed}");
                return new JObject() { ["success"] = false, ["error"] = $"Hartsy error {(int)status}: {trimmed}" };
            }
            JObject responseJson = resp.ParseToJson();
            if (responseJson.Value<bool?>("success") != true)
            {
                string errorMsg = responseJson["error"]?.Value<string>("message") ?? "Unknown error";
                return new JObject() { ["success"] = false, ["error"] = $"Hartsy API error: {errorMsg}" };
            }
            JObject data = responseJson["data"] as JObject ?? [];
            JObject result = new()
            {
                ["success"] = true,
                ["modelId"] = data.Value<string>("model_id") ?? modelId,
                ["title"] = data.Value<string>("title") ?? "",
                ["fileName"] = data.Value<string>("file_name") ?? "",
                ["fileSize"] = data.Value<long?>("file_size"),
                ["downloadUrl"] = data.Value<string>("download_url") ?? "",
                ["hashSha256"] = data.Value<string>("hash_sha256") ?? "",
                ["downloadsCount"] = data.Value<long?>("downloads_count") ?? 0
            };
            if (data["torrent"] is JObject torrentObj)
            {
                result["torrent"] = new JObject()
                {
                    ["magnetLink"] = torrentObj.Value<string>("magnet_link") ?? "",
                    ["torrentUrl"] = torrentObj.Value<string>("torrent_url") ?? "",
                    ["infoHash"] = torrentObj.Value<string>("info_hash") ?? ""
                };
            }
            // The sidecar is the model's own metadata as Hartsy stores it, with its thumbnail embedded. Writing it beside the
            // weights is what lets SwarmUI show the model with its real details, so a download without it is refused here.
            (HttpStatusCode sidecarStatus, string sidecar) = await GetWithKeyFallbackAsync(sidecarUrl, apiKey);
            if ((int)sidecarStatus is < 200 or >= 300)
            {
                Logs.Warning($"[ModelBrowser] Hartsy metadata sidecar failed: {(int)sidecarStatus}");
                return new JObject() { ["success"] = false, ["error"] = $"Hartsy has no metadata for this model (error {(int)sidecarStatus})." };
            }
            result["metadata"] = sidecar;
            result["swarmType"] = SwarmTypeFor(details.Value<string>("modelKind"));
            return result;
        }
        catch (Exception ex)
        {
            Logs.Warning($"[ModelBrowser] Hartsy download info failed: {ex.ReadableString()}");
            return new JObject() { ["success"] = false, ["error"] = "Failed to contact Hartsy." };
        }
        finally
        {
            RateLimiter.Release();
        }
    }

    /// <summary>Maps one model entry from a versions response into the camelCase shape the UI consumes.</summary>
    private static JObject MapVersionEntry(JObject entry)
    {
        long? entrySize = entry.Value<long?>("file_size");
        return new JObject()
        {
            ["id"] = entry.Value<string>("id") ?? "",
            ["title"] = entry.Value<string>("title") ?? "",
            ["fileName"] = entry.Value<string>("file_name") ?? "",
            ["fileSize"] = entrySize is null ? null : (JToken)entrySize,
            ["downloadUrl"] = entry.Value<string>("model_url") ?? "",
            ["architecture"] = entry.Value<string>("architecture") ?? "",
            ["thumbnailUrl"] = entry.Value<string>("thumbnail_url") ?? "",
            ["description"] = entry.Value<string>("description") ?? "",
            ["precision"] = entry.Value<string>("precision") ?? "",
            ["precisionLabel"] = entry.Value<string>("precision_label") ?? "",
            ["specialFormat"] = entry.Value<string>("special_format") ?? "",
            ["modelKind"] = entry.Value<string>("model_kind") ?? "",
            ["versionLabel"] = entry.Value<string>("version_label") ?? "",
            ["isPrimaryVariant"] = entry.Value<bool?>("is_primary_variant") ?? false,
            ["generate"] = MapAccess(entry["generate"]),
            ["download"] = MapAccess(entry["download"]),
            ["isApiModel"] = entry.Value<bool?>("is_api_model") ?? false
        };
    }

    /// <summary>Fetches a model family's versions. One group per version, each holding the site's own file
    /// (<c>primary</c>) plus <c>variants</c>, the same weights in other precisions.</summary>
    public async Task<JObject> GetModelVersionsAsync(Session session, string modelId)
    {
        if (string.IsNullOrWhiteSpace(modelId))
        {
            return new JObject() { ["success"] = false, ["error"] = "Model ID is required." };
        }
        string apiKey = GetApiKey(session);
        string url = $"{BaseUrl}/models/{Uri.EscapeDataString(modelId)}/versions";
        await RateLimiter.WaitAsync();
        try
        {
            (HttpStatusCode status, string resp) = await GetWithKeyFallbackAsync(url, apiKey);
            if ((int)status is < 200 or >= 300)
            {
                string trimmed = resp.Length > 500 ? resp[..500] : resp;
                Logs.Warning($"[ModelBrowser] Hartsy versions failed: {(int)status} - {trimmed}");
                return new JObject() { ["success"] = false, ["error"] = $"Hartsy error {(int)status}: {trimmed}" };
            }
            JObject responseJson = resp.ParseToJson();
            if (responseJson.Value<bool?>("success") != true)
            {
                string errorMsg = responseJson["error"]?.Value<string>("message") ?? "Unknown error";
                return new JObject() { ["success"] = false, ["error"] = $"Hartsy API error: {errorMsg}" };
            }
            JObject data = responseJson["data"] as JObject ?? [];
            JArray groups = data["groups"] as JArray ?? [];
            JArray results = [];
            foreach (JObject group in groups.OfType<JObject>())
            {
                JArray variants = [];
                foreach (JObject variant in (group["variants"] as JArray ?? []).OfType<JObject>())
                {
                    variants.Add(MapVersionEntry(variant));
                }
                results.Add(new JObject()
                {
                    ["key"] = group.Value<string>("key") ?? "",
                    ["label"] = group.Value<string>("label") ?? "",
                    ["precisions"] = group["precisions"] as JArray ?? [],
                    ["primary"] = group["primary"] is JObject primary ? MapVersionEntry(primary) : null,
                    ["variants"] = variants
                });
            }
            return new JObject()
            {
                ["success"] = true,
                ["familyId"] = data.Value<string>("family_id") ?? modelId,
                ["title"] = data.Value<string>("title") ?? "",
                ["groups"] = results
            };
        }
        catch (Exception ex)
        {
            Logs.Warning($"[ModelBrowser] Hartsy versions failed: {ex.ReadableString()}");
            return new JObject() { ["success"] = false, ["error"] = "Failed to contact Hartsy." };
        }
        finally
        {
            RateLimiter.Release();
        }
    }
}
