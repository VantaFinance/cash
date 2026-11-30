import { marked } from './vendor/marked.mjs';

const httpMethods = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);
const escapePointer = value => value.replaceAll('~', '~0').replaceAll('/', '~1');

export function markdown(source = '') {
    return marked.lexer(source, { gfm: true }).filter(token => token.type !== 'space');
}

function decodePointer(reference) {
    return decodeURIComponent(reference.slice(2)).split('/')
        .map(part => part.replaceAll('~1', '/').replaceAll('~0', '~'));
}

function resolveReference(spec, reference, location) {
    if (typeof reference !== 'string' || !reference.startsWith('#/')) {
        throw new PdfContentError(location, 'Ожидалась локальная ссылка OpenAPI.');
    }
    try {
        return decodePointer(reference).reduce((node, key) => {
            if (node == null || !Object.hasOwn(node, key)) throw new Error('Unknown JSON pointer');
            return node[key];
        }, spec);
    } catch (cause) {
        throw new PdfContentError(location, 'Ссылка OpenAPI не разрешается.', cause);
    }
}

export class PdfContentError extends Error {
    constructor(location, message, cause) {
        super(message, { cause });
        this.stage = 'content';
        this.location = location;
    }
}

const schemaStructure = new Set([
    '$ref', 'type', 'format', 'title', 'description', 'example', 'examples', 'properties',
    'required', 'items', 'allOf', 'oneOf', 'anyOf',
]);
const fieldPath = (parent, name) => (parent ? parent + '.' : '') + name.replace(/[.\\[\]]/g, '\\$&');
const unique = values => [...new Set(values)];

function schemaExamples(schema) {
    if (Object.hasOwn(schema, 'example')) return [schema.example];
    return schema.examples?.length ? [schema.examples[0]] : [];
}

function propertyExamples(examples, name) {
    return examples.filter(example => example != null && Object.hasOwn(example, name))
        .map(example => example[name]);
}

function schemaRows(schema, { resolve, location, examples = [], path = '', required, description } = {}) {
    const rows = [];

    // A facet is one schema that applies at the same instance path. Keeping
    // facets separate preserves constraints from both allOf and $ref siblings.
    function facets(schema, ancestors, location) {
        if (typeof schema === 'boolean') return [{ schema: { constSchema: schema }, ancestors, location }];
        if (!schema || typeof schema !== 'object') return [];
        const parts = [{ schema, ancestors, location }];
        if (Object.hasOwn(schema, '$ref')) {
            const reference = resolve(schema.$ref, location + '/$ref');
            parts[0].reference = reference;
            if (!ancestors.has(reference.value)) {
                parts.push(...facets(reference.value, new Set([...ancestors, reference.value]), reference.pointer));
            }
        }
        for (const [index, child] of (schema.allOf ?? []).entries()) {
            parts.push(...facets(child, ancestors, location + '/allOf/' + index));
        }
        return parts;
    }

    function visit(parts, path, required, examples, variants, extraDescriptions = []) {
        const properties = new Map();
        const requiredFields = new Set();
        const items = [];
        const references = [];
        const constraints = [];
        const descriptions = [...extraDescriptions];
        const types = [];
        const formats = [];
        const alternatives = [];
        const discriminator = parts.find(part => part.schema.discriminator)?.schema.discriminator;

        for (const part of parts) {
            const { schema, ancestors, location, reference } = part;
            examples = [...examples, ...schemaExamples(schema)];
            if (schema.description || schema.title) descriptions.push(schema.description ?? schema.title);
            if (schema.type !== undefined) types.push([schema.type].flat().join(' | '));
            if (schema.format) formats.push(schema.format);
            if (reference) references.push(reference);
            for (const [key, value] of Object.entries(schema)) {
                if (!schemaStructure.has(key)) constraints.push({ key, value });
            }
            for (const name of schema.required ?? []) requiredFields.add(name);
            for (const [name, child] of Object.entries(schema.properties ?? {})) {
                if (!properties.has(name)) properties.set(name, []);
                properties.get(name).push(...facets(child, ancestors, location + '/properties/' + escapePointer(name)));
            }
            if (Object.hasOwn(schema, 'items')) items.push(...facets(schema.items, ancestors, location + '/items'));
            for (const kind of ['oneOf', 'anyOf']) {
                for (const [index, child] of (schema[kind] ?? []).entries()) {
                    alternatives.push({ child, ancestors, location: location + '/' + kind + '/' + index, kind, index });
                }
            }
        }
        for (const name of requiredFields) {
            if (!properties.has(name)) properties.set(name, []);
        }
        const links = [...new Map(references.map(({ value, ...link }) => [link.pointer, link])).values()];
        const dedupedConstraints = [...new Map(constraints.map(item =>
            [item.key + ':' + JSON.stringify(item.value), item])).values()];
        const row = {
            path: path || '$',
            types: unique(types.length ? types : properties.size ? ['object'] : items.length ? ['array'] : []),
            formats: unique(formats),
            required,
            descriptions: unique(descriptions),
            constraints: dedupedConstraints,
            references: links,
            variants,
        };
        if (examples.length) row.example = examples[0];
        rows.push(row);

        for (const [name, children] of properties) {
            visit(children, fieldPath(path, name), requiredFields.has(name), propertyExamples(examples, name), variants);
        }
        if (items.length) visit(items, path + '[]', undefined, examples.filter(Array.isArray).flat(), variants);

        for (const { child, ancestors, location, kind, index } of alternatives) {
            const branch = facets(child, ancestors, location);
            const reference = branch[0]?.reference;
            const label = reference ? reference.label : String(index + 1);
            const matchingTags = Object.entries(discriminator?.mapping ?? {})
                .filter(([, pointer]) => reference?.reference === pointer).map(([tag]) => tag);
            const candidates = matchingTags.length && discriminator?.propertyName
                ? examples.filter(example => !Object.hasOwn(example ?? {}, discriminator.propertyName)
                    || matchingTags.includes(example[discriminator.propertyName]))
                : examples;
            visit(branch, path, required, candidates, [...variants, kind + ' · ' + label]);
        }
    }

    visit(facets(schema, new Set([schema]), location), path, required, examples, [], description ? [description] : []);
    return rows;
}

