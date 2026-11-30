const svgNamespace = 'http://www.w3.org/2000/svg';
const maxPageSize = 14400; // 200 inches at 72 pt/in, the PDF page limit without UserUnit.
const nativeScale = 0.75; // CSS px to PDF pt.
const minimumLabelSize = 9;
const svgStyles = [
    'fill', 'fill-opacity', 'fill-rule', 'clip-path', 'clip-rule', 'opacity', 'filter', 'mask',
    'stroke', 'stroke-opacity', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-width',
    'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'marker-start', 'marker-mid', 'marker-end',
    'font-family', 'font-style', 'font-weight', 'font-size', 'text-anchor',
    'dominant-baseline', 'alignment-baseline', 'letter-spacing',
];

let renderId = 0;
let pdfFont;
let embeddedFont;
const fontUrl = new URL('./fonts/jetbrains-mono-regular.ttf', import.meta.url);

function loadPdfFont() {
    pdfFont ??= new FontFace('Docs PDF Mono', 'url(' + fontUrl + ')')
        .load().then(font => {
            document.fonts.add(font);
        }).catch(error => {
            pdfFont = undefined;
            throw error;
        });
    return pdfFont;
}

function embedPdfFont() {
    embeddedFont ??= (async () => {
        const response = await fetch(fontUrl);
        if (!response.ok) throw new Error('Не удалось загрузить шрифт диаграммы.');
        const font = await response.blob();
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(font);
        });
    })().catch(error => {
        embeddedFont = undefined;
        throw error;
    });
    return embeddedFont;
}

function localPaint(value) {
    return value.replace(/url\(["']?[^)]*#([^)"']+)["']?\)/g, 'url(#$1)');
}

function graphicBounds(svg) {
    const viewBox = svg.viewBox.baseVal;
    const painted = svg.getBBox();
    const x = Math.min(viewBox.x, painted.x - 2);
    const y = Math.min(viewBox.y, painted.y - 2);
    return {
        x, y,
        width: Math.max(viewBox.x + viewBox.width, painted.x + painted.width + 2) - x,
        height: Math.max(viewBox.y + viewBox.height, painted.y + painted.height + 2) - y,
    };
}

async function readDiagram(source) {
    await Promise.all([import('./mermaid.js'), loadPdfFont()]);
    const markup = await window.docsMermaid.render('docs-pdf-' + ++renderId, source, { theme: 'light', forPdf: true });
    const svg = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;
    const mount = document.createElement('div');
    mount.style.cssText = 'position:fixed;left:-100000px;top:0;width:max-content;pointer-events:none';
    mount.setAttribute('aria-hidden', 'true');
    mount.append(svg);
    document.body.append(mount);

    try {
        const labels = [...svg.querySelectorAll('text, tspan, foreignObject')]
            .filter(label => label.textContent.trim() && !label.closest('defs'));
        const bounds = graphicBounds(svg);
        const labelSizes = labels.map(label => parseFloat(getComputedStyle(label).fontSize)).filter(size => size > 0);
        const labelSize = labelSizes.length ? Math.min(...labelSizes) : 16;
        const participants = [...new Set([...svg.querySelectorAll('text.actor')]
            .map(node => node.textContent.trim()).filter(Boolean))];
        const breakExclusions = [...svg.querySelectorAll('.messageText, .messageLine0, .messageLine1, .note, .noteText, .labelBox, .loopText')]
            .map(node => {
                const box = node.getBBox();
                return [box.y - 8, box.y + box.height + 8];
            });

        // The PDF SVG renderer does not apply Mermaid's scoped CSS cascade.
        for (const element of [svg, ...svg.querySelectorAll('*')]) {
            const style = getComputedStyle(element);
            for (const property of svgStyles) {
                const value = style.getPropertyValue(property);
                if (value && (value !== 'none' || !['filter', 'mask'].includes(property))) {
                    element.setAttribute(property, localPaint(value));
                }
            }
        }
        // Marker CSS can be inherited from a line by Chromium, producing a
        // circular marker reference if it is written back into the marker.
        for (const element of svg.querySelectorAll('marker, marker *')) {
            for (const name of ['marker-start', 'marker-mid', 'marker-end']) element.removeAttribute(name);
        }

        svg.querySelectorAll('style').forEach(style => style.remove());
        svg.removeAttribute('style');
        return { svg, bounds, labelSize, participants, breakExclusions };
    } finally {
        mount.remove();
    }
}

