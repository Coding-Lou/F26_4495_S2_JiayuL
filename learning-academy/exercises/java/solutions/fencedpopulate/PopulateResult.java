package fencedpopulate;

public enum PopulateResult {
    /** Written (and the fence raised if the revision was newer than the fence). */
    STORED,
    /** Older than the fence or than the entry already cached: nothing written. */
    REJECTED_STALE,
    /** No fence exists: nothing written; the caller must initialise it from the database first. */
    FENCE_MISSING
}
