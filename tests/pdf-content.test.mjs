import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { loadMaterials, loadSpec, DocumentationLoadError } from '../docs-ui/materials.mjs';
import { buildPdfContent, PdfContentError } from '../docs-ui/pdf-content.mjs';
import { diagramPlacement, diagramSlices } from '../docs-ui/pdf-diagrams.mjs';

const origin = 'https://docs.example.test';
const modelOptions = {
    '/': { contract: '/openapi.json', scenario: '/workflow.md', counts: [11, 4, 40, 4] },
    '/mfo/': { contract: '/mfo/mfo.json', scenario: '/mfo/mfo.md', counts: [5, 3, 38, 4] },
};

async function readProjectFile(path) {
    return readFile(new URL('..' + path, import.meta.url), 'utf8');
}

function mockMaterials(t, source, { missingScenario = false } = {}) {
    const { contract, scenario } = modelOptions[source];
    t.mock.method(globalThis, 'fetch', async url => {
        switch (url.pathname) {
            case contract: return new Response(await readProjectFile(contract));
            case scenario: return missingScenario ? new Response(null, { status: 404 }) : new Response(await readProjectFile(scenario));
            default: assert.fail('Unexpected material: ' + url);
        }
    });
    return new URL(contract, origin);
}

for (const [path, config] of Object.entries(modelOptions)) {
    test('export includes the real contract and workflow for ' + path, async t => {
        const specUrl = mockMaterials(t, path);
        const materials = await loadMaterials(specUrl);
        const model = buildPdfContent(materials);

        assert.equal(model.scenarioUrl.href, origin + config.scenario);
        assert.deepEqual([model.operations.length, model.events.length, model.schemas.length, model.diagrams.length], config.counts);
        assert.deepEqual(model.diagrams.map(token => token.text.trim().split(/\s+/)[0]),
            ['flowchart', 'flowchart', 'sequenceDiagram', 'sequenceDiagram']);
        assert.ok(model.scenario.some(token => token.type === 'table' && token.rows.length));
        assert.ok(model.scenario.some(token => token.type === 'blockquote'));
        assert.ok(model.scenario.some(token => token.tokens?.some(child => child.type === 'html' && child.text === '</br>')));

        const creation = model.operations.find(operation => operation.title === 'POST /api/v1/application');
        for (const status of [200, 400, 401, 403, 500]) {
            assert.ok(creation.blocks.some(block => block.title === 'Ответ ' + status));
        }
        const body = creation.blocks.find(block => block.type === 'schema-table' && block.title === 'application/json');
        const fields = new Map(body.rows.filter(row => !row.variants.length).map(row => [row.path, row]));
        assert.deepEqual(fields.get('client.addresses[].value').types, ['string']);
        assert.deepEqual(fields.get('client.work').constraints.find(item => item.key === 'nullable'), { key: 'nullable', value: true });
        assert.equal(fields.get('client.work.name').required, true);
        assert.equal(fields.get('term').example, 1);
        const documentFields = body.rows.filter(row => row.path === 'client.documents[].type' && row.variants.length);
        assert.ok(documentFields.some(row => row.variants.includes('oneOf · RussianPassportDocument')));
        assert.ok(documentFields.some(row => row.variants.includes('oneOf · InnDocument')));
        const antifraud = model.schemas.find(schema => schema.title === 'JuciScoreAntifraudProvider').blocks[0].rows;
        for (const field of ['provider', 'sessionId', 'type']) {
            assert.equal(antifraud.find(row => row.path === field)?.required, true);
        }
        if (path === '/') {
            assert.deepEqual(fields.get('$').types, ['object']);
            assert.equal(fields.has('redirectUrls'), false);
            const event = model.events.find(event => event.title === 'onUpdatedFinancingStatus');
            const sample = event.blocks.find(block => block.title === 'Пример сообщения').value;
            const payload = event.blocks.find(block => block.type === 'schema-table');
            assert.equal(payload.rows.find(row => row.path === 'status').example, sample.status);
            assert.equal(payload.rows.find(row => row.path === 'description').example, sample.description);
        } else {
            assert.equal(fields.get('$').references[0].destination, 'schema/CreateApplication');
            assert.ok(fields.has('redirectUrls'));
            const draft = model.operations.find(operation => operation.title === 'GET /api/v1/loan-agreement/{id}/draft');
            const binary = draft.blocks.find(block => block.title === 'application/pdf').rows[0];
            assert.deepEqual([binary.path, binary.types, binary.formats], ['$', ['string'], ['binary']]);
            const parameters = draft.blocks.find(block => block.title === 'Параметры операции').rows;
            assert.equal(parameters.find(row => row.path === 'id').required, true);
        }
        for (const href of model.scenario.flatMap(token => token.tokens ?? []).filter(token => token.href?.startsWith('#event/'))) {
            assert.ok(model.events.some(event => event.id === model.anchors.get(href.href)));
        }
    });
}

