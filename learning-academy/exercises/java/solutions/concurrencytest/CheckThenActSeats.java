package concurrencytest;

import java.util.Collections;
import java.util.ArrayList;
import java.util.List;

/** GIVEN (deliberately broken): check-then-act on a volatile int. volatile gives visibility, not atomicity. */
public final class CheckThenActSeats implements Seats {

    private volatile int available;
    private final List<String> holders = Collections.synchronizedList(new ArrayList<>());
    private volatile Runnable hook = () -> { };

    public CheckThenActSeats(int capacity) {
        this.available = capacity;
    }

    @Override
    public boolean reserve(String user) {
        int seen = available;          // read
        if (seen <= 0) {
            return false;
        }
        hook.run();                    // <- another thread can run here
        available = seen - 1;          // write based on a stale read
        holders.add(user);
        return true;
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
        return available;
    }
}
