package seatreservation;

import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.locks.ReentrantLock;

/**
 * Exercise ex.seat-reservation-java, part 1: a lock-based seat inventory for ONE event.
 *
 * Invariants (must hold under any number of concurrent callers):
 *  - available() is never negative and never above capacity;
 *  - one user holds at most one seat;
 *  - reservedCount() + available() == capacity at every moment a caller can observe.
 *
 * The seat count and the set of users are TWO pieces of state that must change together, which is
 * why a single lock (not two separate atomics) protects them.
 */
public final class LockedSeatInventory {

    private final int capacity;
    private final ReentrantLock lock = new ReentrantLock();
    private final Set<String> holders = new HashSet<>(); // guarded by lock
    private int available;                               // guarded by lock

    public LockedSeatInventory(int capacity) {
        if (capacity < 0) {
            throw new IllegalArgumentException("capacity must be >= 0");
        }
        this.capacity = capacity;
        this.available = capacity;
    }

    /** DUPLICATE if the user already holds a seat, FULL if none is left, otherwise RESERVED. */
    public SeatResult reserve(String userId) {
        // TODO 1: take the lock (lock.lock() ... finally lock.unlock()).
        // TODO 2: duplicate check first: a user who already holds a seat gets DUPLICATE, even when full.
        // TODO 3: no seat left -> FULL, and change nothing.
        // TODO 4: otherwise decrement available AND add the user, then RESERVED.
        throw new UnsupportedOperationException("TODO: implement reserve");
    }

    /** Gives the user's seat back. Returns false (and changes nothing) if the user holds no seat. */
    public boolean release(String userId) {
        // TODO 5: under the lock, only a current holder may release; never let available exceed capacity.
        throw new UnsupportedOperationException("TODO: implement release");
    }

    public int available() {
        lock.lock();
        try {
            return available;
        } finally {
            lock.unlock();
        }
    }

    public int reservedCount() {
        lock.lock();
        try {
            return holders.size();
        } finally {
            lock.unlock();
        }
    }

    public int capacity() {
        return capacity;
    }
}
