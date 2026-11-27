(() => {
    const root = document.documentElement;
    const storageKey = 'api-docs-theme';
    const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
    let preference = 'system';
    let toggle;
    let auto;
    let transition;

    function readPreference() {
        try {
            const stored = localStorage.getItem(storageKey);
            preference = stored === 'light' || stored === 'dark' ? stored : 'system';
        } catch {
            // Keep the current page's choice if browser storage is unavailable.
        }
    }

    function resolveTheme() {
        return preference === 'system' ? (systemTheme.matches ? 'dark' : 'light') : preference;
    }

    function applyTheme() {
        const theme = resolveTheme();
        if (toggle) {
            toggle.checked = theme === 'dark';
            auto.setAttribute('aria-pressed', String(preference === 'system'));
        }

        if (root.dataset.docsTheme !== theme) {
            root.dataset.docsTheme = theme;
            document.dispatchEvent(new Event('docs-themechange'));
        }
    }

    function restorePreference() {
        readPreference();
        applyTheme();
    }

    function setPreference(next) {
        preference = next;
        try {
            localStorage.setItem(storageKey, preference);
        } catch {
            // The switch still works until this page is closed.
        }

        if (root.dataset.docsTheme === resolveTheme()
            || typeof document.startViewTransition !== 'function'
            || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            applyTheme();
            return;
        }

        root.dataset.docsThemeTransition = '';
        const current = document.startViewTransition(applyTheme);
        transition = current;
        const clearTransition = () => {
            if (transition === current) {
                delete root.dataset.docsThemeTransition;
                transition = null;
            }
        };
        current.finished.then(clearTransition, clearTransition);
    }

    restorePreference();
    systemTheme.addEventListener('change', applyTheme);
    window.addEventListener('pageshow', restorePreference);

    document.addEventListener('DOMContentLoaded', () => {
        toggle = document.getElementById('docs-theme-switch');
        auto = document.getElementById('docs-theme-auto');
        applyTheme();
        root.toggleAttribute('data-docs-theme-fallback', typeof document.startViewTransition !== 'function');
        toggle.disabled = false;
        auto.disabled = false;

        toggle.addEventListener('change', () => setPreference(toggle.checked ? 'dark' : 'light'));
        auto.addEventListener('click', () => setPreference('system'));
    });
})();
