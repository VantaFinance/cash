import { loadSpec } from './materials.mjs';
import { initDiagrams } from './diagrams.mjs';
import { mountEvents, prepareEvents } from './events.mjs?v=8';

const legacyEventIds = new Map([
    ['tag/Sobytiya-skoringa-zayavki/paths/onUpdatedScoring/post', 'onUpdatedScoring'],
    ['tag/Sobytiya-dogovora-zajma/paths/onUpdatedDraftStatus/post', 'onUpdatedDraftStatus'],
    ['tag/Sobytiya-dogovora-zajma/paths/onUpdatedLoanAgreementStatus/post', 'onUpdatedLoanAgreementStatus'],
    ['tag/Sobytiya-finansirovaniya/paths/onUpdatedFinancingStatus/post', 'onUpdatedFinancingStatus'],
    ['tag/Sobytiya-dogovora-zajma/paths/onAuthorizationLoanAgreement/post', 'onAuthorizationLoanAgreement'],
    ['tag/Sobytiya-dogovora-zajma/paths/onAuthorizeLoanAgreementStarted/post', 'onAuthorizeLoanAgreementStarted'],
    ['section/Sobytiya-zayavki/Notifikaciya-izmeneniya-sostoyaniya-skoringa', 'onUpdatedScoring'],
    ['section/Sobytiya/Notifikaciya-izmeneniya-sostoyaniya-skoringa', 'onUpdatedScoring'],
    ['section/Sobytiya-dogovora-zajma/Notifikaciya-izmeneniya-statusa-pechati-dogovora-zajma', 'onUpdatedDraftStatus'],
    ['section/Sobytiya/Notifikaciya-izmeneniya-statusa-pechati-dogovora-zajma', 'onUpdatedDraftStatus'],
    ['section/Sobytiya-dogovora-zajma/Notifikaciya-izmeneniya-statusa-dogovora', 'onUpdatedLoanAgreementStatus'],
    ['section/Sobytiya/Notifikaciya-izmeneniya-statusa-dogovora', 'onUpdatedLoanAgreementStatus'],
    ['section/Sobytiya-finansirovaniya/Notifikaciya-izmeneniya-statusa-finansirovaniya', 'onUpdatedFinancingStatus'],
    ['section/Sobytiya/Notifikaciya-izmeneniya-statusa-finansirovaniya', 'onUpdatedFinancingStatus'],
    ['section/Sobytiya-dogovora-zajma/Sobytie-avtorizacii-dogovora-zajma', 'onAuthorizationLoanAgreement'],
    ['section/Sobytiya/Sobytie-avtorizacii-dogovora-zajma', 'onAuthorizationLoanAgreement'],
    ['section/Sobytiya-dogovora-zajma/Sobytie-starta-avtorizacii-zajma', 'onAuthorizeLoanAgreementStarted'],
    ['section/Sobytiya/Sobytie-starta-avtorizacii-zajma', 'onAuthorizeLoanAgreementStarted'],
]);

const redocEl = document.getElementById('redoc');
const docsHeader = document.getElementById('docs-header');
const status = document.getElementById('docs-status');
const specUrl = new URL(redocEl.dataset.specUrl, window.location.href);
const fontFamily = getComputedStyle(document.documentElement).getPropertyValue('--docs-font').trim();

const pdfButton = document.getElementById('docs-pdf-button');
const pdfStatus = document.getElementById('docs-pdf-status');
const pdfDebugEnabled = new URLSearchParams(window.location.search).get('docsDebug') === 'pdf';
const pdfDebug = pdfDebugEnabled
    ? (message, data) => console.debug('[docs-pdf]', message, data)
    : () => {};

