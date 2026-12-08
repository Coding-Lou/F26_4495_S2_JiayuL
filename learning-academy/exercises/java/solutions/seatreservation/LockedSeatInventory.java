package seatreservation;

import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.locks.ReentrantLock;

/** Reference solution for ex.seat-reservation-java, part 1 (simplified teaching code). */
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

    public SeatResult reserve(String userId) {
        lock.lock();
        try {
            if (holders.contains(userId)) {
                return SeatResult.DUPLICATE;
            }
            if (available <= 0) {
                return SeatResult.FULL;
            }
            available--;
            holders.add(userId);
            return SeatResult.RESERVED;
        } finally {
            lock.unlock();
        }
    }

    public boolean release(String userId) {
        lock.lock();
        try {
            if (!holders.remove(userId)) {
                return false;
            }
            available++; // cannot exceed capacity: every holder took exactly one seat
            return true;
        } finally {
            lock.unlock();
        }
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
