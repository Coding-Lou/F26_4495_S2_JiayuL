package seatreservation;

import java.util.concurrent.atomic.AtomicInteger;

/**
 * Exercise ex.seat-reservation-java, part 2: a lock-free seat COUNTER (no user identity).
 *
 * Use a compare-and-set (CAS) loop on an AtomicInteger. Do NOT use synchronized or a Lock here,
 * and do NOT use "if (get() > 0) decrementAndGet()": that is a check-then-act race.
 */
public final class AtomicSeatCounter {

    private final int capacity;
    private final AtomicInteger available;

    public AtomicSeatCounter(int capacity) {
        if (capacity < 0) {
            throw new IllegalArgumentException("capacity must be >= 0");
        }
        this.capacity = capacity;
        this.available = new AtomicInteger(capacity);
    }

    /** Takes one seat if one is left. Never drives the counter below zero. */
    public boolean tryTake() {
        // TODO 1: loop { read current; if current <= 0 return false; if CAS(current, current - 1) return true; }
        throw new UnsupportedOperationException("TODO: implement tryTake with a CAS loop");
    }

    /** Gives one seat back. Never drives the counter above capacity (returns false instead). */
    public boolean giveBack() {
        // TODO 2: the mirror image of tryTake, bounded by capacity.
        throw new UnsupportedOperationException("TODO: implement giveBack with a CAS loop");
    }

    public int available() {
        return available.get();
    }

    public int capacity() {
        return capacity;
    }
}
