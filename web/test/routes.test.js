import assert from "node:assert/strict";
import test from "node:test";
import { readRoute, routePath } from "../src/domains/publishing/routes.ts";

test("书桌、友链与文章路由可以正确解析与生成", () => {
  assert.deepEqual(readRoute("/", "/"), { space: "desk" });
  assert.deepEqual(readRoute("/articles/", "/"), { space: "articles" });
  assert.deepEqual(readRoute("/friends/", "/"), { space: "friends" });
  assert.equal(routePath({ space: "friends" }), "friends/");
  const route = { space: "articles", slug: "browser-terminal" };
  assert.equal(routePath(route), "articles/browser-terminal/");
  assert.deepEqual(readRoute("/articles/browser-terminal/", "/"), route);
  assert.equal(readRoute("/articles/Invalid_Slug/", "/"), null);
});
