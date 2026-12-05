package fencedpopulate;

/** A cache entry: the payload and the database revision it was built from. */
public record Cached(long revision, String payload) {
}
