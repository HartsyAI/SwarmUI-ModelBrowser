using Hartsy.ModelSpec;
using Newtonsoft.Json.Linq;
using SwarmUI.Accounts;
using SwarmUI.Core;
using SwarmUI.Utils;
using SwarmUI.WebAPI;
using System.Collections.Specialized;
using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Web;

namespace Hartsy.Extensions.Providers;

/// <summary>Provider implementation for searching models and fetching files/images from the Hugging Face API.</summary>
public class HuggingFaceProvider : IModelBrowserProvider
{
    /// <summary>Keep the downloader's flat keys aligned with header writers. The browser supplies the rendered text and the delayed preview.</summary>
    internal static JObject DownloaderFields() => new()
    {
        ["title"] = MetadataKeys.Title,
        ["description"] = MetadataKeys.Description,
        ["thumbnail"] = MetadataKeys.Thumbnail
    };

    public static readonly HuggingFaceProvider Instance = new();
    public string ProviderId => "huggingface";
    public string DisplayName => "Hugging Face";
    public bool SupportsFilters => true;
    public bool SupportsNsfw => false;
    public static readonly ProviderCache SearchCache = new(TimeSpan.FromSeconds(60));
    public static readonly ProviderCache ImageCache = new(TimeSpan.FromMinutes(5));
    public static readonly SemaphoreSlim RateLimiter = new(5, 5);
    public static readonly HashSet<string> AllowedPipelineTags = new(StringComparer.OrdinalIgnoreCase)
    {
        "text-to-image", "image-to-image", "text-to-video", "image-to-video",
        "text-to-audio", "text-to-speech", "automatic-speech-recognition",
        "image-to-text", "image-segmentation", "depth-estimation",
        "text-generation", "feature-extraction", "any-to-any"
    };
    public static readonly HashSet<string> AllowedLibraries = new(StringComparer.OrdinalIgnoreCase)
    {
        "diffusers", "transformers", "gguf", "peft", "sentence-transformers",
        "safetensors", "onnx", "mlx", "timm"
    };
    // "trending" deliberately excluded - HuggingFace's live API rejects it with a 400.
    public static readonly HashSet<string> AllowedSorts = new(StringComparer.OrdinalIgnoreCase)
    {
        "downloads", "likes", "lastModified", "createdAt"
    };
    public static readonly HashSet<string> AllowedImageHosts = new(StringComparer.OrdinalIgnoreCase)
    {
        "huggingface.co",
        "www.huggingface.co",
        "hf.co",
        "cdn-lfs.hf.co",
        "cdn-lfs-us-1.hf.co",
        "cdn-lfs-eu-1.hf.co",
        "cas-bridge.xethub.hf.co",
        "cdn-lfs.huggingface.co",
        "cdn-lfs-us-1.huggingface.co"
    };

    /// <summary>Retrieves the Hugging Face API key from the user's stored credentials.</summary>
    public static string GetApiKey(Session session)
    {
        return session.User.GetGenericData("huggingface_api", "key");
    }

