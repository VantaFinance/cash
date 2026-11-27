async function fetchFile(url) {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
    }
    return response;
}

export async function loadSpec(specUrl) {
    const spec = await (await fetchFile(specUrl)).json();
    const reference = spec.info.description?.$ref;
    if (typeof reference === 'string') {
        const url = new URL(reference, specUrl);
        try {
            spec.info.description = await (await fetchFile(url)).text();
        } catch {
            spec.info.description = `Сценарий интеграции недоступен. [Открыть файл напрямую](${url.pathname}).`;
        }
    }
    return spec;
}