function setDimensions(svg, { x, y, width, height }) {
    svg.setAttribute('viewBox', [x, y, width, height].join(' '));
    svg.setAttribute('width', width);
    svg.setAttribute('height', height);
    svg.setAttribute('overflow', 'hidden');
}

async function rasterize(svg, width, height) {
    const scale = Math.min(3, Math.sqrt(12000000 / (width * height)), 8192 / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(width * scale));
    canvas.height = Math.max(1, Math.floor(height * scale));
    const style = document.createElementNS(svgNamespace, 'style');
    style.textContent = '@font-face{font-family:"Docs PDF Mono";src:url("' + await embedPdfFont() + '") format("truetype")}';
    svg.prepend(style);
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml;charset=utf-8' }));
    try {
        const picture = new Image();
        picture.src = url;
        await picture.decode();
        const context = canvas.getContext('2d');
        context.fillStyle = 'white';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(picture, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/png');
    } finally {
        URL.revokeObjectURL(url);
        canvas.width = canvas.height = 1;
    }
}

async function diagramNode(diagram, bounds, scale) {
    const svg = diagram.svg.cloneNode(true);
    setDimensions(svg, bounds);
    const width = bounds.width * scale;
    const height = bounds.height * scale;
    const graphic = svg.querySelector('foreignObject, [filter]:not([filter="none"]), [mask]:not([mask="none"])')
        ? { image: await rasterize(svg, bounds.width, bounds.height) }
        : { svg: new XMLSerializer().serializeToString(svg), font: 'JetBrains Mono' };
    return { ...graphic, width, height, alignment: 'center' };
}

export function diagramPlacement(bounds, labelSize, { a4, margins, captionHeight }) {
    const [left, top, right, bottom] = margins;
    const minimumScale = minimumLabelSize / labelSize;
    const preferredScale = Math.max(nativeScale, minimumScale);
    const fit = (width, height) => Math.min(preferredScale,
        (width - left - right) / bounds.width, (height - top - bottom - captionHeight) / bounds.height);

    const portrait = fit(a4.width, a4.height);
    if (portrait >= minimumScale) return { scale: portrait, mode: 'flow' };
    const landscape = fit(a4.height, a4.width);
    if (landscape >= minimumScale) return { scale: landscape, mode: 'landscape' };

    const width = Math.max(a4.width, Math.ceil(bounds.width * minimumScale + left + right + 8));
    const height = Math.max(a4.height, Math.ceil(bounds.height * minimumScale + top + bottom + captionHeight + 8));
    if (width <= maxPageSize && height <= maxPageSize) {
        return { scale: minimumScale, mode: 'custom', pageSize: { width, height } };
    }
    if (width > maxPageSize) throw new Error('Диаграмма превышает допустимую ширину страницы PDF.');
    return { scale: minimumScale, mode: 'continued', pageSize: { width, height: maxPageSize } };
}

export function diagramSlices(bounds, maxHeight, exclusions) {
    if (maxHeight <= 0) throw new Error('На листе нет места для диаграммы.');
    const bottom = bounds.y + bounds.height;
    const slices = [];
    let cursor = bounds.y;
    while (bottom - cursor > maxHeight) {
        let cut = cursor + maxHeight;
        for (;;) {
            const overlapping = exclusions.filter(([start, end]) => start < cut && cut < end);
            if (!overlapping.length) break;
            cut = Math.min(...overlapping.map(([start]) => start));
        }
        if (cut - cursor < 1) {
            throw new Error('Не удалось разделить диаграмму между сообщениями.');
        }
        slices.push({ ...bounds, y: cursor, height: cut - cursor });
        cursor = cut;
    }
    slices.push({ ...bounds, y: cursor, height: bottom - cursor });
    return slices;
}

export async function prepareDiagram(source, options) {
    const diagram = await readDiagram(source);
    const placement = diagramPlacement(diagram.bounds, diagram.labelSize, options);
    const extraMargin = options.margins[1] + options.margins[3] + options.captionHeight + 54;
    const slices = placement.mode === 'continued'
        ? diagramSlices(diagram.bounds, (placement.pageSize.height - extraMargin) / placement.scale, diagram.breakExclusions)
        : [diagram.bounds];
    const nodes = [];
    for (const slice of slices) nodes.push(await diagramNode(diagram, slice, placement.scale));
    return { placement, nodes, participants: diagram.participants };
}
