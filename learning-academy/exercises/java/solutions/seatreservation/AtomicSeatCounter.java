package seatreservation;

import java.util.concurrent.atomic.AtomicInteger;

/** Reference solution for ex.seat-reservation-java, part 2 (simplified teaching code). */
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

    public boolean tryTake() {
        while (true) {
            int current = available.get();
            if (current <= 0) {
                return false;
            }
            if (available.compareAndSet(current, current - 1)) {
                return true;
            }
            // Another thread changed the value between get() and CAS: read again and retry.
        }
    }

    public boolean giveBack() {
        while (true) {
            int current = available.get();
            if (current >= capacity) {
                return false;
            }
            if (available.compareAndSet(current, current + 1)) {
                return true;
            }
        }
    }

    public int available() {
        return available.get();
    }

    public int capacity() {
        return capacity;
    }
}