export function buildPdfContent({ spec, scenarioUrl, specUrl }) {
    const anchors = new Map();
    const schemaEntries = Object.entries(spec.components?.schemas ?? {});
    const eventEntries = Object.entries(spec['x-events'] ?? {});
    const operations = Object.entries(spec.paths).flatMap(([path, item]) =>
        Object.entries(item).filter(([method]) => httpMethods.has(method))
            .map(([method, operation]) => ({ path, item, method, operation })));
    for (const [id] of eventEntries) anchors.set('#event/' + id, 'event/' + id);
    for (const [name] of schemaEntries) {
        anchors.set('#/components/schemas/' + escapePointer(name), 'schema/' + name);
    }
    for (const { path, method } of operations) {
        anchors.set('#/paths/' + escapePointer(path) + '/' + method, 'operation/' + method + path);
    }

    function resolve(reference, location) {
        const value = resolveReference(spec, reference, location);
        const segments = decodePointer(reference);
        const pointer = '#/' + segments.map(escapePointer).join('/');
        let target = pointer;
        while (target && !anchors.has(target)) target = target.slice(0, target.lastIndexOf('/'));
        const destination = anchors.get(target);
        const label = destination?.startsWith('schema/') ? destination.slice('schema/'.length) : segments.at(-1);
        return { reference, value, pointer, destination, label };
    }

    function schemaTable(title, value, location, options) {
        return { type: 'schema-table', title, rows: schemaRows(value, { location, resolve, ...options }) };
    }

    function mediaExamples(media, location) {
        if (Object.hasOwn(media, 'example')) return [{ value: media.example }];
        return Object.entries(media.examples ?? {}).map(([name, entry]) => {
            const example = entry.$ref ? resolve(entry.$ref, location + '/examples/' + name + '/$ref').value : entry;
            return { ...example, name };
        });
    }

    function contextualExample(examples) {
        const sample = examples.find(example => Object.hasOwn(example, 'value'));
        return sample ? [sample.value] : [];
    }

    function parameterTable(title, parameters, id) {
        const rows = parameters.flatMap((entry, index) => {
            const location = id + '/' + title + '/' + index;
            const parameter = entry.$ref ? resolve(entry.$ref, location + '/$ref').value : entry;
            const descriptions = ['Расположение — ' + parameter.in, parameter.description].filter(Boolean);
            return schemaRows(parameter.schema, {
                resolve, location: location + '/schema', path: fieldPath('', parameter.name),
                required: parameter.required === true, description: descriptions.join('\n'),
                examples: contextualExample(mediaExamples(parameter, location)),
            });
        });
        return { type: 'schema-table', title, rows };
    }

    function contentBlocks(content, id, section) {
        return Object.entries(content ?? {}).flatMap(([mediaType, media]) => {
            const location = id + '/' + section + '/' + mediaType;
            const examples = mediaExamples(media, location);
            const blocks = Object.hasOwn(media, 'schema')
                ? [schemaTable(mediaType, media.schema, location + '/schema', { examples: contextualExample(examples) })]
                : [{ type: 'heading', title: mediaType }];
            for (const { name, value, summary, description: details, externalValue } of examples) {
                blocks.push({ type: 'heading', title: name ? 'Пример · ' + name : 'Пример' });
                if (summary) blocks.push({ type: 'text', text: summary });
                if (details) blocks.push(description(details));
                if (value !== undefined) blocks.push({ type: 'data', value });
                if (externalValue) blocks.push({ type: 'external-link', text: externalValue, url: specUrl });
            }
            if (media.encoding !== undefined) blocks.push({ type: 'data', title: 'Кодирование', value: media.encoding });
            return blocks;
        });
    }

    function description(value) {
        return { type: 'markdown', tokens: markdown(value), url: specUrl };
    }

    const operationSections = operations.map(({ path, item, method, operation }) => {
        const { summary, description: details, parameters, requestBody, responses, ...metadata } = operation;
        const id = 'operation/' + method + path;
        const blocks = [description(details)];
        if (item.parameters?.length) blocks.push(parameterTable('Общие параметры пути', item.parameters, id));
        if (parameters?.length) blocks.push(parameterTable('Параметры операции', parameters, id));
        if (requestBody) {
            const request = requestBody.$ref ? resolve(requestBody.$ref, id + '/requestBody/$ref').value : requestBody;
            const { content, description: requestDescription } = request;
            blocks.push({ type: 'heading', title: 'Тело запроса' }, description(requestDescription));
            if (Object.hasOwn(request, 'required')) {
                blocks.push({ type: 'text', text: request.required ? 'Обязательное тело запроса' : 'Необязательное тело запроса' });
            }
            blocks.push(...contentBlocks(content, id, 'requestBody'));
        }
        for (const [status, response] of Object.entries(responses ?? {})) {
            const location = id + '/responses/' + status;
            const result = response.$ref ? resolve(response.$ref, location + '/$ref').value : response;
            const { description: responseDescription, content, ...responseDetails } = result;
            blocks.push({ type: 'heading', title: 'Ответ ' + status }, description(responseDescription));
            if (Object.keys(responseDetails).length) blocks.push({ type: 'data', value: responseDetails });
            blocks.push(...contentBlocks(content, id, 'responses/' + status));
        }
        if (Object.keys(metadata).length) blocks.push({ type: 'data', title: 'Метаданные операции', value: metadata });
        return { id, title: method.toUpperCase() + ' ' + path, summary, blocks };
    });

    const events = eventEntries.map(([name, event]) => {
        const { topic, transport = 'kafka', group = 'События', summary, description: details,
            payload, example, ...metadata } = event;
        const id = 'event/' + name;
        const blocks = [
            { type: 'text', text: group },
            { type: 'text', text: transport.toUpperCase() + ' · ' + (topic ?? 'Топик выделяется партнёру') },
            description(details),
            schemaTable('Схема сообщения', payload, id + '/payload', { examples: example === undefined ? [] : [example] }),
        ];
        if (example !== undefined) blocks.push({ type: 'data', title: 'Пример сообщения', value: example });
        if (Object.keys(metadata).length) blocks.push({ type: 'data', title: 'Метаданные события', value: metadata });
        return { id, title: name, summary, blocks };
    });

    const schemas = schemaEntries.map(([name, schema]) => ({
        id: 'schema/' + name,
        title: name,
        blocks: [schemaTable(null, schema, 'schema/' + name)],
    }));

    const scenario = markdown(spec.info.description);
    const diagrams = scenario.filter(token => token.type === 'code' && token.lang === 'mermaid');
    for (const token of scenario) {
        if (token.type === 'heading') {
            const slug = token.text.toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-');
            const base = 'scenario/' + slug;
            let destination = base;
            for (let number = 2; [...anchors.values()].includes(destination); number++) {
                destination = base + '-' + number;
            }
            token.destination = destination;
            if (!anchors.has('#' + slug)) anchors.set('#' + slug, destination);
            anchors.set('#' + destination, destination);
        }
    }

    return { title: spec.info.title, version: spec.info.version, openapi: spec.openapi,
        scenario, scenarioUrl, specUrl, operations: operationSections, events, schemas, diagrams, anchors };
}
