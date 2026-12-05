package concurrencytest;

import java.time.Duration;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.TimeoutException;

/**
 * Exercise ex.deterministic-concurrency-test, part 1: a reusable harness for concurrency tests.
 *
 * runTogether(threads, task, timeout):
 *  - runs {@code task} on {@code threads} DIFFERENT threads;
 *  - releases them at the same moment: every thread first signals "ready", waits on a start gate, and
 *    the gate opens only when all are ready (CountDownLatch ready + CountDownLatch go);
 *  - returns all results (any order);
 *  - if any task throws, throws TaskFailed with that exception as the cause;
 *  - if everything has not finished within {@code timeout}, throws TimeoutException (never hangs);
 *  - always shuts its threads down (shutdownNow), also on failure and timeout.
 */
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
        // TODO 1: Executors.newFixedThreadPool(threads); latches ready(threads) and go(1)
        // TODO 2: submit threads tasks: ready.countDown(); go.await(); return task.call();
        // TODO 3: wait for ready, open the gate, collect futures with ONE overall deadline
        // TODO 4: ExecutionException -> TaskFailed(cause); deadline passed -> TimeoutException; finally shutdownNow()
        throw new UnsupportedOperationException("TODO: implement runTogether");
    }
}
