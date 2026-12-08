package concurrencytest;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

/** GIVEN (correct): the same read, then a compare-and-set that fails if the value changed meanwhile. */
public final class CasSeats implements Seats {

    private final AtomicInteger available;
    private final List<String> holders = Collections.synchronizedList(new ArrayList<>());
    private volatile Runnable hook = () -> { };

    public CasSeats(int capacity) {
        this.available = new AtomicInteger(capacity);
    }

    @Override
    public boolean reserve(String user) {
        while (true) {
            int seen = available.get();
            if (seen <= 0) {
                return false;
            }
            hook.run();
            if (available.compareAndSet(seen, seen - 1)) {
                holders.add(user);
                return true;
            }
        }
    }

    @Override
    public void setPauseHook(Runnable hook) {
        this.hook = hook;
    }

    @Override
    public int holders() {
        return holders.size();
    }

    @Override
    public int available() {
        return available.get();
    }
}
