using System.Collections.ObjectModel;

namespace Hartsy.Extensions.Providers;

/// <summary>Central registry of all available model download providers.</summary>
public static class ModelBrowserProviderRegistry
{
    /// <summary>Providers exposed by ModelBrowserListProviders, in display order.</summary>
    public static readonly ReadOnlyCollection<IModelBrowserProvider> Providers = new List<IModelBrowserProvider>()
    {
        HartsyProvider.Instance, CivitAIProvider.Instance, HuggingFaceProvider.Instance
    }.AsReadOnly();
}
