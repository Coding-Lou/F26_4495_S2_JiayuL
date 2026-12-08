package seatreservation;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;

@Timeout(30)
class SeatReservationTest {

    /** Runs every task at the same moment (start gate) and returns the results in submission order. */
    private static <T> List<T> runTogether(List<Callable<T>> tasks) throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(tasks.size());
        CountDownLatch ready = new CountDownLatch(tasks.size());
        CountDownLatch go = new CountDownLatch(1);
        try {
            List<Future<T>> futures = new ArrayList<>();
            for (Callable<T> task : tasks) {
                futures.add(pool.submit(() -> {
                    ready.countDown();
                    go.await();
                    return task.call();
                }));
            }
            assertThat(ready.await(10, TimeUnit.SECONDS)).isTrue();
            go.countDown();
            List<T> results = new ArrayList<>();
            for (Future<T> f : futures) {
                results.add(f.get(20, TimeUnit.SECONDS));
            }
            return results;
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void reservesUntilFullThenRejectsWithoutChangingState() {
        LockedSeatInventory inv = new LockedSeatInventory(2);
        assertThat(inv.reserve("u1")).isEqualTo(SeatResult.RESERVED);
        assertThat(inv.reserve("u2")).isEqualTo(SeatResult.RESERVED);
        assertThat(inv.reserve("u3")).isEqualTo(SeatResult.FULL);
        assertThat(inv.available()).isZero();
        assertThat(inv.reservedCount()).isEqualTo(2);
    }

    @Test
    void aDuplicateIsReportedEvenWhenTheEventIsFull() {
        LockedSeatInventory inv = new LockedSeatInventory(1);
        assertThat(inv.reserve("u1")).isEqualTo(SeatResult.RESERVED);
        assertThat(inv.reserve("u1")).isEqualTo(SeatResult.DUPLICATE);
        assertThat(inv.available()).isZero();
    }

    @Test
    void releaseRestoresOneSeatOnlyForAHolder() {
        LockedSeatInventory inv = new LockedSeatInventory(3);
        inv.reserve("u1");
        assertThat(inv.release("stranger")).isFalse();
        assertThat(inv.release("u1")).isTrue();
        assertThat(inv.release("u1")).isFalse();
        assertThat(inv.available()).isEqualTo(3);
        assertThat(inv.reserve("u1")).isEqualTo(SeatResult.RESERVED);
    }

    @Test
    void twoHundredUsersCompeteForTenSeats() throws Exception {
        LockedSeatInventory inv = new LockedSeatInventory(10);
        List<Callable<SeatResult>> tasks = new ArrayList<>();
        for (int i = 0; i < 200; i++) {
            String user = "user-" + i;
            tasks.add(() -> inv.reserve(user));
        }
        List<SeatResult> results = runTogether(tasks);
        assertThat(results.stream().filter(r -> r == SeatResult.RESERVED).count()).isEqualTo(10);
        assertThat(results.stream().filter(r -> r == SeatResult.FULL).count()).isEqualTo(190);
        assertThat(inv.available()).isZero();
        assertThat(inv.reservedCount()).isEqualTo(10);
    }

    @Test
    void oneUserJoiningTwentyTimesAtOnceHoldsOneSeat() throws Exception {
        LockedSeatInventory inv = new LockedSeatInventory(10);
        List<Callable<SeatResult>> tasks = new ArrayList<>();
        for (int i = 0; i < 20; i++) {
            tasks.add(() -> inv.reserve("same-user"));
        }
        List<SeatResult> results = runTogether(tasks);
        assertThat(results.stream().filter(r -> r == SeatResult.RESERVED).count()).isEqualTo(1);
        assertThat(results.stream().filter(r -> r == SeatResult.DUPLICATE).count()).isEqualTo(19);
        assertThat(inv.available()).isEqualTo(9);
    }

    @Test
    void atomicCounterNeverGoesBelowZeroUnderContention() throws Exception {
        AtomicSeatCounter counter = new AtomicSeatCounter(10);
        List<Callable<Boolean>> tasks = new ArrayList<>();
        for (int i = 0; i < 200; i++) {
            tasks.add(counter::tryTake);
        }
        List<Boolean> results = runTogether(tasks);
        assertThat(results.stream().filter(b -> b).count()).isEqualTo(10);
        assertThat(counter.available()).isZero();
        assertThat(counter.tryTake()).isFalse();
    }

    @Test
    void atomicCounterNeverRisesAboveCapacity() throws Exception {
        AtomicSeatCounter counter = new AtomicSeatCounter(5);
        assertThat(counter.tryTake()).isTrue();
        assertThat(counter.tryTake()).isTrue();
        List<Callable<Boolean>> tasks = new ArrayList<>();
        for (int i = 0; i < 50; i++) {
            tasks.add(counter::giveBack);
        }
        List<Boolean> results = runTogether(tasks);
        assertThat(results.stream().filter(b -> b).count()).isEqualTo(2);
        assertThat(counter.available()).isEqualTo(5);
    }

    @Test
    void mixedTakesAndGiveBacksKeepTheCounterInBounds() throws Exception {
        AtomicSeatCounter counter = new AtomicSeatCounter(3);
        AtomicInteger taken = new AtomicInteger();
        AtomicInteger returned = new AtomicInteger();
        List<Callable<Void>> tasks = new ArrayList<>();
        for (int i = 0; i < 100; i++) {
            boolean take = i % 2 == 0;
            tasks.add(() -> {
                for (int k = 0; k < 1_000; k++) {
                    if (take) {
                        if (counter.tryTake()) taken.incrementAndGet();
                    } else if (counter.giveBack()) {
                        returned.incrementAndGet();
                    }
                    int seen = counter.available();
                    assertThat(seen).isBetween(0, 3);
                }
                return null;
            });
        }
        runTogether(tasks);
        // Every seat that is not available right now was taken and never returned.
        assertThat(3 - counter.available()).isEqualTo(taken.get() - returned.get());
    }
}
