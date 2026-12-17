// CloudFront Function (cloudfront-js-2.0), viewer-request on the default (S3) behavior.
// Maps clean URLs onto the files produced by the Next.js static export (trailingSlash: false).
// The query string lives in event.request.querystring and is left untouched.
// No module system here: CloudFront calls the top-level `handler`.

var USER_PAGE = /^\/u\/\d+\/?$/;
var USER_RSC = /^\/u\/\d+(\.txt|\/index\.txt)$/;
var GAME_PAGE = /^(\/u\/\d+)?\/app\/\d+\/?$/;
var GAME_RSC = /^(\/u\/\d+)?\/app\/\d+(\.txt|\/index\.txt)$/;

function rewriteUri(uri) {
  if (uri === "" || uri === "/") return "/index.html";
  // /api/* is routed to Lambda by its own behavior; guard anyway.
  if (uri === "/api" || uri.indexOf("/api/") === 0) return uri;

  if (USER_PAGE.test(uri)) return "/u.html";
  if (USER_RSC.test(uri)) return "/u.txt";
  if (GAME_PAGE.test(uri)) return "/game.html";
  if (GAME_RSC.test(uri)) return "/game.txt";

  var path = uri;
  while (path.length > 1 && path.charAt(path.length - 1) === "/") {
    path = path.slice(0, -1);
  }
  if (path === "/") return "/index.html";
  var last = path.slice(path.lastIndexOf("/") + 1);
  if (last.indexOf(".") === -1) return path + ".html";
  return uri;
}

function handler(event) {
  var request = event.request;
  request.uri = rewriteUri(request.uri);
  return request;
}