    /// <summary>Sends an authenticated HTTP request to Hugging Face with optional Bearer token.</summary>
    public static async Task<HttpResponseMessage> SendAuthenticatedAsync(HttpMethod method, string url, string apiKey)
    {
        using HttpRequestMessage request = new(method, url);
        if (!string.IsNullOrEmpty(apiKey))
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", ModelsAPI.TokenTextLimiter.TrimToMatches(apiKey));
        }
        return await ProviderHttpClient.Client.SendAsync(request);
    }

    /// <summary>Returns true if the URL points to a whitelisted Hugging Face image host.</summary>
    public static bool IsAllowedImageUrl(string url)
    {
        if (string.IsNullOrWhiteSpace(url))
        {
            return false;
        }
        try
        {
            Uri uri = new(url);
            return uri.Scheme != "https" ? false : AllowedImageHosts.Contains(uri.Host);
        }
        catch (Exception ex)
        {
            Logs.Verbose($"[ModelBrowser] HuggingFace IsAllowedImageUrl failed for '{url}': {ex.ReadableString()}");
            return false;
        }
    }

    /// <summary>URL-encodes each segment of a model ID (e.g. "user/repo") for use in API URLs.</summary>
    public static string EncodeModelIdForApi(string modelId)
    {
        modelId = (modelId ?? "").Trim();
        if (string.IsNullOrWhiteSpace(modelId))
        {
            return "";
        }
        string[] parts = modelId.Split('/', StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length == 0)
        {
            return "";
        }
        for (int i = 0; i < parts.Length; i++)
        {
            parts[i] = HttpUtility.UrlEncode(parts[i]).Replace("+", "%20");
        }
        return string.Join("/", parts);
    }

    /// <summary>Builds a direct resolve/download URL for a file in a Hugging Face repository.</summary>
    public static string BuildResolveUrl(string modelId, string filename)
    {
        if (string.IsNullOrWhiteSpace(modelId) || string.IsNullOrWhiteSpace(filename))
        {
            return "";
        }
        return $"https://huggingface.co/{modelId}/resolve/main/{HttpUtility.UrlEncode(filename).Replace("+", "%20")}";
    }

    /// <summary>Downloads an image from the given URL and returns it as a base64 data URL, or empty on failure.</summary>
    public static async Task<string> TryFetchImageDataUrl(string url, string apiKey = null)
    {
        try
        {
            using HttpResponseMessage response = await SendAuthenticatedAsync(HttpMethod.Get, url, apiKey);
            if (!response.IsSuccessStatusCode)
            {
                return "";
            }
            byte[] data = await response.Content.ReadAsByteArrayAsync();
            if (data is null || data.Length == 0 || data.Length > 1024 * 1024)
            {
                return "";
            }
            string ct = response.Content.Headers.ContentType?.MediaType;
            if (string.IsNullOrWhiteSpace(ct))
            {
                ct = url.EndsWith(".jpg", StringComparison.OrdinalIgnoreCase) || url.EndsWith(".jpeg", StringComparison.OrdinalIgnoreCase) ? "image/jpeg" : url.EndsWith(".webp", StringComparison.OrdinalIgnoreCase) ? "image/webp"
                    : url.EndsWith(".gif", StringComparison.OrdinalIgnoreCase) ? "image/gif" : "image/png";
            }
            return $"data:{ct};base64,{Convert.ToBase64String(data)}";
        }
        catch (Exception ex)
        {
            Logs.Verbose($"[ModelBrowser] HuggingFace image fetch failed for '{url}': {ex.ReadableString()}");
            return "";
        }
    }

    /// <summary>Tries each candidate path in order and returns the first successfully fetched image as a data URL.</summary>
    public static async Task<string> TryFetchFirstPreviewImage(string modelId, IEnumerable<string> relativePaths, string apiKey = null)
    {
        foreach (string rel in relativePaths)
        {
            if (string.IsNullOrWhiteSpace(rel))
            {
                continue;
            }
            string url = rel.StartsWith("http", StringComparison.OrdinalIgnoreCase) ? rel : BuildResolveUrl(modelId, rel);
            if (!IsAllowedImageUrl(url))
            {
                continue;
            }
            string dataUrl = await TryFetchImageDataUrl(url, apiKey);
            if (!string.IsNullOrWhiteSpace(dataUrl))
            {
                return dataUrl;
            }
        }
        return "";
    }

    /// <summary>Normalizes a raw image URL from a README into an absolute HTTPS URL for fetching.</summary>
    public static string NormalizeReadmeImageUrl(string modelId, string rawUrl)
    {
        rawUrl = (rawUrl ?? "").Trim();
        if (string.IsNullOrWhiteSpace(rawUrl))
        {
            return "";
        }
        if (rawUrl.StartsWith("data:", StringComparison.OrdinalIgnoreCase))
        {
            return "";
        }
        if (rawUrl.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
        {
            return rawUrl;
        }
        if (rawUrl.StartsWith("http://", StringComparison.OrdinalIgnoreCase))
        {
            return "";
        }
        if (rawUrl.StartsWith("//"))
        {
            string full = "https:" + rawUrl;
            return IsAllowedImageUrl(full) ? full : "";
        }
        string rel = rawUrl;
        int hash = rel.IndexOf('#');
        if (hash >= 0)
        {
            rel = rel[..hash];
        }
        int q = rel.IndexOf('?');
        if (q >= 0)
        {
            rel = rel[..q];
        }
        rel = rel.Trim();
        if (string.IsNullOrWhiteSpace(rel))
        {
            return "";
        }
        if (rel.StartsWith("/"))
        {
            return "https://huggingface.co" + rel;
        }
        if (rel.StartsWith("./"))
        {
            rel = rel[2..];
        }
        return BuildResolveUrl(modelId, rel);
    }

    /// <summary>Extracts image URLs from markdown ![alt](url) syntax.</summary>
    public static void ExtractMarkdownImageUrls(string md, List<string> results)
    {
        int pos = 0;
        while (pos < md.Length)
        {
            int bang = md.IndexOf("![", pos);
            if (bang < 0)
            {
                break;
            }
            int closeBracket = md.IndexOf(']', bang + 2);
            if (closeBracket < 0)
            {
                break;
            }
            if (closeBracket + 1 >= md.Length || md[closeBracket + 1] != '(')
            {
                pos = closeBracket + 1;
                continue;
            }
            int urlStart = closeBracket + 2;
            int paren = md.IndexOf(')', urlStart);
            if (paren < 0)
            {
                break;
            }
            string inner = md[urlStart..paren].Trim();
            int space = inner.IndexOf(' ');
            string urlPart = space >= 0 ? inner[..space] : inner;
            if (!string.IsNullOrWhiteSpace(urlPart))
            {
                results.Add(urlPart);
            }
            pos = paren + 1;
        }
    }

    /// <summary>Extracts image URLs from HTML img src attributes.</summary>
    public static void ExtractHtmlImgSrcUrls(string md, List<string> results)
    {
        int pos = 0;
        while (pos < md.Length)
        {
            int imgTag = md.IndexOf("<img", pos, StringComparison.OrdinalIgnoreCase);
            if (imgTag < 0)
            {
                break;
            }
            int tagEnd = md.IndexOf('>', imgTag + 4);
            if (tagEnd < 0)
            {
                break;
            }
            string tag = md[imgTag..tagEnd];
            int srcIdx = tag.IndexOf("src=", StringComparison.OrdinalIgnoreCase);
            if (srcIdx >= 0)
            {
                int valStart = srcIdx + 4;
                if (valStart < tag.Length && (tag[valStart] == '"' || tag[valStart] == '\''))
                {
                    char quote = tag[valStart];
                    int valEnd = tag.IndexOf(quote, valStart + 1);
                    if (valEnd > valStart + 1)
                    {
                        string srcVal = tag[(valStart + 1)..valEnd].Trim();
                        if (!string.IsNullOrWhiteSpace(srcVal))
                        {
                            results.Add(srcVal);
                        }
                    }
                }
            }
            pos = tagEnd + 1;
        }
    }

    /// <summary>Fetches the repository README and returns the first non-badge image found as a data URL.</summary>
    public static async Task<string> TryFetchReadmeFirstImage(string modelId, string apiKey = null)
    {
        string[] readmeNames = ["README.md", "readme.md", "README.MD", "Readme.md"];
        foreach (string readmeName in readmeNames)
        {
            string readmeUrl = $"https://huggingface.co/{modelId}/raw/main/{readmeName}";
            string md;
            try
            {
                using HttpResponseMessage response = await SendAuthenticatedAsync(HttpMethod.Get, readmeUrl, apiKey);
                if (!response.IsSuccessStatusCode)
                {
                    continue;
                }
                md = await response.Content.ReadAsStringAsync();
            }
            catch (Exception ex)
            {
                Logs.Verbose($"[ModelBrowser] HuggingFace README fetch failed for '{readmeUrl}': {ex.ReadableString()}");
                continue;
            }
            if (string.IsNullOrWhiteSpace(md))
            {
                continue;
            }
            List<string> candidates = [];
            ExtractMarkdownImageUrls(md, candidates);
            ExtractHtmlImgSrcUrls(md, candidates);
            foreach (string raw in candidates)
            {
                string url = NormalizeReadmeImageUrl(modelId, raw);
                if (string.IsNullOrWhiteSpace(url))
                {
                    continue;
                }
                string lower = url.ToLowerInvariant();
                if (lower.Contains("shields.io") || lower.Contains("badge") || lower.EndsWith(".svg"))
                {
                    continue;
                }
                if (!IsAllowedImageUrl(url))
                {
                    continue;
                }
                string dataUrl = await TryFetchImageDataUrl(url, apiKey);
                if (!string.IsNullOrWhiteSpace(dataUrl))
                {
                    return dataUrl;
                }
            }
        }
        return "";
    }

    /// <summary>Fetches a preview image for a Hugging Face model. Called lazily per card, not during search.</summary>
    public async Task<JObject> GetPreviewImageAsync(Session session, string modelId)
    {
        modelId = (modelId ?? "").Trim();
        if (string.IsNullOrWhiteSpace(modelId))
        {
            return new JObject() { ["success"] = false, ["error"] = "Missing modelId." };
        }
        string apiKey = GetApiKey(session);
        // A token can reach a gated or private repo, so its preview must not be served to other users.
        string cacheKey = $"hf-img:{ProviderCacheOwner.For(session, apiKey)}:{modelId}";
        if (ImageCache.TryGet(cacheKey, out JObject cached))
        {
            return cached;
        }
        try
        {
            string image = "";
            string previewFile = null;
            await RateLimiter.WaitAsync();
            try
            {
                string url = $"https://huggingface.co/api/models/{EncodeModelIdForApi(modelId)}?full=true";
                using HttpResponseMessage response = await SendAuthenticatedAsync(HttpMethod.Get, url, apiKey);
                if (response.IsSuccessStatusCode)
                {
                    string resp = await response.Content.ReadAsStringAsync();
                    JObject data = resp.ParseToJson();
                    if (data["siblings"] is JArray siblings)
                    {
                        previewFile = siblings.OfType<JObject>().Select(s => s.Value<string>("rfilename") ?? "").Where(f => !string.IsNullOrWhiteSpace(f)).FirstOrDefault(ImageFileHelper.IsPreviewFilename);
                    }
                }
            }
            finally
            {
                RateLimiter.Release();
            }
            if (!string.IsNullOrWhiteSpace(previewFile))
            {
                image = await TryFetchFirstPreviewImage(modelId, [previewFile], apiKey);
                if (!string.IsNullOrWhiteSpace(image))
                {
                    return CacheAndReturn(cacheKey, image);
                }
            }
            image = await TryFetchFirstPreviewImage(modelId, ImageFileHelper.CommonPreviewFiles, apiKey);
            if (!string.IsNullOrWhiteSpace(image))
            {
                return CacheAndReturn(cacheKey, image);
            }
            image = await TryFetchReadmeFirstImage(modelId, apiKey);
            return CacheAndReturn(cacheKey, image);
        }
        catch (Exception ex)
        {
            Logs.Verbose($"[ModelBrowser] HuggingFace preview image failed for '{modelId}': {ex.ReadableString()}");
            return CacheAndReturn(cacheKey, "");
        }
    }

    /// <summary>Wraps an image data URL in a success result and caches it.</summary>
    public static JObject CacheAndReturn(string cacheKey, string image)
    {
        JObject result = new() { ["success"] = true, ["image"] = image ?? "" };
        ImageCache.Set(cacheKey, result);
        return result;
    }

    /// <inheritdoc/>
    public Task<JObject> SearchAsync(Session session, string query = "", int page = 1, int limit = 24, string cursor = "", string type = "", string baseModel = "", string sort = "", bool includeNsfw = false)
    {
        return SearchAsync(session, query, limit, cursor, pipelineTag: type, library: baseModel, sort: sort, author: "");
    }

    /// <summary>Searches Hugging Face models with pipeline tag, library, sort, and author filters.</summary>
    public async Task<JObject> SearchAsync(Session session, string query, int limit, string cursor, string pipelineTag, string library, string sort, string author)
    {
        limit = Math.Clamp(limit, 1, 100);
        string pipelineClean = (pipelineTag ?? "").Trim();
        if (pipelineClean.Equals("All", StringComparison.OrdinalIgnoreCase) || !AllowedPipelineTags.Contains(pipelineClean))
        {
            pipelineClean = "";
        }
        string libraryClean = (library ?? "").Trim();
        if (libraryClean.Equals("All", StringComparison.OrdinalIgnoreCase) || !AllowedLibraries.Contains(libraryClean))
        {
            libraryClean = "";
        }
        string sortClean = (sort ?? "").Trim();
        if (!AllowedSorts.Contains(sortClean))
        {
            sortClean = "";
        }
        string authorClean = (author ?? "").Trim();
        string apiKey = GetApiKey(session);
        bool hasApiKey = !string.IsNullOrEmpty(apiKey);
        string cacheKey = $"hf:{session.User.UserID}:{query}:{limit}:{cursor}:{pipelineClean}:{libraryClean}:{sortClean}:{authorClean}:{hasApiKey}";
        if (SearchCache.TryGet(cacheKey, out JObject cached))
        {
            return cached;
        }
        UrlBuilder builder = new("https://huggingface.co/api/models");
        builder.Add("limit", limit);
        builder.Add("full", "true");
        if (!string.IsNullOrWhiteSpace(query))
        {
            builder.Add("search", query);
        }
        if (!string.IsNullOrWhiteSpace(cursor))
        {
            builder.Add("cursor", cursor);
        }
        if (!string.IsNullOrWhiteSpace(pipelineClean))
        {
            builder.Add("filter", pipelineClean);
        }
        if (!string.IsNullOrWhiteSpace(libraryClean))
        {
            builder.Add("library", libraryClean);
        }
        if (!string.IsNullOrWhiteSpace(sortClean))
        {
            builder.Add("sort", sortClean);
            builder.Add("direction", "-1");
        }
        if (!string.IsNullOrWhiteSpace(authorClean))
        {
            builder.Add("author", authorClean);
        }
        string url = builder.ToString();
        string resp;
        string nextCursor = null;
        await RateLimiter.WaitAsync();
        try
        {
            using HttpResponseMessage response = await SendAuthenticatedAsync(HttpMethod.Get, url, apiKey);
            resp = await response.Content.ReadAsStringAsync();
            if (!response.IsSuccessStatusCode)
            {
                string trimmed = resp.Length > 500 ? resp[..500] : resp;
                Logs.Warning($"[ModelBrowser] HuggingFace search failed: {(int)response.StatusCode} {response.ReasonPhrase} - {trimmed}");
                return new JObject() { ["success"] = false, ["error"] = $"HuggingFace error {(int)response.StatusCode}: {trimmed}" };
            }
            nextCursor = ExtractNextCursorFromLink(response);
        }
        catch (Exception ex)
        {
            Logs.Warning($"[ModelBrowser] HuggingFace search failed: {ex.ReadableString()}");
            return new JObject() { ["success"] = false, ["error"] = "Failed to contact Hugging Face." };
        }
        finally
        {
            RateLimiter.Release();
        }
        JArray data;
        try
        {
            data = JArray.Parse(resp);
        }
        catch (Exception ex)
        {
            Logs.Warning($"[ModelBrowser] HuggingFace search returned invalid JSON: {ex.ReadableString()}");
            return new JObject() { ["success"] = false, ["error"] = "Hugging Face returned invalid data." };
        }
        JArray results = [];
        foreach (JObject item in data.OfType<JObject>())
        {
            string modelId = item.Value<string>("modelId") ?? item.Value<string>("id") ?? "";
            if (string.IsNullOrWhiteSpace(modelId))
            {
                continue;
            }
            JObject cardData = item["cardData"] as JObject;
            string description = item.Value<string>("description") ?? cardData?.Value<string>("description") ?? "";
            string itemAuthor = item.Value<string>("author") ?? "";
            long downloads = item.Value<long?>("downloads") ?? 0;
            string lastModified = item.Value<string>("lastModified") ?? "";
            string openUrl = $"https://huggingface.co/{modelId}";
            JArray downloadOptions = [];
            if (item["siblings"] is JArray siblings)
            {
                foreach (JObject sib in siblings.OfType<JObject>())
                {
                    string rfilename = sib.Value<string>("rfilename") ?? "";
                    if (string.IsNullOrWhiteSpace(rfilename))
                    {
                        continue;
                    }
                    string ext = Path.GetExtension(rfilename);
                    if (!ImageFileHelper.IsModelFileExtension(ext))
                    {
                        continue;
                    }
                    string fileUrl = BuildResolveUrl(modelId, rfilename);
                    downloadOptions.Add(new JObject()
                    {
                        ["fileName"] = rfilename,
                        ["downloadUrl"] = fileUrl,
                        ["fileSize"] = sib.Value<long?>("size") is long size ? size : null,
                        ["quantType"] = QuantDetector.Detect(rfilename)
                    });
                    if (downloadOptions.Count >= 25)
                    {
                        break;
                    }
                }
            }
            string downloadUrl = downloadOptions.Count > 0 ? (downloadOptions[0] as JObject)?.Value<string>("downloadUrl") ?? "" : "";
            string fileName = downloadOptions.Count > 0 ? (downloadOptions[0] as JObject)?.Value<string>("fileName") ?? "" : "";
            long? fileSize = downloadOptions.Count > 0 ? (downloadOptions[0] as JObject)?.Value<long?>("fileSize") : null;
            JObject resultItem = new()
            {
                ["modelId"] = modelId,
                ["modelVersionId"] = "",
                ["name"] = modelId,
                ["metadataFields"] = DownloaderFields(),
                ["type"] = "HuggingFace",
                ["description"] = description,
                ["creator"] = itemAuthor,
                ["downloads"] = downloads,
                ["versionName"] = lastModified,
                ["baseModel"] = "",
                ["image"] = "",
                ["downloadUrl"] = downloadUrl,
                ["downloadId"] = "",
                ["fileName"] = fileName,
                ["fileSize"] = fileSize is null ? null : (JToken)fileSize,
                ["openUrl"] = openUrl
            };
            if (downloadOptions.Count > 0)
            {
                resultItem["downloadOptions"] = downloadOptions;
            }
            results.Add(resultItem);
        }
        JObject result = new()
        {
            ["success"] = true,
            ["mode"] = "cursor",
            ["nextCursor"] = nextCursor,
            ["totalItems"] = results.Count,
            ["items"] = results
        };
        SearchCache.Set(cacheKey, result);
        return result;
    }

    /// <summary>Lists all files in a Hugging Face model repository with download URLs and file sizes.</summary>
    public async Task<JObject> ListFilesAsync(Session session, string modelId, int limit = 500)
    {
        modelId = (modelId ?? "").Trim();
        if (string.IsNullOrWhiteSpace(modelId))
        {
            return new JObject() { ["success"] = false, ["error"] = "Missing modelId." };
        }
        limit = Math.Clamp(limit, 1, 5000);
        string apiKey = GetApiKey(session);
        string url = $"https://huggingface.co/api/models/{EncodeModelIdForApi(modelId)}?full=true";
        await RateLimiter.WaitAsync();
        try
        {
            using HttpResponseMessage response = await SendAuthenticatedAsync(HttpMethod.Get, url, apiKey);
            string resp = await response.Content.ReadAsStringAsync();
            if (!response.IsSuccessStatusCode)
            {
                string trimmed = resp.Length > 500 ? resp[..500] : resp;
                Logs.Warning($"[ModelBrowser] HuggingFace files failed: {(int)response.StatusCode} {response.ReasonPhrase} - {trimmed}");
                return new JObject() { ["success"] = false, ["error"] = $"HuggingFace error {(int)response.StatusCode}: {trimmed}" };
            }
            JObject data = resp.ParseToJson();
            JArray files = [];
            bool truncated = false;
            if (data["siblings"] is JArray siblings)
            {
                foreach (JObject sib in siblings.OfType<JObject>())
                {
                    string rfilename = sib.Value<string>("rfilename") ?? "";
                    if (string.IsNullOrWhiteSpace(rfilename))
                    {
                        continue;
                    }
                    if (!ImageFileHelper.IsModelFileExtension(Path.GetExtension(rfilename)))
                    {
                        continue;
                    }
                    if (files.Count >= limit)
                    {
                        truncated = true;
                        break;
                    }
                    string dl = BuildResolveUrl(modelId, rfilename);
                    if (string.IsNullOrWhiteSpace(dl))
                    {
                        continue;
                    }
                    long? size = sib.Value<long?>("size") is long sz ? sz : null;
                    files.Add(new JObject()
                    {
                        ["fileName"] = rfilename,
                        ["downloadUrl"] = dl,
                        ["fileSize"] = size is null ? null : (JToken)size,
                        ["quantType"] = QuantDetector.Detect(rfilename)
                    });
                }
                return new JObject()
                {
                    ["success"] = true,
                    ["modelId"] = modelId,
                    ["files"] = files,
                    ["truncated"] = truncated
                };
            }
            return new JObject()
            {
                ["success"] = true,
                ["modelId"] = modelId,
                ["files"] = files,
                ["truncated"] = false
            };
        }
        catch (Exception ex)
        {
            Logs.Warning($"[ModelBrowser] HuggingFace files failed: {ex.ReadableString()}");
            return new JObject() { ["success"] = false, ["error"] = "Failed to contact Hugging Face." };
        }
        finally
        {
            RateLimiter.Release();
        }
    }

    /// <summary>Extracts the next-page cursor from the HTTP Link header in a Hugging Face API response.</summary>
    public static string ExtractNextCursorFromLink(HttpResponseMessage response)
    {
        if (!response.Headers.TryGetValues("Link", out IEnumerable<string> links))
        {
            return null;
        }
        foreach (string link in links)
        {
            foreach (string part in link.Split(','))
            {
                if (!part.Contains("rel=\"next\"", StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }
                int start = part.IndexOf('<');
                int end = part.IndexOf('>');
                if (start >= 0 && end > start)
                {
                    string nextUrl = part[(start + 1)..end];
                    try
                    {
                        Uri nextUri = new(nextUrl);
                        NameValueCollection qs = HttpUtility.ParseQueryString(nextUri.Query);
                        return qs.Get("cursor");
                    }
                    catch
                    {
                        return null;
                    }
                }
            }
        }
        return null;
    }
}