test('PDF rejects missing Markdown while Redoc can load the same contract', async t => {
    const specUrl = mockMaterials(t, '/mfo/', { missingScenario: true });

    await assert.rejects(loadMaterials(specUrl),
        error => error instanceof DocumentationLoadError && error.stage === 'markdown' && error.url.endsWith('/mfo/mfo.md'));
    assert.match((await loadSpec(specUrl)).info.description, /Сценарий интеграции недоступен/);
});

test('model preserves schema constraints and links recursive references without expanding them', async t => {
    const materials = await loadMaterials(mockMaterials(t, '/'));
    const ref = '#/components/schemas/Node~1v1';
    materials.spec.components.schemas['Node/v1'] = {
        properties: { next: { $ref: ref, description: 'Следующий узел', nullable: true } },
        examples: [{ $ref: 'literal sample data' }],
    };

    const schema = buildPdfContent(materials).schemas.find(schema => schema.title === 'Node/v1');
    const [root, next] = schema.blocks.find(block => block.type === 'schema-table').rows;
    assert.equal(next.references[0].destination, 'schema/Node/v1');
    assert.equal(next.path, 'next');
    assert.deepEqual(next.descriptions, ['Следующий узел']);
    assert.deepEqual(next.constraints, [{ key: 'nullable', value: true }]);
    assert.equal(root.example.$ref, 'literal sample data');
    assert.equal(schema.blocks[0].rows.length, 2);
});

test('field examples prefer context and preserve false, zero, null, and empty strings', async t => {
    const materials = await loadMaterials(mockMaterials(t, '/'));
    const media = materials.spec.paths['/api/v1/application'].post.requestBody.content['application/json'];
    media.schema = {
        properties: {
            enabled: { type: 'boolean', example: true },
            count: { type: 'integer', examples: [10, 11] },
            comment: { type: ['string', 'null'], examples: ['fallback'] },
            code: { type: 'string', example: 'fallback' },
            values: { type: 'array', items: { properties: { name: { type: 'string' } } } },
            firstDeclared: { type: 'integer', examples: [2, 3] },
            defaultOnly: { type: 'integer', default: 42 },
        },
    };
    media.examples = { accepted: { value: {
        enabled: false, count: 0, comment: null, code: '', values: [{}, { name: 'second element' }],
    } } };
    const operation = buildPdfContent(materials).operations[0];
    const table = operation.blocks.find(block => block.type === 'schema-table');
    const rows = new Map(table.rows.map(row => [row.path, row]));

    assert.deepEqual(['enabled', 'count', 'comment', 'code'].map(path => rows.get(path).example), [false, 0, null, '']);
    assert.equal(rows.get('values[].name').example, 'second element');
    assert.equal(rows.get('firstDeclared').example, 2);
    assert.equal(Object.hasOwn(rows.get('defaultOnly'), 'example'), false);
    assert.deepEqual(operation.blocks.find(block => block.type === 'data' && block.value?.count === 0).value,
        media.examples.accepted.value);
});

test('model reports an unresolved OpenAPI reference with its location', async t => {
    const materials = await loadMaterials(mockMaterials(t, '/'));
    materials.spec.components.schemas.Broken = { $ref: '#/components/schemas/Missing' };

    assert.throws(() => buildPdfContent(materials),
        error => error instanceof PdfContentError && error.location === 'schema/Broken/$ref');
});

const layout = { a4: { width: 595.28, height: 841.89 }, margins: [42, 44, 42, 48], captionHeight: 64 };

test('a diagram stays intact by escalating from A4 flow to landscape or a custom page', () => {
    assert.equal(diagramPlacement({ width: 600, height: 400 }, 16, layout).mode, 'flow');
    assert.equal(diagramPlacement({ width: 1050, height: 300 }, 16, layout).mode, 'landscape');

    const tall = { width: 1166.5, height: 3231 };
    const placement = diagramPlacement(tall, 16, layout);
    assert.equal(placement.mode, 'custom');
    assert.ok(placement.scale * 16 >= 9);
    assert.ok(placement.pageSize.height > tall.height * placement.scale + 92 + layout.captionHeight);
});

test('only an exceptionally tall diagram uses safe continuations', () => {
    const bounds = { x: 0, y: 10, width: 1000, height: 29000 };
    const placement = diagramPlacement(bounds, 16, layout);
    assert.equal(placement.mode, 'continued');
    const boundary = 10010;
    const slices = diagramSlices(bounds, 10000, [[boundary - 20, boundary + 20]]);

    assert.equal(slices[0].y + slices[0].height, boundary - 20);
    assert.equal(slices[1].y, boundary - 20);
    assert.equal(slices.reduce((height, slice) => height + slice.height, 0), bounds.height);
    assert.ok(slices.every(slice => slice.height <= 10000));
});
