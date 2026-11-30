import { loadMaterials } from './materials.mjs';
import { buildPdfContent, markdown } from './pdf-content.mjs';
import { prepareDiagram } from './pdf-diagrams.mjs';

const pdfmakeBase = 'https://cdn.jsdelivr.net/npm/pdfmake@0.3.5/build/';
const monoUrl = new URL('./fonts/jetbrains-mono-regular.ttf', import.meta.url).href;
const pageMargins = [42, 44, 42, 48];
const a4 = { width: 595.28, height: 841.89 };
const color = { ink: '#253143', accent: '#234d8f', muted: '#52637b', line: '#c2cddc', panel: '#eaf0f8' };
let engine;

class PdfExportError extends Error {
    constructor(stage, cause) {
        super('Не удалось сформировать PDF.', { cause });
        this.stage = stage;
    }
}

function loadScript(url) {
    return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = url;
        script.onload = () => {
            script.remove();
            resolve();
        };
        script.onerror = () => {
            script.remove();
            reject(new Error('Не удалось загрузить ' + new URL(url).pathname));
        };
        document.head.append(script);
    });
}

function loadPdfEngine() {
    engine ??= (async () => {
        await loadScript(pdfmakeBase + 'pdfmake.min.js');
        await loadScript(pdfmakeBase + 'vfs_fonts.js');
        const pdfmake = globalThis.pdfMake;
        pdfmake.addFonts({
            'JetBrains Mono': { normal: monoUrl, bold: monoUrl, italics: monoUrl, bolditalics: monoUrl },
        });
        return pdfmake;
    })().catch(cause => {
        engine = undefined;
        throw new PdfExportError('pdf-engine', cause);
    });
    return engine;
}

function externalLink(href, base) {
    try {
        const url = new URL(href, base);
        if (['https:', 'http:', 'mailto:'].includes(url.protocol)) return { link: url.href };
    } catch {
        // Keep the label of malformed links as plain text.
    }
    return {};
}

function inline(tokens, context) {
    return tokens.flatMap(token => {
        const children = () => inline(token.tokens ?? [], context);
        switch (token.type) {
            case 'strong':
                return children().map(part => ({ ...part, bold: true }));
            case 'em':
                return children().map(part => ({ ...part, italics: true }));
            case 'del':
                return children().map(part => ({ ...part, decoration: 'lineThrough' }));
            case 'link': {
                const target = context.anchors.get(token.href);
                const link = target ? { linkToDestination: target } : externalLink(token.href, context.url);
                return children().map(part => ({ ...part, color: color.accent, decoration: 'underline', ...link }));
            }
            case 'codespan':
                return safeWrap(token.text, context.maxToken).map(part => ({ ...part, style: 'inlineCode' }));
            case 'br':
                return { text: '\n' };
            case 'html':
                return /^<\/?br\s*\/?>$/i.test(token.text) ? { text: '\n' } : [];
            default:
                if (token.tokens) return children();
                return safeWrap((token.text ?? '').replace(/\n/g, ' '), context.maxToken);
        }
    });
}

function heading(text, size = 'heading', id) {
    return { text, style: size, id, headlineLevel: 1 };
}

function safeWrap(text, maxToken = 58) {
    // pdfmake wraps normal words by Unicode line breaks. Only force character
    // wrapping for tokens that can be wider than the available line.
    if (!text.split(/\s+/).some(word => word.length > maxToken)) return [{ text }];
    return text.split(/(\S+)/).filter(Boolean).map(part =>
        part.length > maxToken ? { text: part, wordBreak: 'break-all' } : { text: part });
}

function codeBlock(source) {
    return { text: safeWrap(source), style: 'code' };
}

