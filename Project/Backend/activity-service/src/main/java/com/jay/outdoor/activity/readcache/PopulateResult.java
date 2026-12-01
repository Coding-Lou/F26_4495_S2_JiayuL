package com.jay.outdoor.activity.readcache;

/** Outcome of the version-fenced Redis population. */
public enum PopulateResult {
    /** Written. */
    STORED,
    /** Written, and the candidate was newer than the fence, so the fence moved up. */
    STORED_ADVANCED,
    /** The writer's lock lease is no longer its own (or the lock is gone). Nothing written. */
    LOCK_NOT_OWNED,
    /** The fence key does not exist (restart, eviction). Nothing written; initialise the fence first. */
    FENCE_MISSING,
    /** The candidate is older than the fence: a newer revision was committed. Nothing written. */
    STALE_VERSION,
    /** Redis already holds a newer entry. Nothing written. */
    SUPERSEDED;

    public boolean stored() {
        return this == STORED || this == STORED_ADVANCED;
    }
}
