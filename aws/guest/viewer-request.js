// CloudFront Function (cloudfront-js-2.0, viewer request) for the AWS copy of the
// free site. Plain ES5-style JS: CloudFront Functions have no imports or modules.
// scripts/aws-deploy.mjs replaces the REDIRECTS line with the rules from _redirects.
var REDIRECTS = {};

function qs(req) {
  var q = req.querystring || {};
  var parts = [];
  Object.keys(q).forEach(function (k) {
    var v = q[k];
    var list = v && v.multiValue ? v.multiValue : [v];
    list.forEach(function (item) {
      var val = item && item.value !== undefined ? item.value : "";
      parts.push(val === "" ? k : k + "=" + val);
    });
  });
  return parts.length ? "?" + parts.join("&") : "";
}

function moved(location) {
  return { statusCode: 301, statusDescription: "Moved Permanently", headers: { location: { value: location } } };
}

function handler(event) {
  var req = event.request;
  var host = req.headers.host ? req.headers.host.value.toLowerCase() : "";
  var uri = req.uri;

  if (host === "www.ispry.ai") {
    return moved("https://ispry.ai" + uri + qs(req));
  }

  // API: tell the server which address the viewer used (for its origin check).
  if (uri.indexOf("/api/") === 0) {
    req.headers["x-ispry-viewer-host"] = { value: host };
    return req;
  }

  var target = REDIRECTS[uri] || (uri.length > 1 && uri.charAt(uri.length - 1) === "/" ? REDIRECTS[uri.slice(0, -1)] : undefined);
  if (target) return moved(target + qs(req));

  // Like Cloudflare Pages: /pricing/ → /pricing (the site has no folder pages).
  if (uri.length > 1 && uri.charAt(uri.length - 1) === "/") return moved(uri.replace(/\/+$/, "") + qs(req));

  // Clean URLs: / → /index.html, /pricing → /pricing.html.
  if (uri === "/") {
    req.uri = "/index.html";
  } else if (uri.slice(uri.lastIndexOf("/") + 1).indexOf(".") === -1) {
    req.uri = uri + ".html";
  }
  return req;
}
