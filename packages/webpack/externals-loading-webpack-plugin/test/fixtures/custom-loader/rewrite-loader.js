// Fetches from the backup host after the first timeout of a bundle.
const attempts = {};

export default function loader(req) {
  attempts[req.url] = (attempts[req.url] ?? 0) + 1;
  return attempts[req.url] > 1 ? req.url.replace('cdn-a', 'cdn-b') : req.url;
}
