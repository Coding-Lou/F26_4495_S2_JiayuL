package idempotent;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;
import java.util.stream.Collectors;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@Timeout(30)
class RegistrationProcessorTest {

    private static Map<ProcessResult, Long> runTogether(int n, Function<Integer, ProcessResult> call) throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(n);
        CountDownLatch go = new CountDownLatch(1);
        try {
            List<Future<ProcessResult>> fs = new ArrayList<>();
            for (int i = 0; i < n; i++) {
                int k = i;
                fs.add(pool.submit(() -> {
                    go.await();
                    return call.apply(k);
                }));
            }
            go.countDown();
            List<ProcessResult> out = new ArrayList<>();
            for (Future<ProcessResult> f : fs) out.add(f.get(20, TimeUnit.SECONDS));
            return out.stream().collect(Collectors.groupingBy(r -> r, Collectors.counting()));
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void theFirstDeliveryConfirmsAndTakesOneSeat() {
        RegistrationStore store = new RegistrationStore(5);
        AdmissionLedger ledger = new AdmissionLedger();
        RegistrationProcessor p = new RegistrationProcessor(store, ledger);

        assertThat(p.process(new WorkItem("1-0", "alice"))).isEqualTo(ProcessResult.CONFIRMED);
        assertThat(store.seatsTaken()).isEqualTo(1);
        assertThat(store.isActive("alice")).isTrue();
        assertThat(ledger.releases()).isZero();
    }

    @Test
    void aRedeliveryIsAlreadyActiveAndNeverReleasesTheSeat() {
        RegistrationStore store = new RegistrationStore(5);
        AdmissionLedger ledger = new AdmissionLedger();
        RegistrationProcessor p = new RegistrationProcessor(store, ledger);
        WorkItem item = new WorkItem("1-0", "alice");

        p.process(item);
        assertThat(p.process(item)).isEqualTo(ProcessResult.ALREADY_ACTIVE);
        assertThat(p.process(item)).isEqualTo(ProcessResult.ALREADY_ACTIVE);
        assertThat(store.seatsTaken()).isEqualTo(1);
        assertThat(ledger.releases()).isZero();
    }

    @Test
    void aFullEventPersistsNothingAndCompensatesOnce() {
        RegistrationStore store = new RegistrationStore(1);
        AdmissionLedger ledger = new AdmissionLedger();
        RegistrationProcessor p = new RegistrationProcessor(store, ledger);

        p.process(new WorkItem("1-0", "alice"));
        assertThat(p.process(new WorkItem("2-0", "bob"))).isEqualTo(ProcessResult.FULL);
        assertThat(store.isActive("bob")).as("the insert was rolled back").isFalse();
        assertThat(store.seatsTaken()).isEqualTo(1);
        assertThat(ledger.releases()).isEqualTo(1);
    }

    @Test
    void anInfrastructureFailurePropagatesAndChangesNothing() {
        RegistrationStore store = new RegistrationStore(5);
        AdmissionLedger ledger = new AdmissionLedger();
        RegistrationProcessor p = new RegistrationProcessor(store, ledger);
        store.failNextReserve();

        assertThatThrownBy(() -> p.process(new WorkItem("1-0", "alice"))).isInstanceOf(IllegalStateException.class);
        assertThat(store.isActive("alice")).isFalse();
        assertThat(store.seatsTaken()).isZero();
        assertThat(ledger.releases()).as("no compensation on an unknown failure").isZero();

        assertThat(p.process(new WorkItem("1-0", "alice"))).as("the retry succeeds").isEqualTo(ProcessResult.CONFIRMED);
    }

    @Test
    void twentyConcurrentDeliveriesOfOneItemConfirmExactlyOnce() throws Exception {
        for (int round = 0; round < 50; round++) {
            RegistrationStore store = new RegistrationStore(5);
            AdmissionLedger ledger = new AdmissionLedger();
            RegistrationProcessor p = new RegistrationProcessor(store, ledger);
            WorkItem item = new WorkItem("1-0", "alice");

            Map<ProcessResult, Long> results = runTogether(20, i -> p.process(item));
            assertThat(results.get(ProcessResult.CONFIRMED)).isEqualTo(1);
            assertThat(results.get(ProcessResult.ALREADY_ACTIVE)).isEqualTo(19);
            assertThat(store.seatsTaken()).isEqualTo(1);
            assertThat(ledger.releases()).isZero();
        }
    }

    @Test
    void manyParticipantsNeverExceedCapacityAndEveryLoserIsCompensatedOnce() throws Exception {
        RegistrationStore store = new RegistrationStore(10);
        AdmissionLedger ledger = new AdmissionLedger();
        RegistrationProcessor p = new RegistrationProcessor(store, ledger);

        Map<ProcessResult, Long> results = runTogether(100, i -> p.process(new WorkItem(i + "-0", "user-" + i)));
        assertThat(results.get(ProcessResult.CONFIRMED)).isEqualTo(10);
        assertThat(results.get(ProcessResult.FULL)).isEqualTo(90);
        assertThat(store.seatsTaken()).isEqualTo(10);
        assertThat(store.activeCount()).isEqualTo(10);
        assertThat(ledger.releases()).isEqualTo(90);
    }
}
