(() => {
    const content = document.getElementById('docs-content');
    const header = document.getElementById('docs-header');
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    header.querySelector('.docs-brand').addEventListener('click', event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
            return;
        }

        event.preventDefault();
        window.scrollTo({ top: 0, behavior: reducedMotion.matches ? 'instant' : 'smooth' });
    });

    const updateHeaderHeight = () => {
        document.documentElement.style.setProperty('--docs-header-height', header.getBoundingClientRect().height + 'px');
    };
    updateHeaderHeight();
    new ResizeObserver(updateHeaderHeight).observe(header, { box: 'border-box' });

    const selectors = [
        ['.mermaid-diagram__canvas', 'Диаграмма'],
        ['.redoc-markdown table', 'Таблица'],
        ['.redoc-markdown pre, .redoc-json', 'Пример кода'],
    ];
    let frame;

    function refresh() {
        for (const [selector, label] of selectors) {
            for (const element of content.querySelectorAll(selector)) {
                const scrollable = element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 1;
                if (scrollable && !element.hasAttribute('tabindex')) {
                    element.tabIndex = 0;
                    element.dataset.docsScroll = '';
                    element.setAttribute('aria-label', label);
                    if (element.tagName !== 'TABLE') {
                        element.setAttribute('role', 'region');
                    }
                } else if (!scrollable && element.hasAttribute('data-docs-scroll')) {
                    element.removeAttribute('tabindex');
                    element.removeAttribute('data-docs-scroll');
                    element.removeAttribute('aria-label');
                    element.removeAttribute('role');
                }
            }
        }
    }

    function schedule() {
        if (frame === undefined) {
            frame = requestAnimationFrame(() => {
                frame = undefined;
                refresh();
            });
        }
    }

    new MutationObserver(schedule).observe(content, { childList: true, subtree: true });
    window.addEventListener('resize', schedule);
    document.fonts.addEventListener('loadingdone', schedule);
    schedule();

    const redoc = document.getElementById('redoc');
    let transition;

    function release() {
        clearTimeout(transition?.timer);
        transition = undefined;
    }

    function finish() {
        if (!transition) {
            return;
        }

        const { id, top } = transition;
        release();
        if (Math.abs(window.scrollY - top) > 2) {
            window.dispatchEvent(new Event('scroll'));
            return;
        }

        const oldURL = location.href;
        const url = new URL(oldURL);
        url.hash = encodeURI(id);
        if (url.href !== oldURL) {
            history.pushState(null, '', url);
        }
        // Redoc synchronizes its selection and closes the mobile menu on hash changes.
        window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: url.href }));
    }

    window.addEventListener('scroll', event => {
        if (transition && event.target === document) {
            // Keep Redoc from selecting each intermediate heading during navigation.
            event.stopImmediatePropagation();
            clearTimeout(transition.timer);
            transition.timer = setTimeout(finish, 150);
        }
    }, true);
    window.addEventListener('hashchange', release, true);
    window.addEventListener('popstate', release);
    window.addEventListener('scrollend', () => {
        if (transition && Math.abs(window.scrollY - transition.top) <= 2) {
            finish();
        }
    });

    function navigateFromMenu(event) {
        const item = event.target.closest('.menu-content li[data-item-id] > label');
        if (!item || reducedMotion.matches ||
            event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
            return;
        }

        const id = item.parentElement.dataset.itemId;
        const target = redoc.querySelector(`[data-section-id="${CSS.escape(id)}"]`);
        if (!target) {
            return;
        }

        const offset = header.getBoundingClientRect().height;
        const page = document.scrollingElement;
        const top = Math.max(0, Math.min(
            page.scrollHeight - page.clientHeight,
            Math.round(window.scrollY + target.getBoundingClientRect().top + 1 - offset),
        ));
        if (Math.abs(window.scrollY - top) <= 2) {
            release();
            return;
        }

        event.preventDefault();
        event.stopPropagation();
        release();
        transition = { id, top, timer: setTimeout(finish, 1000) };
        window.scrollTo({ top, behavior: 'smooth' });
    }

    redoc.addEventListener('click', event => {
        if (event.button === 0) {
            navigateFromMenu(event);
        }
    }, true);
    redoc.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
            navigateFromMenu(event);
        }
    }, true);
})();
