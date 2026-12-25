import { Cache } from "../cache/cache.js";
import { CustomExpertiseResult, ExpertiseRepository, ExpertiseTypeOption, UserExpertiseEntry } from "./repository.js";

export const TAXONOMY_CACHE_KEY = "expertise-options";
export const TAXONOMY_TTL_SECONDS = 600;

// Decorator: the same ExpertiseRepository, with the taxonomy (every subject and level) served
// from the cache. The taxonomy is read on almost every page (pickers, feed filters, profiles)
// but changes only when a subject is added or removed, which clears the cached copy here.
export class CachedExpertiseRepository implements ExpertiseRepository {
  constructor(
    private readonly inner: ExpertiseRepository,
    private readonly cache: Cache,
  ) {}

  async listOptions(): Promise<ExpertiseTypeOption[]> {
    const cached = await this.cache.get<ExpertiseTypeOption[]>(TAXONOMY_CACHE_KEY);
    if (cached) return cached;
    const options = await this.inner.listOptions();
    await this.cache.set(TAXONOMY_CACHE_KEY, options, TAXONOMY_TTL_SECONDS);
    return options;
  }

  listForUser(userId: string): Promise<UserExpertiseEntry[]> {
    return this.inner.listForUser(userId);
  }

  addForUser(userId: string, expertiseTypeId: string, expertiseLevelId: string): Promise<UserExpertiseEntry> {
    return this.inner.addForUser(userId, expertiseTypeId, expertiseLevelId);
  }

  removeForUser(userId: string, userExpertiseId: string): Promise<boolean> {
    return this.inner.removeForUser(userId, userExpertiseId);
  }

  async findOrCreateCustom(subjectName: string, levelName?: string): Promise<CustomExpertiseResult> {
    const result = await this.inner.findOrCreateCustom(subjectName, levelName);
    await this.cache.delete(TAXONOMY_CACHE_KEY);
    return result;
  }

  async removeExpertiseLevel(expertiseLevelId: string): Promise<boolean> {
    const removed = await this.inner.removeExpertiseLevel(expertiseLevelId);
    if (removed) await this.cache.delete(TAXONOMY_CACHE_KEY);
    return removed;
  }
}
