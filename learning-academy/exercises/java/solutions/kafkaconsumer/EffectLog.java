package kafkaconsumer;

import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * GIVEN: stands in for a durable idempotent store (in the real project: the transactional inbox in
 * PostgreSQL). It survives "restarts" because the tests share one instance between consumer instances.
 */
public final class EffectLog {

    private final Set<String> seen = ConcurrentHashMap.newKeySet();
    private final List<String> effects = new ArrayList<>();
    private final AtomicInteger duplicates = new AtomicInteger();

    /** Applies the effect of {@code eventId} once. Returns false (and counts a duplicate) on a repeat. */
    public synchronized boolean applyOnce(String eventId) {
        if (!seen.add(eventId)) {
            duplicates.incrementAndGet();
            return false;
        }
        effects.add(eventId);
        return true;
    }

    public synchronized List<String> effects() {
        return List.copyOf(effects);
    }

    public int duplicates() {
        return duplicates.get();
    }
}
