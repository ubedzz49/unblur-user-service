import { describe, expect, it, vi } from "vitest";
import { InMemoryCache } from "../cache/cache.js";
import { InMemoryExpertiseRepository } from "./repository.js";
import { CachedExpertiseRepository } from "./cached-repository.js";

describe("CachedExpertiseRepository", () => {
  it("serves the taxonomy from the cache after the first read", async () => {
    const inner = new InMemoryExpertiseRepository();
    const spy = vi.spyOn(inner, "listOptions");
    const repo = new CachedExpertiseRepository(inner, new InMemoryCache());
    const first = await repo.listOptions();
    expect(await repo.listOptions()).toEqual(first);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("reads the taxonomy again after a subject is added or removed", async () => {
    const inner = new InMemoryExpertiseRepository();
    const spy = vi.spyOn(inner, "listOptions");
    const repo = new CachedExpertiseRepository(inner, new InMemoryCache());
    await repo.listOptions();
    const created = await repo.findOrCreateCustom("Astronomy");
    expect((await repo.listOptions()).some((t) => t.id === created.expertiseTypeId)).toBe(true);
    await repo.removeExpertiseLevel(created.expertiseLevelId);
    await repo.listOptions();
    expect(spy).toHaveBeenCalledTimes(3);
  });
});
