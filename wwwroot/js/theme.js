// Light and dark theme. Loaded in <head> so the page never flashes the wrong colours.
// Tailwind colour names are bound to CSS variables, so every utility class follows the theme.
(() => {
    const SHADES = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
    // Maps a space-separated list of 11 hex values onto the shade numbers.
    const ramp = (list) => Object.fromEntries(SHADES.map((shade, i) => [shade, list.split(' ')[i]]));

    // Light mode mirrors each ramp: "300" stays "readable text", "950" stays "page-coloured".
    const PALETTES = {
        light: {
            white: '14151a',
            zinc: ramp('0b0c10 14151a 262830 3f424b 62656f 7d808a b4b6bd d6d7dd e8e8ee f4f4f8 ffffff'),
            rose: ramp('5c1612 74201b 8f2a25 a8322c bd3a34 c9453f d9736e eab0ac f6d3d1 fbe6e5 fdf1f0'),
            amber: ramp('4d2c02 653b04 7c4a06 8f560a a8620a c2750f d89a45 ecc992 f7e2bc fbefd8 fdf6e9'),
            emerald: ramp('073324 0a4632 0f5c43 136b4f 17795a 1a8a66 55ae90 a3d8c5 cdeadf e0f4ec eef9f4'),
            sky: ramp('141f5c 1c2b78 26399e 2d44ba 3550d8 3550d8 7285e4 aab7ef d3daf8 e4e8fb f0f2fd'),
            violet: ramp('2a1552 391e6e 4c2a8a 5b33a6 6d3fc4 7c4dd6 9f7ce0 c3acec dfd2f5 ede6fa f6f2fd'),
            blue: ramp('0b2a4d 103c6e 175290 1f66b2 2b74c9 2f7fd6 6ba4e2 a8c9ee d0e2f6 e3eefa f0f6fd')
        },
        dark: {
            white: 'ffffff',
            zinc: ramp('fafafa eeeff3 dcdee5 bfc2cc a4a8b3 737783 50535d 363841 24252d 17181e 0f1015'),
            rose: ramp('fff1f0 fde0de f9c0bc f59d97 ef7b74 e5635c c9453f 943530 702823 4a1c19 2c1210'),
            amber: ramp('fff7e8 feebc8 fbd999 f2c170 e0a043 d08a25 a86c14 805212 5f3d10 40290c 281a08'),
            emerald: ramp('ecfdf6 d1f7e7 a5ecd0 79dcb6 4cc79b 2fae83 208b68 1a6b51 15503d 0f372b 09231b'),
            sky: ramp('f0f2ff e0e5ff c7d0ff aab8ff 8598ff 6f84f5 5466d8 3f4fae 2d3a80 1e2755 121736'),
            violet: ramp('f5f0ff ebe0ff d8c4ff c1a3ff ab86f5 9468e6 774bc9 5c3a9e 442c75 2d1e4e 1b1231'),
            blue: ramp('eff7ff dcecff b9d9ff 8fc0fb 68a6f2 4a8fe3 3472c2 29599a 1f4272 162d4d 0e1c30')
        }
    };

    // Converts 'rrggbb' to 'r g b' so it works inside rgb(var(...) / alpha).
    const rgb = (hex) => [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16)).join(' ');
    // Builds the CSS custom-property declarations for one palette.
    const variables = (palette) => Object.entries(palette).map(([name, value]) => typeof value === 'string'
        ? `--tw-c-${name}:${rgb(value)};`
        : SHADES.map(shade => `--tw-c-${name}-${shade}:${rgb(value[shade])};`).join('')).join('');

    // Inject the variables for both themes.
    const style = document.createElement('style');
    style.textContent = `:root{${variables(PALETTES.light)}}:root[data-theme="dark"]{${variables(PALETTES.dark)}}`;
    document.head.appendChild(style);

    // Bind Tailwind colour names to the variables (only when the CDN build is present).
    if (window.tailwind) {
        const bound = (name) => `rgb(var(--tw-c-${name}) / <alpha-value>)`;
        const colors = { white: bound('white') };
        Object.keys(PALETTES.light).filter(name => name !== 'white').forEach(name => {
            colors[name] = Object.fromEntries(SHADES.map(shade => [shade, bound(`${name}-${shade}`)]));
        });
        window.tailwind.config = {
            theme: {
                extend: {
                    colors,
                    fontFamily: { mono: ['"Geist Mono"', 'ui-monospace', 'monospace'] }
                }
            }
        };
    }

    // Storage can be blocked (private windows): the theme then lasts for this page only.
    let saved = null;
    try { saved = window.localStorage.getItem('erpes.theme'); } catch (_) { /* default */ }
    document.documentElement.dataset.theme = saved === 'dark' ? 'dark' : 'light';

    // Flips the theme, remembers it and announces it through the 'themechange' event.
    window.toggleTheme = () => {
        const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        document.documentElement.dataset.theme = next;
        try { window.localStorage.setItem('erpes.theme', next); } catch (_) { /* not remembered */ }
        window.dispatchEvent(new CustomEvent('themechange', { detail: next }));
    };
})();
