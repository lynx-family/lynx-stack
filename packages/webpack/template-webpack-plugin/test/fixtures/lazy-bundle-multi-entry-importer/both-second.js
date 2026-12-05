import { util } from './util.js';

import './loader.js';
import './loader-b.js';

// `util.js` is part of this entry only: the chunk of `loader.js` is shared
// with `both-main` and contains it, the chunk of `loader-b.js` does not.
util();
