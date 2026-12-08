package idempotent;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Function;

/**
 * GIVEN: an in-memory stand-in for the database of ONE event.
 *
 * It behaves like the real thing in the ways that matter for this exercise:
 *  - insertActive() is guarded by a "unique index": a second active row throws
 *    DuplicateActiveRegistrationException, even when two transactions race;
 *  - tryReserveSeat() is a conditional update: it never takes more than capacity seats;
 *  - inTransaction() rolls back every change of the transaction when the work throws.
 * Transactions are NOT serialized: two can run at the same time (like READ COMMITTED). Do not
 * assume that a hasActive() check stays true until you insert.
 */
public final class RegistrationStore {

    private final int capacity;
    private final AtomicInteger seatsTaken = new AtomicInteger();
    private final ConcurrentHashMap<String, Boolean> active = new ConcurrentHashMap<>();
    private final AtomicBoolean failNextReserve = new AtomicBoolean();

    public RegistrationStore(int capacity) {
        this.capacity = capacity;
    }

    public <T> T inTransaction(Function<Tx, T> work) {
        Tx tx = new Tx();
        try {
            return work.apply(tx);
        } catch (RuntimeException e) {
            tx.rollback();
            throw e;
        }
    }

    public final class Tx {
        private final Deque<Runnable> undo = new ArrayDeque<>();

        public boolean hasActive(String participant) {
            return active.containsKey(participant);
        }

        public void insertActive(String participant) {
            if (active.putIfAbsent(participant, Boolean.TRUE) != null) {
                throw new DuplicateActiveRegistrationException(participant);
            }
            undo.push(() -> active.remove(participant));
        }

        public boolean tryReserveSeat() {
            if (failNextReserve.compareAndSet(true, false)) {
                throw new IllegalStateException("simulated database outage");
            }
            while (true) {
                int current = seatsTaken.get();
                if (current >= capacity) {
                    return false;
                }
                if (seatsTaken.compareAndSet(current, current + 1)) {
                    undo.push(seatsTaken::decrementAndGet);
                    return true;
                }
            }
        }

        private void rollback() {
            while (!undo.isEmpty()) {
                undo.pop().run();
            }
        }
    }

    // ---- inspection helpers for the tests
    public int seatsTaken() {
        return seatsTaken.get();
    }

    public boolean isActive(String participant) {
        return active.containsKey(participant);
    }

    public int activeCount() {
        return active.size();
    }

    /** Makes the next tryReserveSeat() throw, to simulate an infrastructure failure. */
    public void failNextReserve() {
        failNextReserve.set(true);
    }
}
