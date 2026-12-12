import { util } from './util.js';

// `util.js` is already part of this entry, so the chunk that is created for
// this import does not contain it.
util();
import('./shared.js');
