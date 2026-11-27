const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string' && value.trim() !== '';
const schemaMaps = ['properties', 'patternProperties', '$defs', 'dependentSchemas'];
const schemaChildren = ['items', 'additionalProperties', 'contains', 'not', 'if', 'then', 'else', 'propertyNames'];
const schemaLists = ['oneOf', 'anyOf', 'allOf', 'prefixItems'];

const styles = `
/* The event topic uses the same surface as the HTTP endpoint bar. */
[data-event-id] .event-delivery {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: .5rem;
    margin-block-end: 5px;
    padding: 10px 20px;
    border: 1px solid var(--docs-control-border, GrayText);
    border-radius: .5rem;
    background: var(--docs-code, Field);
    color: var(--docs-text, CanvasText);
    font-size: .833rem;
    overflow-wrap: anywhere;
}

[data-event-id] .event-transport {
    display: inline-flex;
    align-items: center;
    gap: .25rem;
    color: var(--docs-link, LinkText);
}

[data-event-id] .event-transport svg {
    width: 1em;
    height: 1em;
    flex: none;
}

[data-event-id] .event-delivery .event-transport {
    padding: .15rem .35rem;
    border-radius: .25rem;
    background: var(--docs-surface, Canvas);
    font-weight: 700;
    text-transform: uppercase;
}
`;

function installStyles(document) {
    if (document.head.querySelector('style[data-redoc-events]')) return;
    const style = document.createElement('style');
    style.setAttribute('data-redoc-events', '');
    style.textContent = styles;
    document.head.append(style);
}

function checkSchema(spec, schema, refs = new Set()) {
    if (!isObject(schema)) return;
    if (schema.$ref !== undefined && !refs.has(schema.$ref)) {
        const reference = schema.$ref;
        if (typeof reference !== 'string' || !reference.startsWith('#/')) {
            throw new Error('Схема сообщения поддерживает только локальные ссылки.');
        }
        let target = spec;
        for (const token of decodeURIComponent(reference.slice(2)).split('/')) {
            const key = token.replaceAll('~1', '/').replaceAll('~0', '~');
            if (!target || !Object.hasOwn(target, key)) {
                throw new Error('Не удалось разрешить ссылку в схеме сообщения.');
            }
            target = target[key];
        }
        refs.add(reference);
        checkSchema(spec, target, refs);
    }
    for (const key of schemaMaps) {
        for (const child of Object.values(schema[key] ?? {})) checkSchema(spec, child, refs);
    }
    for (const key of schemaChildren) checkSchema(spec, schema[key], refs);
    for (const key of schemaLists) {
        if (Array.isArray(schema[key])) for (const child of schema[key]) checkSchema(spec, child, refs);
    }
}

function eventError(spec, event) {
    if (!isObject(event) || !isText(event.summary) ||
        ('description' in event && typeof event.description !== 'string') ||
        (!isObject(event.payload) && typeof event.payload !== 'boolean')) {
        return 'Проверьте название, описание и схему сообщения.';
    }
    const transport = Object.hasOwn(event, 'transport') ? event.transport : 'kafka';
    if (transport !== 'kafka') return 'Поддерживается транспорт kafka.';
    if (Object.hasOwn(event, 'topic') && !isText(event.topic)) {
        return 'Имя топика должно быть непустой строкой.';
    }
    try {
        checkSchema(spec, event.payload);
        return null;
    } catch (error) {
        return error.message;
    }
}

