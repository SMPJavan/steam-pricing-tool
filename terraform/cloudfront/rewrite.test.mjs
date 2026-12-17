// Run: node --test terraform/cloudfront/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./rewrite.js", import.meta.url), "utf8");
const handler = new Function(`${source}\nreturn handler;`)();

const rewrite = (uri, querystring = {}) => handler({ request: { uri, querystring } });

const cases = [
  ["/", "/index.html"],
  ["/login", "/login.html"],
  ["/login/", "/login.html"],
  ["/index.txt", "/index.txt"],
  ["/login.txt", "/login.txt"],
  ["/u/76561198000000000", "/u.html"],
  ["/u/76561198000000000/", "/u.html"],
  ["/u/76561198000000000.txt", "/u.txt"],
  ["/u/76561198000000000/index.txt", "/u.txt"],
  ["/u/123/app/570", "/game.html"],
  ["/u/123/app/570/", "/game.html"],
  ["/u/123/app/570.txt", "/game.txt"],
  ["/u/123/app/570/index.txt", "/game.txt"],
  ["/app/570", "/game.html"],
  ["/app/570/", "/game.html"],
  ["/app/570.txt", "/game.txt"],
  ["/app/570/index.txt", "/game.txt"],
  ["/u/abc", "/u/abc.html"],
  ["/404.html", "/404.html"],
  ["/_next/static/chunks/main-abc123.js", "/_next/static/chunks/main-abc123.js"],
  ["/favicon.ico", "/favicon.ico"],
  ["/api/wishlist", "/api/wishlist"],
  ["/api/", "/api/"],
  ["/api", "/api"],
];

for (const [input, expected] of cases) {
  test(`${input} -> ${expected}`, () => {
    assert.equal(rewrite(input).uri, expected);
  });
}

test("querystring is preserved", () => {
  const qs = { _rsc: { value: "abc" } };
  const out = rewrite("/u/1.txt", qs);
  assert.equal(out.uri, "/u.txt");
  assert.deepEqual(out.querystring, { _rsc: { value: "abc" } });
});
