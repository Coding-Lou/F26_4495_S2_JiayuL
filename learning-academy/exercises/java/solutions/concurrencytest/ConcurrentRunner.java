package concurrencytest;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/** Reference solution for ex.deterministic-concurrency-test, part 1 (simplified teaching code). */
public final class ConcurrentRunner {

    private ConcurrentRunner() {
    }

    public static final class TaskFailed extends RuntimeException {
        public TaskFailed(Throwable cause) {
            super("a concurrent task failed: " + cause, cause);
        }
    }

    public static <T> List<T> runTogether(int threads, Callable<T> task, Duration timeout)
            throws TimeoutException, InterruptedException {
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        CountDownLatch ready = new CountDownLatch(threads);
        CountDownLatch go = new CountDownLatch(1);
        long deadline = System.nanoTime() + timeout.toNanos();
        try {
            List<Future<T>> futures = new ArrayList<>(threads);
            for (int i = 0; i < threads; i++) {
                futures.add(pool.submit(() -> {
                    ready.countDown();
                    go.await();
                    return task.call();
                }));
            }
            if (!ready.await(remaining(deadline), TimeUnit.NANOSECONDS)) {
                throw new TimeoutException("threads did not start in time");
            }
            go.countDown();                                   // release everyone at once
            List<T> results = new ArrayList<>(threads);
            for (Future<T> f : futures) {
                try {
                    results.add(f.get(remaining(deadline), TimeUnit.NANOSECONDS));
                } catch (ExecutionException e) {
                    throw new TaskFailed(e.getCause());
                }
            }
            return results;
        } finally {
            pool.shutdownNow();                               // interrupts stuck tasks
        }
    }

    private static long remaining(long deadline) {
        return Math.max(0, deadline - System.nanoTime());
    }
}
