import './mermaid.js';

const touchPanZoom = {
    init({ svgElement, instance }) {
        let previous;

        function position(touches) {
            const [a, b] = touches;
            return b
                ? { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2, distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) }
                : a && { x: a.clientX, y: a.clientY };
        }

        function track(event) {
            previous = position(event.touches);
        }

        function move(event) {
            const next = position(event.touches);
            if (previous && next) {
                event.preventDefault();
                if (previous.distance > 0 && next.distance > 0) {
                    const box = svgElement.getBoundingClientRect();
                    instance.zoomAtPointBy(next.distance / previous.distance, { x: next.x - box.left, y: next.y - box.top });
                }
                instance.panBy({ x: next.x - previous.x, y: next.y - previous.y });
            }
            previous = next;
        }

        const events = { touchstart: track, touchend: track, touchcancel: track, touchmove: move };
        for (const [type, listener] of Object.entries(events)) {
            svgElement.addEventListener(type, listener, { passive: false });
        }
        this.destroy = () => {
            for (const [type, listener] of Object.entries(events)) {
                svgElement.removeEventListener(type, listener);
            }
        };
    },
    haltEventListeners: ['touchstart', 'touchend', 'touchcancel', 'touchmove'],
};

export function initDiagrams(redocEl) {
    document.body.insertAdjacentHTML('beforeend', `<dialog id="mermaid-modal" class="mermaid-modal" aria-label="Диаграмма">
    <div class="mermaid-modal__header">
        <span class="mermaid-modal__title"></span>
        <button type="button" class="mermaid-btn" data-action="zoom-in" title="Увеличить">+</button>
        <button type="button" class="mermaid-btn" data-action="zoom-out" title="Уменьшить">−</button>
        <button type="button" class="mermaid-btn" data-action="reset" title="Исходный масштаб">1:1</button>
        <button type="button" class="mermaid-btn" data-action="fit" title="Вписать в окно">По размеру</button>
        <button type="button" class="mermaid-btn" data-action="download-svg" title="Скачать SVG">SVG</button>
        <button type="button" class="mermaid-btn" data-action="download-mermaid" title="Скачать исходник Mermaid">Mermaid</button>
        <button type="button" class="mermaid-btn" data-action="close" title="Закрыть (Esc)">✕</button>
    </div>
    <div class="mermaid-modal__stage"></div>
</dialog>`);
    const TOOLBAR_HTML =
        '<button type="button" class="mermaid-btn" data-action="open" title="Открыть на весь экран">На весь экран</button>' +
        '<button type="button" class="mermaid-btn" data-action="download-svg" title="Скачать SVG">SVG</button>' +
        '<button type="button" class="mermaid-btn" data-action="download-mermaid" title="Скачать исходник Mermaid">Mermaid</button>';

    const modalEl = document.getElementById('mermaid-modal');
    const modalTitleEl = modalEl.querySelector('.mermaid-modal__title');
    const modalStageEl = modalEl.querySelector('.mermaid-modal__stage');
    const modalCloseEl = modalEl.querySelector('[data-action="close"]');
    const svgDownload = modalEl.querySelector('[data-action="download-svg"]');

    const diagrams = [];
    const seen = new WeakSet();
    let previewRenderId = 0;
    let popup = null;
    let popupRenderId = 0;

    function slugify(text) {
        return text
            .toLowerCase()
            .trim()
            .replace(/[^a-z0-9а-яё]+/g, '-')
            .replace(/^-|-$/g, '');
    }

    function diagramName(figureEl, index) {
        const sectionEl = figureEl.closest('[data-section-id]');
        let heading = '';

        if (sectionEl !== null) {
            // Section headings only: every section has an h3 "Глоссарий" right above its diagram
            for (const headingEl of sectionEl.querySelectorAll('h1, h2')) {
                if (headingEl.compareDocumentPosition(figureEl) & Node.DOCUMENT_POSITION_FOLLOWING) {
                    heading = headingEl.textContent;
                }
            }
        }

        const slug = slugify(heading);

        return (slug === '' ? 'diagram' : slug) + '-' + index;
    }

    function createFigure(index, svg) {
        const figureEl = document.createElement('figure');
        figureEl.className = 'mermaid-diagram';
        figureEl.dataset.diagramIndex = String(index);
        figureEl.innerHTML =
            '<div class="mermaid-diagram__toolbar">' + TOOLBAR_HTML + '</div>' +
            '<div class="mermaid-diagram__canvas" title="Открыть на весь экран">' + svg + '</div>';

        return figureEl;
    }

    async function renderDiagram(diagram, index) {
        const revision = ++diagram.revision;
        const id = 'redoc-mermaid-' + ++previewRenderId;
        try {
            const svg = await window.docsMermaid.render(id, diagram.source);
            if (revision !== diagram.revision) {
                return;
            }

            if (diagram.figure) {
                diagram.figure.querySelector('.mermaid-diagram__canvas').innerHTML = svg;
            } else {
                diagram.figure = createFigure(index, svg);
                diagram.code.replaceWith(diagram.figure);
                diagram.name = diagramName(diagram.figure, index);
            }
        } catch {
        }
    }

    function renderDiagrams() {
        redocEl.querySelectorAll('pre > code.language-mermaid').forEach(code => {
            if (seen.has(code)) {
                return;
            }
            seen.add(code);
            const index = diagrams.length;
            const diagram = { source: code.textContent, code: code.parentElement, figure: null, revision: 0 };
            diagrams.push(diagram);
            renderDiagram(diagram, index);
        });
    }

    function download(filename, content, mime) {
        const url = URL.createObjectURL(new Blob([content], { type: mime }));
        const linkEl = document.createElement('a');
        linkEl.href = url;
        linkEl.download = filename;
        document.body.appendChild(linkEl);
        linkEl.click();
        linkEl.remove();
        setTimeout(() => URL.revokeObjectURL(url), 0);

    }

    function downloadSvg(index, svg = diagrams[index].figure.querySelector('svg')) {
        download(diagrams[index].name + '.svg', window.docsMermaid.serialize(svg), 'image/svg+xml;charset=utf-8');
    }

    function downloadMermaid(index) {
        const { source, name } = diagrams[index];

        download(name + '.mmd', source, 'text/plain;charset=utf-8');
    }

    // Must run synchronously inside the click handler (user activation). Without the Fullscreen API
    // the modal still covers the whole viewport.
    function enterFullscreen() {
        if (typeof modalEl.requestFullscreen !== 'function') {
            return;
        }

        modalEl.requestFullscreen().catch(() => {});
    }

    function openPopup(index, openerEl) {
        closePopup();

        popup = { index, panZoom: null, svg: null, openerEl, previousOverflow: document.body.style.overflow };
        modalTitleEl.textContent = diagrams[index].name;
        modalStageEl.textContent = 'Загрузка диаграммы…';
        modalEl.showModal();
        document.body.style.overflow = 'hidden';
        modalCloseEl.focus();
        enterFullscreen();
        renderPopup(popup);
    }

    async function renderPopup(current) {
        const { index } = current;
        const renderId = 'redoc-popup-' + ++popupRenderId;
        svgDownload.disabled = true;

        try {
            const svg = await window.docsMermaid.render(renderId, diagrams[index].source);
            if (popup !== current || renderId !== 'redoc-popup-' + popupRenderId) {
                return;
            }

            current.panZoom?.destroy();
            current.panZoom = null;
            modalStageEl.innerHTML = svg;
            const svgEl = modalStageEl.querySelector('svg');
            current.svg = svgEl.cloneNode(true);
            svgDownload.disabled = false;
            svgEl.style.removeProperty('max-width');
            svgEl.setAttribute('width', '100%');
            svgEl.setAttribute('height', '100%');

            if (typeof window.svgPanZoom === 'function') {
                current.panZoom = window.svgPanZoom(svgEl, {
                    fit: true,
                    center: true,
                    minZoom: 0.2,
                    maxZoom: 20,
                    zoomScaleSensitivity: 0.3,
                    customEventsHandler: touchPanZoom,
                });
            }
        } catch {
            if (popup === current && !current.svg && renderId === 'redoc-popup-' + popupRenderId) {
                const code = document.createElement('pre');
                code.textContent = diagrams[index].source;
                modalStageEl.replaceChildren(code);
            } else if (popup === current && current.svg && renderId === 'redoc-popup-' + popupRenderId) {
                svgDownload.disabled = false;
            }
        }
    }

    document.addEventListener('docs-themechange', () => {
        if (popup !== null) {
            renderPopup(popup);
        }
        diagrams.forEach(renderDiagram);
    });

    function closePopup() {
        if (popup === null) {
            return;
        }

        const { panZoom, openerEl, previousOverflow } = popup;
        popup = null;

        if (panZoom !== null) {
            panZoom.destroy();
        }

        modalStageEl.replaceChildren();
        modalEl.close();

        document.body.style.overflow = previousOverflow;

        if (document.fullscreenElement === modalEl) {
            document.exitFullscreen().catch(() => {})
                .finally(() => {
                    if (popup === null) {
                        openerEl.focus();
                    }
                });
        } else {
            openerEl.focus();
        }

    }

    function handlePopupAction(action) {
        const { index, panZoom, svg } = popup;

        if (action === 'close') {
            closePopup();
            return;
        }

        if (action === 'download-svg' && svg) {
            downloadSvg(index, svg);
            return;
        }

        if (action === 'download-mermaid') {
            downloadMermaid(index);
            return;
        }

        if (panZoom === null) {
            return;
        }

        if (action === 'zoom-in') {
            panZoom.zoomIn();
            return;
        }

        if (action === 'zoom-out') {
            panZoom.zoomOut();
            return;
        }

        if (action === 'reset') {
            panZoom.resetZoom();
            panZoom.center();
            return;
        }

        if (action === 'fit') {
            panZoom.fit();
            panZoom.center();
        }
    }

    redocEl.addEventListener('click', (event) => {
        const figureEl = event.target.closest('.mermaid-diagram');

        if (figureEl === null) {
            return;
        }

        const index = Number(figureEl.dataset.diagramIndex);
        const openerEl = figureEl.querySelector('[data-action="open"]');
        const buttonEl = event.target.closest('[data-action]');
        const action = buttonEl === null ? 'open' : buttonEl.dataset.action;

        if (buttonEl === null && event.target.closest('.mermaid-diagram__canvas') === null) {
            return;
        }

        if (action === 'download-svg') {
            downloadSvg(index);
            return;
        }

        if (action === 'download-mermaid') {
            downloadMermaid(index);
            return;
        }

        openPopup(index, openerEl);
    });

    redocEl.addEventListener('mouseover', event => {
        const cell = event.target.closest('td[title]');
        const name = cell?.querySelector('.property-name');
        if (name && cell.title === name.textContent.trim()) {
            cell.removeAttribute('title');
        }
    });

    modalEl.addEventListener('click', (event) => {
        if (popup === null) {
            return;
        }

        const buttonEl = event.target.closest('[data-action]');

        if (buttonEl !== null) {
            handlePopupAction(buttonEl.dataset.action);
        }
    });

    modalEl.addEventListener('cancel', event => {
        event.preventDefault();
        closePopup();
    });

    // In browser fullscreen Esc is consumed by the browser and only exits fullscreen: close the viewer as well
    document.addEventListener('fullscreenchange', () => {
        if (popup !== null && document.fullscreenElement === null) {
            closePopup();
        }
    });

    window.addEventListener('resize', () => {
        if (popup === null || popup.panZoom === null) {
            return;
        }

        popup.panZoom.resize();
        popup.panZoom.fit();
        popup.panZoom.center();
    });

    const observer = new MutationObserver(renderDiagrams);
    observer.observe(redocEl, { childList: true, subtree: true });
    renderDiagrams();
}
