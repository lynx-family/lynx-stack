import './main.js';

// This explicit name matches the derived name of shared.js.
import(
  /* webpackChunkName: 'fixtures_lazy-bundle-multi-entry_shared.js' */
  './util.js?named'
);