pdfButton.hidden = false;
pdfButton.addEventListener('click', async () => {
    if (pdfButton.disabled) return;
    pdfButton.disabled = true;
    pdfStatus.textContent = 'Готовим PDF…';
    pdfDebug('Начинаем экспорт', { source: specUrl.pathname });

    try {
        const { createDocumentationPdf } = await import('./pdf-export.mjs');
        const blob = await createDocumentationPdf(specUrl, { debug: pdfDebug });
        const url = URL.createObjectURL(blob);
        try {
            const link = document.createElement('a');
            link.href = url;
            link.download = pdfButton.dataset.filename;
            document.body.append(link);
            try {
                link.click();
            } finally {
                link.remove();
            }
        } finally {
            setTimeout(() => URL.revokeObjectURL(url), 30000);
        }
        pdfStatus.textContent = '';
    } catch (error) {
        const details = { source: specUrl.pathname, stage: error.stage ?? 'download' };
        if (['openapi', 'markdown', 'content'].includes(error.stage)) {
            console.warn('[docs-pdf] Материалы недоступны', {
                ...details, material: error.url ? new URL(error.url).pathname : error.location,
            });
            pdfStatus.textContent = 'Материалы недоступны. Попробуйте скачать PDF ещё раз.';
        } else {
            console.error('[docs-pdf] Ошибка экспорта', {
                ...details, diagram: error.diagram, diagramType: error.diagramType,
            });
            pdfStatus.textContent = 'Не удалось подготовить PDF. Попробуйте ещё раз.';
        }
        pdfDebug('Экспорт завершился ошибкой', { ...details, cause: error.cause?.name ?? error.name });
    } finally {
        pdfButton.disabled = false;
    }
});

const options = {
    downloadDefinitionUrl: specUrl.href,
    scrollYOffset: () => docsHeader.getBoundingClientRect().height,
    theme: {
        spacing: { sectionHorizontal: 28 },
        typography: {
            fontFamily,
            fontSize: '1rem',
            lineHeight: '1.6',
            headings: { fontFamily, fontWeight: '600', lineHeight: '1.35' },
            code: { fontFamily, fontSize: '.875rem', color: 'var(--docs-link)', backgroundColor: 'var(--docs-code)' },
            links: { color: 'var(--docs-link)', hover: 'var(--docs-link)', textDecoration: 'underline' },
        },
        colors: {
            primary: { main: '#254e9c' },
            warning: { main: '#785315', contrastText: '#fafafb' },
            text: { primary: '#262a33', secondary: 'var(--docs-muted)' },
            border: { dark: 'var(--docs-border)', light: 'var(--docs-border)' },
            responses: {
                success: { color: 'var(--docs-success)', backgroundColor: 'var(--docs-code)' },
                error: { color: 'var(--docs-error)', backgroundColor: 'var(--docs-code)' },
                redirect: { color: 'var(--docs-warning)', backgroundColor: 'var(--docs-code)' },
                info: { color: 'var(--docs-link)', backgroundColor: 'var(--docs-code)' },
            },
        },
        schema: {
            linesColor: 'var(--docs-control-border)',
            typeNameColor: '#565e6c',
            typeTitleColor: 'var(--docs-muted)',
            requireLabelColor: 'var(--docs-error)',
            nestedBackground: 'var(--docs-code)',
        },
        sidebar: {
            width: '16rem',
            backgroundColor: '#fafafb',
            textColor: 'var(--docs-text)',
            activeTextColor: 'var(--docs-link)',
            groupItems: { activeBackgroundColor: 'var(--docs-code)' },
            level1Items: { activeBackgroundColor: 'var(--docs-code)' },
        },
        rightPanel: {
            width: '36%',
            backgroundColor: '#edf0f5',
            textColor: '#262a33',
            servers: {
                overlay: { backgroundColor: 'var(--docs-surface)', textColor: 'var(--docs-text)' },
                url: { backgroundColor: 'var(--docs-code)' },
            },
        },
        codeBlock: { backgroundColor: '#edf0f5' },
        fab: { backgroundColor: 'var(--docs-surface)', color: 'var(--docs-link)' },
        extensionsHook: name => ({
            ExampleValue: 'background: var(--docs-code); color: var(--docs-text); border-color: var(--docs-border);',
            ConstraintItem: 'background: var(--docs-code); color: var(--docs-link); border-color: var(--docs-border);',
            PropertyDetailsCell: 'border-color: var(--docs-border); > div > div:first-child > span { color: var(--docs-muted); }',
            PropertyNameCell: 'overflow-wrap: anywhere; white-space: normal;',
        })[name],
    },
};

try {
    const { spec, events } = prepareEvents(await loadSpec(specUrl));
    globalThis.Redoc.init(spec, options, redocEl, error => {
        if (error) {
            status.textContent = 'Не удалось отобразить спецификацию OpenAPI.';
            return;
        }
        mountEvents(redocEl, events, { aliases: legacyEventIds });
        initDiagrams(redocEl);
        status.hidden = true;
    });
} catch {
    status.textContent = 'Не удалось загрузить документацию.';
}
