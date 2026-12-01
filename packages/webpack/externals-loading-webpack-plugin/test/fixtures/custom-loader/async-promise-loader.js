// Returns a Promise only for the bundle of the asynchronous externals.
export default function loader(req) {
  const url = req.url.replace('cdn-a', 'cdn-b');
  return url.endsWith('/async.bundle') ? Promise.resolve(url) : url;
}
