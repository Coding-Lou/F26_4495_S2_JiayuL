package concurrencytest;

import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/** Reference solution for ex.deterministic-concurrency-test, part 2 (simplified teaching code). */
public final class LostUpdateScenario {

    private LostUpdateScenario() {
    }

    public record Outcome(boolean aReserved, boolean bReserved, int holders, int available) {
    }

    public static Outcome run(Seats oneSeat) throws Exception {
        CountDownLatch aHasRead = new CountDownLatch(1);
        CountDownLatch bDone = new CountDownLatch(1);
        ThreadLocal<Boolean> isA = ThreadLocal.withInitial(() -> false);

        oneSeat.setPauseHook(() -> {
            if (isA.get() && aHasRead.getCount() > 0) {   // pause A once, B passes straight through
                aHasRead.countDown();
                try {
                    if (!bDone.await(5, TimeUnit.SECONDS)) {
                        throw new IllegalStateException("B never finished");
                    }
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException(e);
                }
            }
        });

        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            CompletableFuture<Boolean> a = CompletableFuture.supplyAsync(() -> {
                isA.set(true);
                return oneSeat.reserve("A");
            }, pool);
            CompletableFuture<Boolean> b = CompletableFuture.supplyAsync(() -> {
                try {
                    if (!aHasRead.await(5, TimeUnit.SECONDS)) {
                        throw new IllegalStateException("A never reached the pause point");
                    }
                    return oneSeat.reserve("B");
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException(e);
                } finally {
                    bDone.countDown();
                }
            }, pool);
            boolean bResult = b.get(10, TimeUnit.SECONDS);
            boolean aResult = a.get(10, TimeUnit.SECONDS);
            return new Outcome(aResult, bResult, oneSeat.holders(), oneSeat.available());
        } finally {
            oneSeat.setPauseHook(() -> { });
            pool.shutdownNow();
        }
    }
}
