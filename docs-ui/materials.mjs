async function fetchFile(url) {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
    }
    return response;
}

export class DocumentationLoadError extends Error {
    constructor(stage, url, cause) {
        super('Не удалось загрузить материалы документации.', { cause });
        this.stage = stage;
        this.url = url.href;
    }
}

export async function loadSpec(specUrl) {
    return (await loadMaterials(specUrl, { allowMissingScenario: true })).spec;
}

export async function loadMaterials(specUrl, { allowMissingScenario = false } = {}) {
    let spec;
    try {
        spec = await (await fetchFile(specUrl)).json();
        if (typeof spec?.info?.title !== 'string' || !spec.paths || typeof spec.paths !== 'object' || Array.isArray(spec.paths)) {
            throw new Error('Неполная спецификация OpenAPI.');
        }
    } catch (cause) {
        throw new DocumentationLoadError('openapi', specUrl, cause);
    }
    const reference = spec.info.description?.$ref;
    let scenarioUrl = specUrl;
    if (typeof reference === 'string') {
        scenarioUrl = new URL(reference, specUrl);
        try {
            spec.info.description = await (await fetchFile(scenarioUrl)).text();
        } catch (cause) {
            if (!allowMissingScenario) throw new DocumentationLoadError('markdown', scenarioUrl, cause);
            spec.info.description = `Сценарий интеграции недоступен. [Открыть файл напрямую](${scenarioUrl.pathname}).`;
        }
    }
    return { spec, specUrl, scenarioUrl };
}
