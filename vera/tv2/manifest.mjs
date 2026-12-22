// Canonical ordered manifest of Vera TV2 screen modules and stylesheets.
// Imported by vera/sync-modules.mjs and vera/test/tv2-dom.mjs so production
// splicing and TV2 unit tests always load the exact same files in order.

export const TV2_SCREEN_FILES = {
  core: [
    "vera/tv2/core/theme.js",
    "vera/tv2/core/overlays.js",
    "vera/tv2/core.js",
  ],
  moodsUi: [
    "vera/tv2/moods-ui.js",
  ],
  who: [
    "vera/tv2/who/inputs.js",
    "vera/tv2/who/manage.js",
    "vera/tv2/who.js",
  ],
  home: [
    "vera/tv2/home/moods.js",
    "vera/tv2/home/cards.js",
    "vera/tv2/home/billboard.js",
    "vera/tv2/home/focus.js",
    "vera/tv2/home.js",
  ],
  title: [
    "vera/tv2/title/markup.js",
    "vera/tv2/title/windows.js",
    "vera/tv2/title.js",
  ],
  browse: [
    "vera/tv2/browse/data.js",
    "vera/tv2/browse/overlays.js",
    "vera/tv2/browse.js",
  ],
  library: [
    "vera/tv2/library.js",
  ],
  search: [
    "vera/tv2/search/ranking.js",
    "vera/tv2/search/fetch.js",
    "vera/tv2/search/moods.js",
    "vera/tv2/search.js",
  ],
  extras: [
    "vera/tv2/extras/window.js",
    "vera/tv2/extras/share.js",
    "vera/tv2/extras/party-stats.js",
    "vera/tv2/extras.js",
  ],
};

export const TV2_CSS_FILES = [
  "vera/tv2/core.css",
  "vera/tv2/who.css",
  "vera/tv2/home.css",
  "vera/tv2/title.css",
  "vera/tv2/browse.css",
  "vera/tv2/library.css",
  "vera/tv2/search.css",
  "vera/tv2/extras.css",
];

export function tv2AllJsFiles() {
  return Object.values(TV2_SCREEN_FILES).flat();
}
