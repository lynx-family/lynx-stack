export default function loader(req) {
  return Promise.resolve(req.url);
}