function markdownNodes(tokens, context) {
    return tokens.flatMap(token => {
        switch (token.type) {
            case 'heading':
                return heading(inline(token.tokens, context), token.depth === 1 ? 'section' : 'heading', token.destination);
            case 'paragraph':
            case 'text':
                return { text: inline(token.tokens ?? [token], context), style: 'paragraph' };
            case 'blockquote':
                return { stack: markdownNodes(token.tokens, context), style: 'quote' };
            case 'list':
                return {
                    [token.ordered ? 'ol' : 'ul']: token.items.map(item => ({ stack: markdownNodes(item.tokens, context) })),
                    start: token.ordered ? token.start : undefined,
                    margin: [12, 0, 0, 3],
                };
            case 'table': {
                const row = (cells, bold) => cells.map((cell, index) => ({
                    text: inline(cell.tokens, context).map(part =>
                        part.text.length > 24 ? safeWrap(part.text, 24).map(piece => ({ ...part, ...piece })) : part).flat(),
                    alignment: token.align[index] ?? 'left',
                    fillColor: bold ? color.panel : undefined,
                    bold,
                }));
                return {
                    table: {
                        headerRows: 1,
                        keepWithHeaderRows: token.rows.length ? 1 : 0,
                        widths: token.header.map(() => '*'),
                        body: [row(token.header, true), ...token.rows.map(cells => row(cells, false))],
                    },
                    layout: 'lightHorizontalLines',
                    margin: [0, 2, 0, 12],
                };
            }
            case 'code':
                return codeBlock(token.text);
            case 'hr':
                return { canvas: [{ type: 'line', x1: 0, y1: 0, x2: a4.width - pageMargins[0] - pageMargins[2],
                    y2: 0, lineColor: color.line, lineWidth: 0.65 }], margin: [0, 5, 0, 10] };
            case 'html':
                return { text: token.text.replace(/<\/?br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''), style: 'paragraph' };
            default:
                return [];
        }
    });
}

const constraintLabels = {
    nullable: 'Допускает null',
    enum: 'Допустимые значения',
    default: 'По умолчанию',
    const: 'Фиксированное значение',
    constSchema: 'Любое значение допустимо',
    minimum: 'Минимум',
    maximum: 'Максимум',
    exclusiveMinimum: 'Строго больше',
    exclusiveMaximum: 'Строго меньше',
    minLength: 'Минимальная длина',
    maxLength: 'Максимальная длина',
    minItems: 'Минимум элементов',
    maxItems: 'Максимум элементов',
    uniqueItems: 'Уникальные элементы',
    pattern: 'Шаблон',
};

function constraintText({ key, value }, model) {
    if (key === 'discriminator') {
        const mapping = Object.entries(value.mapping ?? {});
        return [
            { text: safeWrap('Дискриминатор — ' + value.propertyName, 23), bold: true },
            ...mapping.map(([tag, pointer]) => {
                const target = model.anchors.get(pointer);
                return { text: [...safeWrap(tag + ' → ', 23), ...safeWrap(target?.slice('schema/'.length) ?? pointer, 23)
                    .map(part => target ? { ...part, linkToDestination: target, color: color.accent } : part)] };
            }),
        ];
    }
    const label = constraintLabels[key] ?? key;
    const text = typeof value === 'boolean' ? (value ? 'да' : 'нет') : JSON.stringify(value);
    return [{ text: safeWrap(label + ' — ' + text, 23) }];
}

const schemaTableLayout = {
    hLineWidth: (index, node) => index === 1 || index === node.table.body.length ? 0.75 : 0.4,
    hLineColor: () => color.line,
    vLineWidth: () => 0,
    paddingLeft: () => 4,
    paddingRight: () => 4,
    paddingTop: () => 4,
    paddingBottom: () => 4,
};

