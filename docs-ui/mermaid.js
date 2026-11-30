window.docsMermaid = (() => {
    const portalFont = '"JetBrains Mono", ui-monospace, Consolas, monospace';
    const palettes = {
        light: { surface: '#fafafb', panel: '#e8effb', text: '#262a33', line: '#536987', note: '#f4ebd8',
            highlights: { error: '245,221,221', success: '220,239,227', info: '220,232,246', group: '233,224,244' },
        },
        dark: { surface: '#1d222d', panel: '#303f59', text: '#dbe0e9', line: '#a3b6d6', note: '#3b3427',
            highlights: { error: '74,48,56', success: '38,63,55', info: '44,64,89', group: '64,53,84' },
        },
    };
    const highlightRoles = new Map([
        ['210,46,46', 'error'],
        ['0,156,65', 'success'],
        ['60,115,168', 'info'],
        ['166,83,266', 'group'],
    ]);
    let library;
    let libraryAttempt = 0;
    let fonts;
    let queue = Promise.resolve();

    function waitForFont() {
        fonts ??= Promise.race([
            document.fonts.load('16px "JetBrains Mono"', 'Документация Mermaid').catch(() => {}),
            new Promise(resolve => setTimeout(resolve, 650)),
        ]);

        return fonts;
    }

    function loadLibrary() {
        if (!library) {
            const url = new URL('https://cdn.jsdelivr.net/npm/mermaid@12.1.0/dist/mermaid.esm.min.mjs');
            if (libraryAttempt) url.searchParams.set('retry', libraryAttempt);
            library = import(url.href).then(({ default: mermaid }) => mermaid).catch(error => {
                libraryAttempt++;
                library = undefined;
                throw error;
            });
        }
        return library;
    }

    function render(id, source, { theme = document.documentElement.dataset.docsTheme ?? 'light', forPdf = false } = {}) {
        const { surface, panel, text, line, note, highlights } = palettes[theme];
        const fontFamily = forPdf ? '"Docs PDF Mono", ' + portalFont : portalFont;
        const job = queue.then(async () => {
            const [mermaid] = await Promise.all([loadLibrary(), waitForFont()]);

            // initialize() changes Mermaid's global config. Keep it and its render in one queue.
            mermaid.initialize({
                startOnLoad: false,
                ...(forPdf ? { htmlLabels: false, look: 'classic' } : {}),
                securityLevel: 'strict',
                theme: 'base',
                secure: ['secure', 'securityLevel', 'startOnLoad', 'theme', 'themeVariables', 'themeCSS'],
                fontFamily,
                fontSize: '16px',
                themeVariables: {
                    darkMode: theme === 'dark',
                    fontFamily,
                    fontSize: '16px',
                    background: surface,
                    mainBkg: panel,
                    primaryColor: panel,
                    primaryTextColor: text,
                    primaryBorderColor: line,
                    secondaryColor: surface,
                    secondaryTextColor: text,
                    secondaryBorderColor: line,
                    tertiaryTextColor: text,
                    tertiaryBorderColor: line,
                    clusterBkg: surface,
                    clusterBorder: line,
                    titleColor: text,
                    tertiaryColor: panel,
                    lineColor: line,
                    textColor: text,
                    edgeLabelBackground: surface,
                    actorBkg: panel,
                    actorBorder: line,
                    actorTextColor: text,
                    actorLineColor: line,
                    signalColor: line,
                    signalTextColor: text,
                    labelBoxBkgColor: panel,
                    labelBoxBorderColor: line,
                    labelTextColor: text,
                    loopTextColor: text,
                    noteBkgColor: note,
                    noteBorderColor: line,
                    noteTextColor: text,
                    activationBkgColor: panel,
                    activationBorderColor: line,
                    sequenceNumberColor: surface,
                },
            });

            // Explicit sequence groups bypass Mermaid theme variables.
            const themedSource = source.replace(
                /^([\t ]*(?:rect|box)[\t ]+)rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/gm,
                (color, prefix, red, green, blue) => {
                    const role = highlightRoles.get(`${red},${green},${blue}`);
                    return role ? `${prefix}rgb(${highlights[role]})` : color;
                },
            );
            const { svg } = await mermaid.render(id, themedSource);
            const viewBox = svg.match(/<svg\b[^>]*\bviewBox="([^"]+)"/);
            const width = Number(viewBox?.[1].trim().split(/[ ,]+/)[2]);
            const minimum = Math.ceil(Number.isFinite(width) ? width * 0.8 : 0);
            return svg.replace('<svg ', `<svg data-docs-theme="${theme}" data-preview-width="${minimum}" `);
        });
        queue = job.catch(() => {
            document.getElementById('d' + id)?.remove();
        });

        return job;
    }

    function serialize(svg) {
        const copy = svg.cloneNode(true);
        copy.style.backgroundColor = palettes[svg.dataset.docsTheme].surface;
        return new XMLSerializer().serializeToString(copy);
    }

    return { render, serialize };
})();
