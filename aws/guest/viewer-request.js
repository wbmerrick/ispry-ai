// CloudFront Function (cloudfront-js-2.0, viewer request) for the AWS copy of the
// free site. Plain ES5-style JS: CloudFront Functions have no imports or modules.
// scripts/aws-deploy.mjs replaces the REDIRECTS line with the rules from _redirects.
var REDIRECTS = {};

function handler(event) {
  var req = event.request;
  var host = req.headers.host ? req.headers.host.value.toLowerCase() : "";
  var uri = req.uri;

  if (host === "www.ispry.ai") {
    return { statusCode: 301, statusDescription: "Moved Permanently", headers: { location: { value: "https://ispry.ai" + uri } } };
  }

  // API: tell the server which address the viewer used (for its origin check).
  if (uri.indexOf("/api/") === 0) {
    req.headers["x-ispry-viewer-host"] = { value: host };
    return req;
  }

  var target = REDIRECTS[uri] || (uri.length > 1 && uri.charAt(uri.length - 1) === "/" ? REDIRECTS[uri.slice(0, -1)] : undefined);
  if (target) {
    return { statusCode: 301, statusDescription: "Moved Permanently", headers: { location: { value: target } } };
  }

  // Clean URLs, like Cloudflare Pages: /pricing → /pricing.html, /dir/ → /dir/index.html.
  if (uri.charAt(uri.length - 1) === "/") {
    req.uri = uri + "index.html";
  } else if (uri.slice(uri.lastIndexOf("/") + 1).indexOf(".") === -1) {
    req.uri = uri + ".html";
  }
  return req;
}
