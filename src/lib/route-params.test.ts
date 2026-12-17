import { describe, expect, it } from "vitest";
import { parseRoute } from "./route-params";

describe("parseRoute", () => {
  it("reads wishlist and game URLs", () => {
    expect(parseRoute("/u/76561198000000001", "?sort=name")).toEqual({ steamId: "76561198000000001", query: "sort=name" });
    expect(parseRoute("/u/76561198000000001/app/570")).toEqual({ steamId: "76561198000000001", appid: 570, query: "" });
    expect(parseRoute("/app/570/")).toEqual({ appid: 570, query: "" });
  });

  it("rejects anything else", () => {
    expect(parseRoute("/u/123")).toBeNull();
    expect(parseRoute("/u")).toBeNull();
    expect(parseRoute("/game")).toBeNull();
  });
});
