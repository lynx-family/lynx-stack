module.exports = function loader(req) {
  globalThis.__requests.push({ ...req });
  const url = req.url.replace('cdn-a', 'cdn-b');
  return url;
};