function schemaTable(block, model) {
    const context = { url: model.specUrl, anchors: model.anchors, maxToken: 23 };
    const header = ['Поле', 'Тип', 'Обязательность', 'Описание и ограничения', 'Пример значения']
        .map(text => ({ text: safeWrap(text, 13), bold: true, fillColor: color.panel }));
    const rows = block.rows.map(row => [
        {
            stack: [
                { text: safeWrap(row.path === '$' ? 'Корень' : row.path, 24),
                    ...(row.path === '$' ? { bold: true } : { font: 'JetBrains Mono' }) },
                ...row.variants.map(variant => ({ text: safeWrap(variant, 20), color: color.muted, fontSize: 8 })),
            ],
        },
        { text: safeWrap([row.types.join(' ∩ '), row.formats.join(' ∩ ')].filter(Boolean).join(' / ') || '—', 8) },
        { text: row.required === undefined ? '—' : (row.required ? 'Да' : 'Нет') },
        {
            stack: [
                ...row.descriptions.flatMap(description => markdownNodes(markdown(description), context)),
                ...row.constraints.flatMap(constraint => constraintText(constraint, model)),
                ...row.references.map(reference => ({
                    text: safeWrap(reference.label, 23), color: color.accent,
                    ...(reference.destination ? { linkToDestination: reference.destination, decoration: 'underline' } : {}),
                })),
            ],
        },
        {
            text: safeWrap(Object.hasOwn(row, 'example') ? JSON.stringify(row.example) : '—', 16),
            font: 'JetBrains Mono',
        },
    ]);
    // pdfmake renders keepWithHeaderRows in an unbreakable block. A table
    // must let a very tall first row flow across pages to preserve its text.
    const firstRow = block.rows[0];
    const firstRowContent = firstRow ? [
        ...firstRow.descriptions,
        JSON.stringify(firstRow.constraints),
        JSON.stringify(firstRow.example) ?? '',
        ...firstRow.references.map(reference => reference.label),
    ].join('\n') : '';
    const keepWithHeaderRows = firstRow && firstRowContent.length < 550 && firstRowContent.split('\n').length < 16 ? 1 : 0;
    return {
        table: {
            headerRows: 1,
            keepWithHeaderRows,
            widths: [130, 48, 69, 132, 90],
            body: [header, ...rows],
        },
        layout: schemaTableLayout,
        style: 'schemaTable',
    };
}

function sectionNodes(sections, model) {
    return sections.flatMap(({ id, title, summary, blocks }) => [
        heading(safeWrap(title), 'heading', id),
        ...(summary ? [heading(summary, 'subheading')] : []),
        ...blocks.flatMap(block => {
            switch (block.type) {
                case 'markdown':
                    return markdownNodes(block.tokens, { url: block.url, anchors: model.anchors });
                case 'data':
                    return [
                        ...(block.title ? [heading(block.title, 'subheading')] : []),
                        codeBlock(JSON.stringify(block.value, null, 2)),
                    ];
                case 'schema-table':
                    return [...(block.title ? [heading(block.title, 'subheading')] : []), schemaTable(block, model)];
                case 'heading':
                    return heading(block.title, 'subheading');
                case 'external-link':
                    return { text: safeWrap(block.text), ...externalLink(block.text, block.url), style: 'paragraph' };
                default:
                    return { text: block.text, style: 'paragraph' };
            }
        }),
    ]);
}

const footer = (page, total) => ({
    text: String(page) + ' / ' + total,
    alignment: 'right',
    fontSize: 9,
    color: color.muted,
    margin: [pageMargins[0], 12, pageMargins[2], 0],
});

const page = (nodes, pageSize = 'A4', pageOrientation = 'portrait') =>
    ({ section: { stack: nodes }, pageSize, pageOrientation });

function pdfDefinition(model, scenarioPages) {
    const contents = [
        ['scenarios', 'Сценарии интеграции'],
        ['operations', 'Операции API'],
        ['events', 'События Kafka'],
        ['schemas', 'Схемы данных'],
    ];
    const cover = [
        { text: model.title, style: 'title' },
        { text: 'Версия ' + model.version + ' · OpenAPI ' + model.openapi, style: 'version' },
        heading('Содержание'),
        ...contents.map(([id, text]) => ({ text, linkToDestination: id, color: color.accent, style: 'paragraph' })),
        heading(contents[0][1], 'section', contents[0][0]),
    ];
    const reference = [
        heading(contents[1][1], 'section', contents[1][0]),
        ...sectionNodes(model.operations, model),
        heading(contents[2][1], 'section', contents[2][0]),
        ...sectionNodes(model.events, model),
        heading(contents[3][1], 'section', contents[3][0]),
        ...sectionNodes(model.schemas, model),
    ];

    return {
        info: { title: model.title },
        pageSize: 'A4',
        pageMargins,
        footer,
        defaultStyle: { font: 'Roboto', fontSize: 11, color: color.ink, lineHeight: 1.2 },
        styles: {
            title: { fontSize: 29, bold: true, margin: [0, 0, 0, 8] },
            version: { fontSize: 10, color: color.muted, margin: [0, 0, 0, 20] },
            section: { fontSize: 20, bold: true, color: color.accent, margin: [0, 15, 0, 7] },
            heading: { fontSize: 14, bold: true, margin: [0, 12, 0, 6] },
            subheading: { fontSize: 11, bold: true, margin: [0, 6, 0, 3] },
            paragraph: { margin: [0, 0, 0, 7] },
            quote: { color: color.accent, margin: [12, 3, 0, 5] },
            inlineCode: { font: 'JetBrains Mono', fontSize: 9, color: color.accent },
            code: { font: 'JetBrains Mono', fontSize: 9, lineHeight: 1.13, preserveLeadingSpaces: true,
                margin: [10, 2, 0, 9] },
            schemaTable: { fontSize: 8.7, lineHeight: 1.12, margin: [0, 1, 0, 11] },
        },
        content: scenarioPages(cover, reference),
        pageBreakBefore(node, container) {
            return Boolean(node.headlineLevel && !container.getFollowingNodesOnPage().length);
        },
    };
}