export function prepareEvents(spec) {
    const entries = isObject(spec['x-events']) ? Object.entries(spec['x-events']) : [];
    if (!entries.length) return { spec, events: new Map() };

    const events = new Map();
    const usedIds = new Set(Object.keys(spec.webhooks ?? {}));
    // Redoc 2.5 renders native message schemas through its webhook view.
    // This projection is only for Redoc; the downloadable contract is the source JSON.
    const operations = entries.map(([id, event]) => {
        const error = eventError(spec, event);
        const group = isText(event?.group) ? event.group.trim() : 'События';
        const content = { schema: event?.payload };
        if (!error && Object.hasOwn(event, 'example')) content.example = event.example;
        const baseId = 'event-' + id.replace(/[^a-zA-Z0-9_-]/gu, character => `_${character.codePointAt(0).toString(16)}_`);
        let viewId = baseId;
        for (let index = 2; usedIds.has(viewId); index++) viewId = `${baseId}-${index}`;
        usedIds.add(viewId);
        events.set(viewId, { id, topic: error ? undefined : event.topic?.trim(), error });
        const operation = {
            summary: isText(event?.summary) ? event.summary.trim() : id,
            tags: [group],
            description: error ? '**Ошибка конфигурации:** ' + error : event.description,
            security: [],
            responses: {},
        };
        if (!error) {
            operation.requestBody = { required: true, content: { 'application/json': content } };
        }
        return [viewId, { post: operation }];
    });
    const webhooks = { ...spec.webhooks, ...Object.fromEntries(operations) };
    return { spec: { ...spec, webhooks }, events };
}

function kafkaIcon() {
    const namespace = 'http://www.w3.org/2000/svg';
    const icon = document.createElementNS(namespace, 'svg');
    icon.setAttribute('viewBox', '0 0 20 20');
    icon.setAttribute('aria-hidden', 'true');
    icon.setAttribute('focusable', 'false');
    icon.setAttribute('fill', 'none');
    icon.setAttribute('stroke', 'currentColor');
    icon.setAttribute('stroke-width', '1.5');
    const lines = document.createElementNS(namespace, 'path');
    lines.setAttribute('d', 'M7 5v10m2-6 4-4m-4 6 4 4');
    icon.append(lines);
    for (const [x, y] of [[7, 3], [7, 10], [7, 17], [14, 4], [14, 16]]) {
        const node = document.createElementNS(namespace, 'circle');
        node.setAttribute('cx', x);
        node.setAttribute('cy', y);
        node.setAttribute('r', '1.7');
        node.setAttribute('fill', 'var(--docs-surface, Canvas)');
        icon.append(node);
    }
    return icon;
}

export function mountEvents(root, events, { aliases } = {}) {
    if (!events.size) return () => {};
    installStyles(root.ownerDocument);
    const anchors = new Map();
    const menuById = new Map([...root.querySelectorAll('.menu-content li[data-item-id]')]
        .map(item => [item.dataset.itemId, item]));
    for (const section of root.querySelectorAll('[data-section-id]')) {
        const match = section.dataset.sectionId.match(/\/paths\/(event-.+)\/post$/);
        const event = match && events.get(match[1]);
        if (!event) continue;
        anchors.set(event.id, section.id);
        section.dataset.eventId = event.id;
        const menuItem = menuById.get(section.id);
        const menuBadge = menuItem?.querySelector(':scope > label > [type="hook"]');
        if (menuBadge) menuBadge.textContent = event.error ? 'Событие' : 'Kafka';
        const badge = [...(section.querySelector('h2')?.children ?? [])]
            .find(node => node.textContent.trim() === 'Webhook');
        badge?.remove();
        if (event.error) continue;

        const delivery = document.createElement('div');
        delivery.className = 'event-delivery';
        const transport = document.createElement('span');
        transport.className = 'event-transport';
        transport.append(kafkaIcon(), 'Kafka');
        const topic = document.createElement('span');
        topic.textContent = event.topic ?? 'Топик выделяется партнёру';
        delivery.append(transport, topic);
        section.firstElementChild?.lastElementChild?.prepend(delivery);
    }

    function redirectEventLink() {
        let current;
        try {
            current = decodeURIComponent(location.hash.slice(1));
        } catch {
            return;
        }
        const id = aliases?.get(current) ?? (current.startsWith('event/') ? current.slice(6) : null);
        const anchor = anchors.get(id);
        if (!anchor || anchor === current) return;
        const oldURL = location.href;
        const url = new URL(oldURL);
        url.hash = anchor;
        history.replaceState(history.state, '', url);
        window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: url.href }));
    }

    window.addEventListener('hashchange', redirectEventLink);
    redirectEventLink();
    return () => window.removeEventListener('hashchange', redirectEventLink);
}
