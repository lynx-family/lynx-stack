// Captures build-time configuration, which `url: () => string` cannot do.
import { region } from './config.js';

export default function loader(req) {
  globalThis.__requests.push({ ...req, region });
  const url = req.url.replace('cdn-a', `cdn-${region}`);
  return url;
}
