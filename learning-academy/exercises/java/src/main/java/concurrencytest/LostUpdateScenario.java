package concurrencytest;

/**
 * Exercise ex.deterministic-concurrency-test, part 2: force ONE specific interleaving, every time.
 *
 * Goal: with a 1-seat store, make thread "A" read the count, then PAUSE inside reserve() (via the hook)
 * until thread "B" has run its WHOLE reserve(); then let A continue.
 *   - CheckThenActSeats must end with both reservations true and 2 holders (oversold), on EVERY run;
 *   - CasSeats must end with exactly one true and 1 holder, on EVERY run.
 *
 * Rules: no Thread.sleep to "hope" for the ordering. Use latches. The hook must pause only thread A
 * (B runs through the same hook: decide by thread identity, e.g. a flag or the thread name).
 * Bound every wait with a timeout so a broken scenario fails instead of hanging.
 */
public final class LostUpdateScenario {

    private LostUpdateScenario() {
    }

    public record Outcome(boolean aReserved, boolean bReserved, int holders, int available) {
    }

    public static Outcome run(Seats oneSeat) throws Exception {
        // TODO 1: CountDownLatch aHasRead = new CountDownLatch(1), bDone = new CountDownLatch(1)
        // TODO 2: oneSeat.setPauseHook(() -> { if (current thread is A) { aHasRead.countDown(); await bDone; } })
        // TODO 3: start A: reserve("A"); start B: await aHasRead, reserve("B"), bDone.countDown()
        // TODO 4: join both (with a timeout), return new Outcome(...)
        throw new UnsupportedOperationException("TODO: implement run");
    }
}