async function layoutScenario(model, debug) {
    const sections = [];
    let flow = [];
    let headings = [];
    let number = 0;
    const context = { url: model.scenarioUrl, anchors: model.anchors };

    for (const token of model.scenario) {
        if (token.type === 'heading') {
            headings.push(...markdownNodes([token], context));
            continue;
        }
        if (token.type !== 'code' || token.lang !== 'mermaid') {
            if (token.type === 'hr' && sections.length && !flow.length && !headings.length) continue;
            flow.push(...headings, ...markdownNodes([token], context));
            headings = [];
            continue;
        }

        number++;
        const diagramType = token.text.trimStart().split(/\s+/, 1)[0];
        const caption = headings.length ? headings : [heading('Диаграмма ' + number)];
        const captionHeight = 24 + 40 * caption.length;
        let prepared;
        try {
            prepared = await prepareDiagram(token.text, { a4, margins: pageMargins, captionHeight });
        } catch (cause) {
            const error = new PdfExportError('mermaid', cause);
            error.diagram = number;
            error.diagramType = diagramType;
            throw error;
        }
        const { placement, nodes, participants } = prepared;
        debug('Диаграмма подготовлена', { diagram: number, type: diagramType, mode: placement.mode });
        headings = [];
        if (placement.mode === 'flow') {
            flow.push({ stack: [...caption, nodes[0]], unbreakable: true, margin: [0, 0, 0, 8] });
            continue;
        }

        if (flow.length || sections.length === 0) sections.push(page(flow));
        flow = [];
        for (const [index, node] of nodes.entries()) {
            const labels = index === 0 ? caption : [
                heading('Диаграмма ' + number + ' · продолжение ' + (index + 1) + '/' + nodes.length),
                ...(participants.length ? [{ text: participants.join(' · '), style: 'paragraph' }] : []),
            ];
            const size = placement.pageSize ?? 'A4';
            const orientation = placement.mode === 'landscape'
                || (placement.pageSize && size.width > size.height) ? 'landscape' : 'portrait';
            sections.push(page([...labels, node], size, orientation));
        }
    }

    return (cover, reference) => {
        flow.push(...headings, ...reference);
        if (!sections.length) return [page([...cover, ...flow])];
        sections[0].section.stack.unshift(...cover);
        return [...sections, page(flow)];
    };
}

export async function createDocumentationPdf(specUrl, { debug = () => {} } = {}) {
    debug('Загрузка материалов', { url: specUrl.pathname });
    const materials = await loadMaterials(specUrl);
    const model = buildPdfContent(materials);
    debug('Материалы готовы', {
        operations: model.operations.length, diagrams: model.diagrams.length, schemas: model.schemas.length,
    });
    const pdfmake = await loadPdfEngine();
    debug('Движок PDF загружен');
    const scenarioPages = await layoutScenario(model, debug);
    try {
        const blob = await pdfmake.createPdf(pdfDefinition(model, scenarioPages)).getBlob();
        debug('PDF готов', { bytes: blob.size });
        return blob;
    } catch (cause) {
        throw new PdfExportError('pdf-layout', cause);
    }
}
